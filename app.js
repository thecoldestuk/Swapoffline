import { FilesetResolver, FaceDetector, ImageSegmenter }
  from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

const CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
const SEG_MODEL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";

const $ = (id) => document.getElementById(id);
const video = $("srcvid"), canvas = $("out"), ctx = canvas.getContext("2d");
const S = {
  imgDet: null, vidDet: null, seg: null,
  photoCanvas: null, photoFace: null, cut: null,
  sprite: null, spScale: 1, spx: 0, spy: 0, base: null, out: null, tint: null, tctx: null, spriteMean: [128, 128, 128],
  modelsReady: false, photoReady: false, videoReady: false,
  filt: null, cur: null, gain: [1, 1, 1], lastT: -1,
  running: false, recorder: null, chunks: [], lastTs: 0, mime: "", wake: null,
  actx: null, audioDest: null, audioSrc: null,
};
const sample = document.createElement("canvas"); sample.width = sample.height = 16;
const sctx = sample.getContext("2d", { willReadFrequently: true });

const setStatus = (t) => ($("status").textContent = t);
function refresh() {
  $("startBtn").disabled = !(S.modelsReady && S.photoReady && S.videoReady && $("consent").checked) || S.running;
  $("stopBtn").disabled = !S.running;
}

/* One Euro filter: smooth when still, responsive when moving (less jitter than a plain average). */
class OneEuro {
  constructor(minCutoff, beta, dCutoff = 1) { this.m = minCutoff; this.b = beta; this.d = dCutoff; this.x = undefined; this.dx = 0; }
  a(cut, dt) { const tau = 1 / (2 * Math.PI * cut); return 1 / (1 + tau / dt); }
  f(v, dt) {
    if (this.x === undefined) { this.x = v; return v; }
    const raw = (v - this.x) / dt;
    this.dx += this.a(this.d, dt) * (raw - this.dx);
    this.x += this.a(this.m + this.b * Math.abs(this.dx), dt) * (v - this.x);
    return this.x;
  }
}
const newFilters = () => ({ cx: new OneEuro(1.5, 0.03), cy: new OneEuro(1.5, 0.03), w: new OneEuro(1.2, 0.02), ang: new OneEuro(1.0, 0.8) });

/* ---------- models ---------- */
async function create(factory, delegates) {
  let err;
  for (const d of delegates) { try { return await factory(d); } catch (e) { err = e; } }
  throw err;
}
async function loadModels() {
  try {
    const fs = await FilesetResolver.forVisionTasks(CDN + "/wasm");
    const face = (mode, dels) => create((d) => FaceDetector.createFromOptions(fs, {
      baseOptions: { modelAssetPath: FACE_MODEL, delegate: d }, runningMode: mode, minDetectionConfidence: 0.5,
    }), dels);
    S.imgDet = await face("IMAGE", ["CPU"]);
    S.vidDet = await face("VIDEO", ["GPU", "CPU"]);
    S.seg = await create((d) => ImageSegmenter.createFromOptions(fs, {
      baseOptions: { modelAssetPath: SEG_MODEL, delegate: d }, runningMode: "IMAGE",
      outputCategoryMask: true, outputConfidenceMasks: false,
    }), ["CPU"]);
    S.modelsReady = true;
    setStatus("Ready. Add a photo and a video.");
    offlineNote();
  } catch (e) {
    console.error(e);
    setStatus("Could not load models (needs internet the first time): " + e.message);
  }
  refresh();
}
function offlineNote() {
  const el = $("offl");
  if (!("serviceWorker" in navigator)) { el.textContent = "Offline mode isn't supported in this browser."; return; }
  el.textContent = navigator.serviceWorker.controller
    ? "Saved for offline use. This now works with no internet."
    : "Reload this page once while online to finish saving it for offline use.";
}

/* ---------- helpers ---------- */
function faceFrom(det, W, H) {
  const b = det.boundingBox, k = det.keypoints || [];
  const ang = k.length > 1 ? Math.atan2((k[1].y - k[0].y) * H, (k[1].x - k[0].x) * W) : 0;
  return { x: b.originX, y: b.originY, w: b.width, h: b.height, cx: b.originX + b.width / 2, cy: b.originY + b.height / 2, ang };
}
const largest = (dets) => dets.reduce((a, b) => (!a || b.boundingBox.width > a.boundingBox.width ? b : a), null);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- photo ---------- */
async function loadPhoto(file) {
  S.photoReady = false; refresh();
  if (!S.modelsReady) { setStatus("Models are still loading…"); return; }
  setStatus("Cutting out the person…");
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { bmp = await createImageBitmap(file); }
  const sc = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);

  const det = largest(S.imgDet.detect(c).detections);
  if (!det) { setStatus("No face found in the photo. Try a clearer, front-facing photo."); return; }
  const face = faceFrom(det, c.width, c.height);

  const res = S.seg.segment(c);
  const cm = res.categoryMask;
  const arr = new Uint8Array(cm.getAsUint8Array());
  try { cm.close(); } catch {}
  try { res.close && res.close(); } catch {}
  const idx = Math.min(arr.length - 1, Math.round(face.cy) * c.width + Math.round(face.cx));
  const personVal = arr[idx];

  const W = c.width, H = c.height;
  const m = document.createElement("canvas"); m.width = W; m.height = H;
  const mctx = m.getContext("2d", { willReadFrequently: true });
  const id = mctx.createImageData(W, H);
  for (let i = 0; i < arr.length; i++) id.data[i * 4 + 3] = arr[i] === personVal ? 255 : 0;
  mctx.putImageData(id, 0, 0);
  // soften: downscale then upscale
  const small = document.createElement("canvas");
  small.width = Math.max(8, W >> 2); small.height = Math.max(8, H >> 2);
  const s2 = small.getContext("2d");
  s2.imageSmoothingQuality = "high"; s2.drawImage(m, 0, 0, small.width, small.height);
  mctx.clearRect(0, 0, W, H); mctx.imageSmoothingQuality = "high"; mctx.drawImage(small, 0, 0, W, H);
  // tighten the soft edge with a smoothstep so there is no pale halo from the old background
  const md = mctx.getImageData(0, 0, W, H);
  for (let i = 3; i < md.data.length; i += 4) {
    let a = clamp((md.data[i] / 255 - 0.3) / 0.5, 0, 1);
    md.data[i] = a * a * (3 - 2 * a) * 255;
  }
  mctx.putImageData(md, 0, 0);

  const cut = document.createElement("canvas"); cut.width = W; cut.height = H;
  const cx = cut.getContext("2d");
  cx.drawImage(c, 0, 0);
  cx.globalCompositeOperation = "destination-in";
  cx.drawImage(m, 0, 0);

  S.photoCanvas = c; S.photoFace = face; S.cut = cut;
  buildSprite();
  const t = $("thumb"); t.src = URL.createObjectURL(file); t.style.display = "block";
  $("photoLbl").classList.add("ok");
  S.photoReady = true;
  setStatus("Photo ready.");
  refresh();
}

function buildSprite() {
  if (!S.cut) return;
  const f = S.photoFace, W = S.cut.width, H = S.cut.height;
  let sx = 0, sy = 0, sw = W, sh = H;
  const head = $("mode").value === "head";
  if (head) { sx = f.x - 0.6 * f.w; sy = f.y - 0.95 * f.h; sw = f.w * 2.2; sh = f.h * 2.5; }
  const x0 = Math.max(0, sx), y0 = Math.max(0, sy), x1 = Math.min(W, sx + sw), y1 = Math.min(H, sy + sh);
  const cw = Math.max(1, Math.round(x1 - x0)), chh = Math.max(1, Math.round(y1 - y0));
  const sc = Math.min(1, 512 / Math.max(cw, chh)); // cap sprite size so per-frame colour work stays fast
  const sp = document.createElement("canvas");
  sp.width = Math.max(1, Math.round(cw * sc)); sp.height = Math.max(1, Math.round(chh * sc));
  const g = sp.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(S.cut, x0, y0, cw, chh, 0, 0, sp.width, sp.height);
  if (head) { // ease the neck out so it melts into the video instead of ending in a hard line
    const gr = g.createLinearGradient(0, sp.height * 0.6, 0, sp.height);
    gr.addColorStop(0, "rgba(0,0,0,1)"); gr.addColorStop(0.5, "rgba(0,0,0,0.7)"); gr.addColorStop(1, "rgba(0,0,0,0)");
    g.globalCompositeOperation = "destination-in"; g.fillStyle = gr; g.fillRect(0, 0, sp.width, sp.height);
  }
  S.sprite = sp; S.spScale = sc;
  S.spx = (f.cx - x0) * sc; S.spy = (f.cy - y0) * sc;
  S.base = g.getImageData(0, 0, sp.width, sp.height);
  S.tint = document.createElement("canvas"); S.tint.width = sp.width; S.tint.height = sp.height;
  S.tctx = S.tint.getContext("2d");
  S.out = S.tctx.createImageData(sp.width, sp.height);
  // average skin/face colour of the photo (opaque pixels around the face centre)
  const half = f.w * sc * 0.25; let r = 0, gg = 0, b = 0, n = 0;
  for (let y = Math.max(0, S.spy - half | 0); y < Math.min(sp.height, S.spy + half); y++)
    for (let x = Math.max(0, S.spx - half | 0); x < Math.min(sp.width, S.spx + half); x++) {
      const i = (y * sp.width + x) * 4;
      if (S.base.data[i + 3] > 200) { r += S.base.data[i]; gg += S.base.data[i + 1]; b += S.base.data[i + 2]; n++; }
    }
  S.spriteMean = n ? [r / n, gg / n, b / n] : [128, 128, 128];
}

function videoMean(f) {
  const bw = f.w * 0.5, bh = f.h * 0.5;
  const sx = clamp(f.cx - bw / 2, 0, video.videoWidth - bw), sy = clamp(f.cy - bh / 2, 0, video.videoHeight - bh);
  sctx.drawImage(video, sx, sy, bw, bh, 0, 0, 16, 16);
  const d = sctx.getImageData(0, 0, 16, 16).data; let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4; return [r / n, g / n, b / n];
}
function applyTint(gain) {
  const d = S.base.data, o = S.out.data, [gr, gg, gb] = gain;
  for (let i = 0; i < d.length; i += 4) { o[i] = d[i] * gr; o[i + 1] = d[i + 1] * gg; o[i + 2] = d[i + 2] * gb; o[i + 3] = d[i + 3]; }
  S.tctx.putImageData(S.out, 0, 0);
}

/* ---------- video ---------- */
async function loadVideo(file) {
  S.videoReady = false; refresh();
  video.src = URL.createObjectURL(file);
  await new Promise((res, rej) => { video.onloadedmetadata = res; video.onerror = () => rej(new Error("Cannot read this video")); });
  await new Promise((r) => { video.onseeked = r; video.currentTime = 0.01; }).catch(() => {});
  sizeCanvas();
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const d = video.duration;
  $("vinfo").textContent = `${video.videoWidth}×${video.videoHeight}, ${Math.floor(d / 60)}:${String(Math.floor(d % 60)).padStart(2, "0")}`;
  $("videoLbl").classList.add("ok");
  S.videoReady = true; setStatus("Video ready."); refresh();
}
function sizeCanvas() {
  const vw = video.videoWidth, vh = video.videoHeight, target = +$("res").value;
  const s = Math.min(1, target / Math.min(vw, vh));
  canvas.width = Math.max(2, Math.round(vw * s / 2) * 2);
  canvas.height = Math.max(2, Math.round(vh * s / 2) * 2);
}

/* ---------- render ---------- */
function renderFrame() {
  const cw = canvas.width, ch = canvas.height, k0 = cw / video.videoWidth;
  ctx.drawImage(video, 0, 0, cw, ch);
  if (!S.sprite) return;
  let ts = performance.now(); if (ts <= S.lastTs) ts = S.lastTs + 1; S.lastTs = ts;
  let det = null;
  try { det = largest(S.vidDet.detectForVideo(video, ts).detections); } catch {}

  let dt = video.currentTime - S.lastT; if (!(dt > 0.0005)) dt = 1 / 30; dt = Math.min(dt, 0.25);
  S.lastT = video.currentTime;

  if (det) {
    const f = faceFrom(det, video.videoWidth, video.videoHeight);
    const F = S.filt;
    S.cur = {
      cx: F.cx.f(f.cx * k0, dt), cy: F.cy.f(f.cy * k0, dt), w: F.w.f(f.w * k0, dt),
      ang: F.ang.f(clamp(f.ang - S.photoFace.ang, -0.9, 0.9), dt),
    };
    // colour match: pull the photo's face colour towards the video's lighting
    const strength = +$("match").value;
    if (strength > 0) {
      const vm = videoMean(f), sm = S.spriteMean;
      for (let i = 0; i < 3; i++) {
        const target = clamp(1 + (vm[i] / Math.max(1, sm[i]) - 1) * strength, 0.55, 1.8);
        S.gain[i] += (target - S.gain[i]) * 0.15;
      }
    } else S.gain = [1, 1, 1];
  }
  if (!S.cur) return;
  const kk = (S.cur.w / S.photoFace.w) * +$("size").value / S.spScale;
  let img = S.sprite;
  if (+$("match").value > 0) { applyTint(S.gain); img = S.tint; }
  ctx.save();
  ctx.translate(S.cur.cx + +$("offX").value * S.cur.w, S.cur.cy + +$("offY").value * S.cur.w);
  ctx.rotate(S.cur.ang);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, -S.spx * kk, -S.spy * kk, img.width * kk, img.height * kk);
  ctx.restore();
}

function tick() {
  if (!S.running) return;
  renderFrame();
  const d = video.duration || 1;
  $("prog").style.width = Math.min(100, (video.currentTime / d) * 100) + "%";
  setStatus(`Recording… ${Math.round(video.currentTime)}s / ${Math.round(d)}s`);
  schedule();
}
function schedule() {
  if (!S.running) return;
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
  else requestAnimationFrame(tick);
}

/* ---------- record ---------- */
function ensureAudio() {
  if (S.actx) return;
  S.actx = new (window.AudioContext || window.webkitAudioContext)();
  S.audioSrc = S.actx.createMediaElementSource(video);
  S.audioDest = S.actx.createMediaStreamDestination();
  S.audioSrc.connect(S.audioDest);
}
function pickMime() {
  const list = ["video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
  return list.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
}
async function start() {
  S.filt = newFilters(); S.cur = null; S.gain = [1, 1, 1]; S.lastT = -1; S.chunks = []; S.lastTs = 0;
  $("dl").style.display = "none"; $("result").style.display = "none";
  sizeCanvas();
  const stream = canvas.captureStream(30);
  try { ensureAudio(); await S.actx.resume(); const a = S.audioDest.stream.getAudioTracks()[0]; if (a) stream.addTrack(a); } catch (e) { console.warn("No audio", e); }
  try { if (navigator.wakeLock) S.wake = await navigator.wakeLock.request("screen"); } catch {}
  S.mime = pickMime();
  S.recorder = new MediaRecorder(stream, S.mime ? { mimeType: S.mime, videoBitsPerSecond: 4_000_000 } : undefined);
  S.recorder.ondataavailable = (e) => e.data && e.data.size && S.chunks.push(e.data);
  S.recorder.onstop = finalize;
  video.currentTime = 0;
  await new Promise((r) => setTimeout(r, 150));
  await video.play();
  S.recorder.start(1000);
  S.running = true; refresh(); schedule();
}
function stop() {
  if (!S.running) return;
  S.running = false; video.pause();
  try { S.wake && S.wake.release(); } catch {}
  if (S.recorder && S.recorder.state !== "inactive") S.recorder.stop();
  refresh();
}
function finalize() {
  const type = (S.mime || "video/webm").split(";")[0];
  const blob = new Blob(S.chunks, { type });
  const url = URL.createObjectURL(blob);
  const ext = type.includes("mp4") ? "mp4" : "webm";
  const dl = $("dl"); dl.href = url; dl.download = `genjutsu-swap.${ext}`; dl.style.display = "inline-block";
  const r = $("result"); r.src = url; r.style.display = "block";
  $("prog").style.width = "100%";
  setStatus("Done. Preview below, or download.");
  refresh();
}
video.addEventListener("ended", () => { if (S.running) { renderFrame(); stop(); } });

/* ---------- wiring ---------- */
$("photoIn").addEventListener("change", (e) => e.target.files[0] && loadPhoto(e.target.files[0]).catch((x) => setStatus("Photo error: " + x.message)));
$("videoIn").addEventListener("change", (e) => e.target.files[0] && loadVideo(e.target.files[0]).catch((x) => setStatus("Video error: " + x.message)));
$("consent").addEventListener("change", refresh);
$("startBtn").addEventListener("click", () => start().catch((x) => { setStatus("Error: " + x.message); S.running = false; refresh(); }));
$("stopBtn").addEventListener("click", stop);
$("mode").addEventListener("change", buildSprite);
$("res").addEventListener("change", () => S.videoReady && !S.running && sizeCanvas());
for (const id of ["size", "offY", "offX", "match"]) $(id).addEventListener("input", () => ($(id + "O").textContent = (+$(id).value).toFixed(2)));

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").then(() => setTimeout(offlineNote, 1500)).catch(() => {});
loadModels();
