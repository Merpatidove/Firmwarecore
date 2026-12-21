#!/usr/bin/env python3
"""assemble.py - assembled Bacakilat product mockup as STL. v2: handheld stack.

Device concept (like a small e-reader):
  - bottom shell (printed) 104 x 48 x 10, walls 2mm, floor 2mm
  - LiPo 503548 (34x50x5) inside the shell
  - carrier PCB 100x44x1.6 on standoffs 6mm above shell floor
  - Pico (real mesh, headers down) seated on carrier at left
  - TP4057 charger flat at back-left; USB-C pokes through shell edge
  - SD breakout flat at right-front; card slot faces +X edge
  - KY-040 encoder beside the screen at front-left; knob pokes through shell top? no:
    this mockup has no top shell - open deck like a dev board product
  - TFT bar module standing upright in a front slot, screen facing user (-Y)
All units mm, Z up, origin = shell front-left-bottom corner.
"""
import math
import os
import struct

import numpy as np

OUT = "kicad/3d/stl"
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------- STL IO
def load_stl(path):
    with open(path, "rb") as f:
        f.read(80)
        n = struct.unpack("<I", f.read(4))[0]
        data = np.frombuffer(f.read(n * 50), dtype=np.uint8).reshape(n, 50)
        tri = data[:, 12:48].copy().view("<f4").reshape(n, 3, 3)
    return tri.astype(np.float64)

def save_stl(path, tris):
    n = len(tris)
    tris = tris.astype("<f4")
    buf = bytearray()
    buf += b"\0" * 80
    buf += struct.pack("<I", n)
    for t in tris:
        v1, v2 = t[1] - t[0], t[2] - t[0]
        nrm = np.cross(v1, v2)
        ln = np.linalg.norm(nrm)
        nrm = nrm / ln if ln > 1e-12 else np.array([0.0, 0.0, 1.0])
        buf += struct.pack("<3f", *nrm)
        for v in t:
            buf += struct.pack("<3f", *v)
        buf += struct.pack("<H", 0)
    with open(path, "wb") as f:
        f.write(buf)

def xform(tris, scale=1.0, rotz=0.0, rotx=0.0, dx=0.0, dy=0.0, dz=0.0):
    t = tris.copy()
    if scale != 1.0:
        t *= scale
    if rotz:
        c, s = math.cos(math.radians(rotz)), math.sin(math.radians(rotz))
        R = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
        t = t @ R.T
    if rotx:
        c, s = math.cos(math.radians(rotx)), math.sin(math.radians(rotx))
        R = np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
        t = t @ R.T
    t[..., 0] += dx; t[..., 1] += dy; t[..., 2] += dz
    return t

def box_tris(w, d, h):  # centered xy, base z=0
    x0, x1, y0, y1, z0, z1 = -w/2, w/2, -d/2, d/2, 0, h
    v = np.array([[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],
                  [x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]])
    f = [(0,2,1),(0,3,2),(4,5,6),(4,6,7),(0,1,5),(0,5,4),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,0,4),(3,4,7)]
    return np.array([[v[a], v[b], v[c]] for a, b, c in f])

def cyl_tris(r, h, n=24):
    a = np.linspace(0, 2*np.pi, n, endpoint=False)
    ring0 = np.stack([r*np.cos(a), r*np.sin(a), np.zeros(n)], 1)
    ring1 = ring0 + [0, 0, h]
    c0 = np.array([[0, 0, 0]]); c1 = np.array([[0, 0, h]])
    tris = []
    for i in range(n):
        j = (i+1) % n
        tris += [[ring0[i], ring0[j], ring1[j]], [ring0[i], ring1[j], ring1[i]]]
        tris += [[c0[0], ring0[j], ring0[i]], [c1[0], ring1[i], ring1[j]]]
    return np.array(tris)

# ================================================================ LAYOUT
parts = []

SHELL_W, SHELL_D, SHELL_H = 104.0, 48.0, 10.0
FLOOR = 2.0
STANDOFF = 6.0          # PCB deck height above shell floor
DECK_Z = FLOOR + STANDOFF  # 8.0 - top of standoffs = bottom of carrier PCB

# ---- bottom shell: hollow box (4 walls + floor), open top
def shell_tris(w, d, h, wall, floor):
    t = []
    outer = box_tris(w, d, h)
    t.append(outer)
    # carve: inner cavity box removed visually by placing inner walls inverted...
    # honest approach for a mockup: solid floor slab + 4 wall slabs on top
    t = [box_tris(w, d, floor)]                      # floor
    t.append(xform(box_tris(w, wall, h - floor), dx=0, dy=-(d/2 - wall/2), dz=floor))  # front wall
    t.append(xform(box_tris(w, wall, h - floor), dx=0, dy=(d/2 - wall/2), dz=floor))   # back wall
    t.append(xform(box_tris(wall, d - 2*wall, h - floor), dx=-(w/2 - wall/2), dz=floor))  # left
    t.append(xform(box_tris(wall, d - 2*wall, h - floor), dx=(w/2 - wall/2), dz=floor))   # right
    return np.concatenate(t)

# shell centered at (52, 24) so origin = front-left-bottom corner
parts.append(("shell", xform(shell_tris(SHELL_W, SHELL_D, SHELL_H, 2.0, FLOOR), dx=52, dy=24)))

# ---- 4 standoffs under the carrier deck
so = cyl_tris(2.5, STANDOFF)
for sx, sy in [(15, 10), (85, 10), (15, 38), (85, 38)]:
    parts.append(("standoff", xform(so, dx=sx, dy=sy, dz=FLOOR)))

# ---- carrier PCB 100x44x1.6, center (52,24), top of standoffs
parts.append(("pcb", xform(box_tris(100.0, 44.0, 1.6), dx=52, dy=24, dz=DECK_Z)))
PCB_TOP = DECK_Z + 1.6  # 9.6

# ---- LiPo 503548 (34x50x5) inside shell under the deck: rotate to fit (50 along X)
lipo = box_tris(50.0, 34.0, 5.0)
lipo = xform(lipo, dx=52, dy=24, dz=FLOOR)
parts.append(("lipo", lipo))
lead = box_tris(2.0, 10.0, 1.6)
lead = xform(lead, dx=76, dy=24, dz=FLOOR)
parts.append(("lipo_lead", lead))

# ---- Pico (Pico_H real mesh): PCB center (30,24); seat pins to deck.
# Pico model z: -6.35 (pin tips) .. +6.44 (top of USB?); Pico PCB bottom ~ z=-6.35+? ;
# simply put pin tips at PCB_TOP.
pico = load_stl(os.path.join(OUT, "pico.stl"))
mn, mx = pico.reshape(-1, 3).min(0), pico.reshape(-1, 3).max(0)
print("pico bounds", mn.round(2), mx.round(2))
# rotate: model long axis Y -> X; USB toward -X (left edge)
pico_t = xform(pico, rotz=90, dx=30, dy=24, dz=PCB_TOP + 6.35)
parts.append(("pico", pico_t))

# ---- TP4057 charger 17x26x3.2 flat at back-left area on deck; USB-C through back wall
chg = box_tris(17.0, 26.0, 3.2)
chg = xform(chg, dx=10, dy=30, dz=PCB_TOP)
parts.append(("chg", chg))
usbc = box_tris(9.0, 3.4, 3.0)
usbc = xform(usbc, dx=10, dy=44.5, dz=PCB_TOP + 0.2)
parts.append(("chg_usbc", usbc))

# ---- SD breakout 24x28x8.5 at right on deck; slot facing +X (right edge)
sd = box_tris(24.0, 28.0, 8.5)
sd = xform(sd, dx=88, dy=20, dz=PCB_TOP)
parts.append(("sd", sd))
slot = box_tris(2.0, 16.0, 2.0)
slot = xform(slot, dx=99.5, dy=20, dz=PCB_TOP + 3.0)
parts.append(("sd_slot", slot))

# ---- KY-040 encoder 14x13x8 + shaft + knob, front-left on deck
enc = box_tris(14.0, 13.0, 8.0)
enc = xform(enc, dx=10, dy=10, dz=PCB_TOP)
parts.append(("enc_body", enc))
shaft = cyl_tris(4.75, 10)
shaft = xform(shaft, dx=10, dy=10, dz=PCB_TOP + 8)
parts.append(("enc_shaft", shaft))
knob = cyl_tris(6.0, 15, n=18)
knob = xform(knob, dx=10, dy=10, dz=PCB_TOP + 16)
parts.append(("enc_knob", knob))

# ---- TFT bar module standing upright in FRONT wall slot; screen faces -Y (user).
# Module PCB 3.4 thick (Y), 17 tall (Z), 69.4 wide (X) - landscape orientation.
tft = box_tris(69.4, 3.4, 17.0)
tft = xform(tft, dx=62, dy=6, dz=PCB_TOP + 2)
parts.append(("tft_pcb", tft))
# glass on the -Y face: 66 x 15.5 x thin
glass = box_tris(66.0, 1.0, 15.5)
glass = xform(glass, dx=62, dy=3.5, dz=PCB_TOP + 2.5)
parts.append(("tft_glass", glass))

# ================================================================ MERGE
allt = []
for lab, t in parts:
    allt.append(t)
BIG = np.concatenate(allt)
print("total tris", len(BIG))
save_stl(os.path.join(OUT, "bacakilat_assembled.stl"), BIG)
print("wrote", os.path.getsize(os.path.join(OUT, "bacakilat_assembled.stl")), "B")
for lab, t in parts:
    save_stl(os.path.join(OUT, f"part_{lab}.stl"), t)
print("per-part:", len(parts))
