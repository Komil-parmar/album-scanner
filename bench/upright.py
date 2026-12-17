"""Turn scans upright, offline. Looks for faces (OpenCV YuNet, a 230 KB local model) in each of the
four orientations and keeps the one where faces stand upright (eyes above mouth).
Photos without clear faces get a best guess (the turn most of the set needed) and are listed to check.

    python upright.py [OUT_DIR]      reads photos/ (zips unpacked), writes OUT_DIR, prints numbers only
"""
import json, os, shutil, socket, sys

def _blocked(*a, **k):
    raise OSError('Blocked: upright.py runs offline')
socket.socket.connect = _blocked
socket.socket.connect_ex = _blocked

import numpy as np, cv2
from PIL import Image, ImageOps
from bench_files import unpack_zips, list_photos, photo_path

HERE = os.path.dirname(os.path.abspath(__file__))
PHOTOS = os.environ.get('BENCH_PHOTOS') or os.path.join(HERE, 'photos')
MODEL = os.path.join(HERE, 'models', 'face_detection_yunet_2023mar.onnx')
DET = cv2.FaceDetectorYN.create(MODEL, '', (320, 320), 0.6, 0.3, 5000)

def faces(bgr):
    """Upright-face evidence in this orientation: sum of scores of faces whose eyes are above the mouth."""
    total, n = 0.0, 0
    for long_side in (640, 1600):
        h, w = bgr.shape[:2]
        s = long_side / max(h, w)
        im = cv2.resize(bgr, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
        DET.setInputSize((im.shape[1], im.shape[0]))
        _, f = DET.detect(im)
        for r in (f if f is not None else []):
            eyes = (r[4:6] + r[6:8]) / 2
            mouth = (r[10:12] + r[12:14]) / 2
            v = mouth - eyes
            if np.linalg.norm(v) < 1:
                continue
            ang = np.degrees(np.arctan2(v[0], v[1]))  # 0 = mouth straight below the eyes
            if abs(ang) < 35 and r[14] >= 0.7:
                total += float(r[14]); n += 1
    return total, n

def decide(bgr):
    sc = [faces(np.ascontiguousarray(np.rot90(bgr, k))) for k in range(4)]
    tot = [s for s, _ in sc]
    k = int(np.argmax(tot))
    best, second = tot[k], sorted(tot)[-2]
    if best < 0.8:
        verdict = 'no faces'
    elif second > 0.5 * best:
        verdict = 'unsure'
    else:
        verdict = 'ok'
    return k, verdict, [round(t, 2) for t in tot], sc[k][1]

ORIENT = {1: 8, 2: 3, 3: 6}  # EXIF orientation that shows the pixels turned 90 / 180 / 270 deg anticlockwise

def save_turned(src, dst, k):
    """Copy the file byte for byte and, if it needs turning, add the standard EXIF orientation tag.
    The pixels are not re-encoded at all: viewers (Drive, Google Photos, Windows, phones) do the turn."""
    data = open(src, 'rb').read()
    if k:
        if data[:2] != b'\xff\xd8' or b'Exif\x00\x00' in data[:65536]:
            raise ValueError(f'{src}: not a plain JPEG without EXIF, not touching it')
        tiff = b'MM\x00\x2a\x00\x00\x00\x08' + b'\x00\x01' + b'\x01\x12\x00\x03\x00\x00\x00\x01' + ORIENT[k].to_bytes(2, 'big') + b'\x00\x00' + b'\x00\x00\x00\x00'
        payload = b'Exif\x00\x00' + tiff
        data = data[:2] + b'\xff\xe1' + (len(payload) + 2).to_bytes(2, 'big') + payload + data[2:]
    open(dst, 'wb').write(data)
    shutil.copystat(src, dst)

def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'upright')
    unpack_zips(PHOTOS)
    files = list_photos(PHOTOS)
    os.makedirs(out_dir, exist_ok=True)
    report, todo = {}, []
    for i, f in enumerate(files):
        src = photo_path(PHOTOS, f)
        im = ImageOps.exif_transpose(Image.open(src)).convert('RGB')
        k, verdict, tot, nf = decide(np.asarray(im)[:, :, ::-1])
        todo.append((f, src, k, verdict))
        report[os.path.basename(f)] = {'verdict': verdict, 'scores_by_turn': tot, 'faces': nf, 'best_turn': 90 * k}
        print(f'[{i + 1}/{len(files)}] {os.path.basename(f)}: {verdict}, faces say {90 * k} deg, scores {tot}', flush=True)
    # undecided photos: weak face evidence if there is some, else the turn most photos in this set needed
    sure = [k for _, _, k, v in todo if v == 'ok']
    common = max(range(4), key=sure.count) if sure else 0
    for f, src, k, verdict in todo:
        k_apply = k if verdict == 'ok' else (k if verdict == 'unsure' else common)
        name = os.path.basename(f)
        save_turned(src, os.path.join(out_dir, name), k_apply)
        report[name]['turn_ccw_deg'] = 90 * k_apply
    json.dump(report, open(os.path.join(out_dir, '_rotation_report.json'), 'w'), indent=1)
    v = [r['verdict'] for r in report.values()]
    print(f"\n{len(v)} photos: {v.count('ok')} decided by faces, {v.count('unsure')} unsure, {v.count('no faces')} without clear faces"
          f" (both given a best guess; most common turn {90 * common} deg)")
    print('check these:', ', '.join(n for n, r in report.items() if r['verdict'] != 'ok'))

if __name__ == '__main__':
    main()
