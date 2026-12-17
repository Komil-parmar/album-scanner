# Which detector finds your photos best?

A test kit that runs 13 open-source corner/outline models, plus the app's current detector, on **your own** shots and scores them against corners you mark by hand.

## Steps

1. **Take test shots.** Use your phone's normal camera app: 20–30 shots, aimed at album photos exactly the way you would scan them (same album, same lighting, some held in your hand, a few awkward ones). Copy them into `bench\photos`. Zip files work too: each zip is unpacked into its own folder (`batch1.zip` → `photos\batch1\`), so several batches can sit side by side.
2. **Mark the true corners.** Double-click `1-mark-corners.bat`. A page opens. For each shot, click the 4 corners of the **photo you were aiming at** (not the plastic sleeve). Press Enter for the next one. It takes about 10 seconds a photo. With several batches, pick one from the folder menu at the top; you don't have to mark them all.
3. **Run the comparison.** Double-click `2-compare.bat`. The first run takes about a minute per photo because the largest models are slow on a CPU. Only the photos you marked are compared (add `--all` to include the rest). Later runs reuse the results. A report opens in the browser, and `results\summary.json` holds the same scores as plain numbers.

## Full camera frames from the app

In the app's Export sheet, switch on **Include full camera frames** before downloading the ZIP. The ZIP then also holds every uncropped camera shot (`originals/`) and the corners the app used (`scans.json`). Drop that ZIP into `photos\`: the kit uses the full frames, the marking page starts from the app's corners (drag any that are off, including outward, then Enter), and the comparison adds a **Phone app (as scanned)** row: how good the corners your phone actually saved were.

## Where the models disagree

The comparison also writes `results\disagree.html`: the photos where the models' corners are furthest apart, with every model's outline in its own colour ("+ edge refine" variants dashed in the same colour). Use the **Models** panel to show or hide any model; the ranking updates to the models you have switched on. To see every photo, not just the marked ones, run `2-compare.bat --all`. If a run was stopped partway, `2-compare.bat --all --finished` builds the pages from the photos that already have every result. Rebuild the page alone with `python disagree.py`.

## Reading the report

- **Success**: every corner within 3% of the photo's diagonal. Usable as is, or after a tiny nudge.
- **Exact**: within 1%. No fixing needed.
- **"+ edge refine"**: the same model, followed by the app's sub-pixel edge fitting.
- **Could run on**: whether it is small enough for the phone's live camera, or laptop only.
- Green outline = your corners. Red = the detector's.

Models: DocCornerNet LEAN (scanic), LDED, DocAligner (4 sizes), U2-Net (2 sizes), IS-Net, BiRefNet (2 sizes), MobileSAM and SAM ViT-B (clicking the middle of the frame). LDED is test-only: its authors publish no licence.

## Privacy

Everything runs on this laptop. The models are files in `models\`, and `compare.py` blocks every network connection while it runs (Python and the Node detector both), so no photo can be sent anywhere. The marking page is served only to this computer (127.0.0.1). `photos\`, `truth.json` and `results\` are git-ignored, so pushing the repo never uploads them.
