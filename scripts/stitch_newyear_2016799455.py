"""Join the two glass plates of LoC 2016799455 ("The Campus, Cornell University",
Detroit Publishing Co., c1900) into one panorama, from real pixels only.

Inputs (in assets/newyear/raw/, git-ignored, from loc.gov):
  2016799455-left.tif   .../det/4a00000/4a07000/4a07600/4a07665u.tif
  2016799455-right.tif  .../det/4a00000/4a07000/4a07600/4a07666u.tif
Output: assets/newyear/raw/2016799455-stitched.tif, which build_newyear.py uses.
"""
import cv2, numpy as np
from pathlib import Path
RAW = Path(__file__).resolve().parent.parent / "assets" / "newyear" / "raw"
L = cv2.imread(str(RAW / '2016799455-left.tif'), cv2.IMREAD_GRAYSCALE); R = cv2.imread(str(RAW / '2016799455-right.tif'), cv2.IMREAD_GRAYSCALE)
sift = cv2.SIFT_create(20000)
x0 = 3000
kl, dl = sift.detectAndCompute(L[:, x0:], None)
kr, dr = sift.detectAndCompute(R[:, :2400], None)
m = cv2.BFMatcher().knnMatch(dl, dr, k=2)
good = [a for a, b in m if a.distance < 0.7 * b.distance]
pl = np.float32([[kl[a.queryIdx].pt[0] + x0, kl[a.queryIdx].pt[1]] for a in good])
pr = np.float32([kr[a.trainIdx].pt for a in good])
H, inl = cv2.estimateAffinePartial2D(pr, pl, method=cv2.RANSAC, ransacReprojThreshold=4)
print(len(good), int(inl.sum())); print(H)
W = int(H[0, 2] + R.shape[1]) + 50; Hh = max(L.shape[0], R.shape[0]) + 100
Rw = cv2.warpAffine(R, H, (W, Hh), flags=cv2.INTER_LANCZOS4, borderValue=0)
Rm = cv2.warpAffine(np.full(R.shape, 255, np.uint8), H, (W, Hh), flags=cv2.INTER_NEAREST)
Lc = np.zeros((Hh, W), np.uint8); Lc[:L.shape[0], :L.shape[1]] = L
# seam: feather across 200px centred inside the overlap, away from both plates' black edges
seam = int((H[0, 2] + L.shape[1]) / 2); f = 200
alpha = np.clip((np.arange(W) - (seam - f / 2)) / f, 0, 1)[None, :] * (Rm > 0)
# match R's brightness to L's by the 5th/50th/95th percentiles of the overlap (away from edges)
ov = (Rm > 0) & (Lc > 0); ov[:, :int(H[0,2])+300] = False; ov[:, L.shape[1]-300:] = False; ov[:600] = False; ov[3500:] = False
pr_ = np.percentile(Rw[ov], [5, 50, 95]); pl_ = np.percentile(Lc[ov], [5, 50, 95]); print('tone', pr_, pl_)
Rt = np.clip(np.interp(Rw.astype(float), [0, *pr_, 255], [0, *pl_, 255]), 0, 255)
out = (Lc * (1 - alpha) + Rt * alpha).astype(np.uint8)
out = out[500:3600, 300:8150]
cv2.imwrite(str(RAW / '2016799455-stitched.tif'), out); print('final', out.shape)
