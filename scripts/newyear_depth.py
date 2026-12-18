"""Make a depth map for an old photo, for the New Year edition's 3D effect.

Uses Depth Anything V2 Small (Apache-2.0) as ONNX, run on the CPU:
    https://huggingface.co/onnx-community/depth-anything-v2-small
Put the model at assets/models/depth_anything_v2_small.onnx (git-ignored).

usage: python scripts/newyear_depth.py photo.jpg depth.png [--long 770]

The depth map is an 8-bit grayscale PNG the same size as the photo:
white = near, black = far. It's smoothed a little so the effect doesn't tear
at edges.
"""
import argparse
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "assets" / "models" / "depth_anything_v2_small.onnx"
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

_session = None


def session():
    global _session
    if _session is None:
        _session = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    return _session


def infer(img, long_side):
    """Relative inverse depth (bigger = nearer) for an RGB image, at the model's size."""
    w, h = img.size
    scale = long_side / max(w, h)
    mw = max(14, round(w * scale / 14) * 14)
    mh = max(14, round(h * scale / 14) * 14)
    x = np.asarray(img.resize((mw, mh), Image.BICUBIC), dtype=np.float32) / 255.0
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
    s = session()
    out = s.run(None, {s.get_inputs()[0].name: x})[0]
    return out.reshape(out.shape[-2], out.shape[-1])


def depth_map(img, long_side=770, tile=None):
    """Depth for the whole photo. Very wide photos (panoramas) are done in
    overlapping square-ish tiles so each tile keeps enough detail."""
    img = img.convert("RGB")
    w, h = img.size
    if tile is None:
        tile = w / h > 2.5
    if not tile:
        d = infer(img, long_side)
        d = (d - d.min()) / max(1e-6, d.max() - d.min())
        return Image.fromarray(d).resize((w, h), Image.BICUBIC)

    # Tiles of width 2h with 50% overlap, blended with a triangle weight.
    tw = min(w, 2 * h)
    step = tw // 2
    starts = list(range(0, max(1, w - tw) + 1, step))
    if starts[-1] + tw < w:
        starts.append(w - tw)
    acc = np.zeros((h, w), np.float32)
    wsum = np.zeros((h, w), np.float32)
    ramp = np.minimum(np.linspace(0.05, 1, tw), np.linspace(1, 0.05, tw))[None, :].astype(np.float32)
    for x0 in starts:
        crop = img.crop((x0, 0, x0 + tw, h))
        d = infer(crop, long_side)
        # Normalise each tile robustly so tiles agree on the scale.
        lo, hi = np.percentile(d, 2), np.percentile(d, 98)
        d = np.clip((d - lo) / max(1e-6, hi - lo), 0, 1)
        d = np.asarray(Image.fromarray(d).resize((tw, h), Image.BICUBIC))
        acc[:, x0:x0 + tw] += d * ramp
        wsum[:, x0:x0 + tw] += ramp
    d = acc / np.maximum(wsum, 1e-6)
    return Image.fromarray(d)


def save(depth, path, blur=2):
    a = np.asarray(depth, dtype=np.float32)
    a = (np.clip(a, 0, 1) * 255).astype(np.uint8)
    out = Image.fromarray(a, "L")
    if blur:
        out = out.filter(ImageFilter.GaussianBlur(blur))
    out.save(path, optimize=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("photo")
    p.add_argument("out")
    p.add_argument("--long", type=int, default=770, help="model input size (long side, multiple of 14)")
    p.add_argument("--tile", action="store_true", help="force tiling (panoramas)")
    a = p.parse_args()
    img = Image.open(a.photo)
    save(depth_map(img, a.long, True if a.tile else None), a.out)
    print("wrote", a.out)


if __name__ == "__main__":
    main()
