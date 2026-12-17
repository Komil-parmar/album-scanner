"""Finding the test photos: zips in photos/ are unpacked into a folder of the same name,
and photos can sit in subfolders (one per batch). Names are paths like 'batch1/IMG_0001.jpg'."""
import json, os, re, shutil, zipfile

APP_CORNERS = '_app_corners.json'  # written next to the frames from an app export "with full camera frames"

EXT = ('.jpg', '.jpeg', '.png', '.webp')

def unpack_zips(root):
    """photos/batch1.zip -> photos/batch1/ (images only, flattened). Skipped if the folder exists."""
    for z in sorted(os.listdir(root)):
        if not z.lower().endswith('.zip'):
            continue
        dest = os.path.join(root, z[:-4])
        if os.path.isdir(dest):
            continue
        tmp = dest + '.unpacking'
        shutil.rmtree(tmp, ignore_errors=True)
        os.makedirs(tmp)
        n = 0
        with zipfile.ZipFile(os.path.join(root, z)) as zf:
            names = [i.filename.replace('\\', '/') for i in zf.infolist()]
            # an app export with full camera frames: use the uncropped frames (and the app's corners), not the crops
            frames = 'scans.json' in names and any(x.startswith('originals/') for x in names)
            if frames:
                info = json.loads(zf.read('scans.json'))
                app = {s['original'].rsplit('/', 1)[-1]: {'corners': s['corners'], 'frame': s['frame']} for s in info.get('scans', [])}
                json.dump(app, open(os.path.join(tmp, APP_CORNERS), 'w'), indent=1)
            for info in zf.infolist():
                name = info.filename.replace('\\', '/')
                base = name.rsplit('/', 1)[-1]
                if info.is_dir() or '__MACOSX/' in name or base.startswith('.') or not base.lower().endswith(EXT):
                    continue
                if frames and not name.startswith('originals/'):
                    continue
                out, k = os.path.join(tmp, base), 2
                while os.path.exists(out):
                    stem, ext = os.path.splitext(base)
                    out, k = os.path.join(tmp, f'{stem}_{k}{ext}'), k + 1
                with zf.open(info) as src, open(out, 'wb') as dst:
                    shutil.copyfileobj(src, dst)
                n += 1
        os.replace(tmp, dest)
        print(f'Unpacked {z}: {n} {"full camera frames" if frames else "photos"} into {z[:-4]}\\')

def _natural(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', s)]

def list_photos(root):
    out = []
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if not x.startswith('.') and not x.endswith('.unpacking')]
        for f in files:
            if f.lower().endswith(EXT) and not f.startswith('.'):
                out.append(os.path.relpath(os.path.join(d, f), root).replace(os.sep, '/'))
    return sorted(out, key=_natural)

def photo_path(root, name):
    """Full path for a photo name, or None if it would point outside the photos folder."""
    root = os.path.abspath(root)
    f = os.path.abspath(os.path.join(root, name))
    if os.path.commonpath([root, f]) != root or not f.lower().endswith(EXT) or not os.path.isfile(f):
        return None
    return f

def app_corners(root):
    """{photo name: {'corners': [[x, y] x4], 'frame': [w, h]}} for frames that came with the app's corners."""
    out = {}
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if not x.startswith('.') and not x.endswith('.unpacking')]
        if APP_CORNERS in files:
            rel = os.path.relpath(d, root).replace(os.sep, '/')
            for base, v in json.load(open(os.path.join(d, APP_CORNERS))).items():
                out[base if rel == '.' else f'{rel}/{base}'] = v
    return out
