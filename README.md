# Genjutsu Swap Offline (free, runs on the iPhone SE 3)

Cuts the person out of a photo and pins them onto the face in a video. Everything runs on the phone's
own chip in Safari. Not generative AI: it is a tracked cut-out, so it looks like a sticker, but with
better blending than a plain overlay.

What's improved over the first version
- Colour match: the photo's face colour/brightness is pulled toward the video's lighting (slider).
- Cleaner edges: the cut-out edge is tightened so no pale halo from the old background.
- Smoother neck: the bottom of the head fades out in an eased curve.
- Steadier tracking: a One Euro filter removes jitter without lagging on fast movement.
- Offline: after one online visit the app and its models are saved on the phone.
- The screen is kept awake while recording.

## Put it on the phone
1. On github.com create a NEW public repo, e.g. `swapoffline`.
2. Add file > Upload files, select ALL files from this folder (index.html, app.js, sw.js,
   manifest.json, icon.svg), Commit.
3. Settings > Pages > Deploy from a branch > main > / (root) > Save.
4. Open https://YOUR-USERNAME.github.io/swapoffline/ in Safari while online.
   Wait for "Ready", then reload once. It should say it is saved for offline use.
5. Share > Add to Home Screen. Turn on aeroplane mode to test.

## Use
Add a photo (clear, front-facing, plain background helps) and a video, tick consent, Start swap.
It records in real time, so a 2-minute video takes 2 minutes. Keep Safari open and in front.
Try Colour match around 0.6 to 1.0, and Size 1.2 to 1.5 so the new head covers the old one.

## Honest limits
- It does not change expression, rotate the head in 3D or re-light the photo. Big head turns will look flat.
- If the video has several people, the largest face is used.
- On first visit it needs internet to download the AI models once (about 10 MB).
- Only use photos and footage of people who have agreed.
