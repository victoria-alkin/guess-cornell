"""Build the New Year edition's old photos.

Reads scripts/newyear_sources.json (one entry per photo: where it came from,
how to crop it, text to paint out, the answer) and writes:
  panos/<hash>.jpg             the cleaned photo
  panos/<hash>.depth.png       its depth map (only for photos with "view": "3d")

Flat photos are shown like a small panorama by default: the viewer starts zoomed
in and you drag around them. FLAT_FOV is how many degrees their longer side spans.
  data/newyear.json            the rounds, with answers (server-only)

Raw downloads live in assets/newyear/raw/ (git-ignored). Run with the depth
environment:  .depth-venv/Scripts/python scripts/build_newyear.py
"""
import hashlib
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from newyear_depth import depth_map, save as save_depth  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "assets" / "newyear" / "raw"
OUT = ROOT / "panos"
SOURCES = ROOT / "scripts" / "newyear_sources.json"
DATA = ROOT / "data" / "newyear.json"
Image.MAX_IMAGE_PIXELS = None

MAX_W = {"pano": 8000, "photo": 4000, "3d": 2400}
FLAT_FOV = 55
QUALITY = 85


def frac_box(box, w, h):
    """[x0, y0, x1, y1] as fractions of the image (0..1) -> pixels."""
    x0, y0, x1, y1 = box
    return int(x0 * w), int(y0 * h), int(x1 * w), int(y1 * h)


def clean(src, entry):
    img = Image.open(src).convert("RGB")
    w, h = img.size
    # Paint out text (printed years, captions, photographers' marks) first, on the
    # full image, so the crop can't cut a patch in half.
    patches = entry.get("paint", [])
    if patches:
        a = cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)
        mask = np.zeros((h, w), np.uint8)
        for box in patches:
            x0, y0, x1, y1 = frac_box(box, w, h)
            mask[y0:y1, x0:x1] = 255
        a = cv2.inpaint(a, mask, max(3, w // 400), cv2.INPAINT_TELEA)
        img = Image.fromarray(cv2.cvtColor(a, cv2.COLOR_BGR2RGB))
    if entry.get("crop"):
        img = img.crop(frac_box(entry["crop"], w, h))
    if entry.get("grayscale"):
        img = img.convert("L").convert("RGB")
    max_w = MAX_W["3d" if entry.get("view") == "3d" else entry["kind"]]
    if img.width > max_w:
        img = img.resize((max_w, round(img.height * max_w / img.width)), Image.LANCZOS)
    return img


def main():
    sources = json.loads(SOURCES.read_text(encoding="utf8"))
    # Each entry has a day (1-5); rounds keep their file order within a day.
    sources = sorted(sources, key=lambda e: e["day"])
    rounds = []
    for entry in sources:
        raw = next(iter(sorted(RAW.glob(entry["raw"] + ".*"))), None)
        if not raw:
            print(f"!! {entry['name']}: no raw file for {entry['raw']} in {RAW}")
            continue
        parts = {k: entry.get(k) for k in ("crop", "paint", "grayscale", "kind")}
        if entry["kind"] == "photo" and entry.get("view") != "3d":
            parts["w"] = MAX_W["photo"]  # flat photos are now bigger, for zooming in
        recipe = json.dumps(parts, sort_keys=True)
        digest = hashlib.sha256((raw.name + "|" + recipe + f"|{QUALITY}").encode()).hexdigest()[:16]
        photo = OUT / f"{digest}.jpg"
        img = None
        if not photo.exists():
            img = clean(raw, entry)
            img.save(photo, "JPEG", quality=QUALITY, optimize=True, progressive=True)
        size = Image.open(photo).size
        out = {
            "id": digest, "name": entry["name"], "lat": entry["lat"], "lng": entry["lng"],
            "day": entry["day"], "image": photo.name, "px": size[0], "kind": entry["kind"],
            "yearFrom": entry["yearFrom"], "yearTo": entry.get("yearTo", entry["yearFrom"]),
            "funFact": entry.get("funFact"), "credit": entry["credit"], "source": entry["source"],
        }
        if entry["kind"] == "pano":
            out["haov"] = entry["haov"]
            out["vaov"] = round(entry["haov"] * size[1] / size[0], 2)
            if "startYaw" in entry:
                out["startYaw"] = entry["startYaw"]
        elif entry.get("view") != "3d":
            long_side = max(size)
            out["haov"] = round(FLAT_FOV * size[0] / long_side, 2)
            out["vaov"] = round(FLAT_FOV * size[1] / long_side, 2)
        else:
            depth = OUT / f"{digest}.depth.png"
            if not depth.exists():
                img = img or Image.open(photo)
                small = img.copy()
                small.thumbnail((1200, 1200))  # depth maps don't need full detail
                save_depth(depth_map(small), depth)
            out["depth"] = depth.name
            for k in ("strength", "focus"):
                if k in entry:
                    out[k] = entry[k]
        rounds.append(out)
        print(f"{entry['name']} ({out['yearFrom']}{'' if out['yearTo'] == out['yearFrom'] else '-' + str(out['yearTo'])}) -> {photo.name} {size[0]}x{size[1]}")
    DATA.write_text(json.dumps(rounds, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    print(f"Wrote {len(rounds)} rounds to {DATA}")


if __name__ == "__main__":
    main()
