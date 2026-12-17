# Which detector finds your photos best?

A test kit that runs 13 open-source corner/outline models, plus the app's current detector, on **your own** shots and scores them against corners you mark by hand.

## Steps

1. **Take test shots.** Use your phone's normal camera app: 20–30 shots, aimed at album photos exactly the way you would scan them (same album, same lighting, some held in your hand, a few awkward ones). Copy them into `bench\photos`.
2. **Mark the true corners.** Double-click `1-mark-corners.bat`. A page opens. For each shot, click the 4 corners of the **photo you were aiming at** (not the plastic sleeve). Press Enter for the next one. It takes about 10 seconds a photo.
3. **Run the comparison.** Double-click `2-compare.bat`. The first run takes about a minute per photo because the largest models are slow on a CPU. Later runs reuse the results. A report opens in the browser.

## Reading the report

- **Success**: every corner within 3% of the photo's diagonal. Usable as is, or after a tiny nudge.
- **Exact**: within 1%. No fixing needed.
- **"+ edge refine"**: the same model, followed by the app's sub-pixel edge fitting.
- **Could run on**: whether it is small enough for the phone's live camera, or laptop only.
- Green outline = your corners. Red = the detector's.

Models: DocCornerNet LEAN (scanic), LDED, DocAligner (4 sizes), U2-Net (2 sizes), IS-Net, BiRefNet (2 sizes), MobileSAM and SAM ViT-B (clicking the middle of the frame). LDED is test-only: its authors publish no licence.
