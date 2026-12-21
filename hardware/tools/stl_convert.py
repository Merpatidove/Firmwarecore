#!/usr/bin/env python3
"""stl_convert.py - convert KiCad STEP models to STL for the mockup assembly.
Uses cadquery/OCP if present, else records STEP files for manual conversion."""
import os, sys, subprocess

K = r"C:\Users\ThinkPad\AppData\Local\Programs\KiCad\10.0\share\kicad\3dmodels"
OUT = os.path.join("kicad", "3d", "stl")
os.makedirs(OUT, exist_ok=True)

WANT = {
    "pico":      r"Module.3dshapes\RaspberryPi_Pico_H.step",
    "hdr8":      r"Connector_PinHeader_2.54mm.3dshapes\PinHeader_1x08_P2.54mm_Vertical.step",
    "hdr20":     r"Connector_PinHeader_2.54mm.3dshapes\PinHeader_1x20_P2.54mm_Vertical.step",
}

def resolve(p):
    return os.path.normpath(os.path.join(K, p))

targets = []
for name, rel in WANT.items():
    p = resolve(rel)
    if os.path.exists(p):
        targets.append((name, p))
    else:
        print(f"MISSING: {name} -> {p}")

# search for the actual Pico STEP location
for root, dirs, files in os.walk(K):
    for f in files:
        if f in ("RaspberryPi_Pico.step", "RaspberryPi_Pico_H.step"):
            print("FOUND:", os.path.join(root, f))

if not targets:
    sys.exit("nothing convertible yet")

try:
    from OCP.STEPControl import STEPControl_Reader
    from OCP.StlAPI import StlAPI_Writer
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.gp import gp_Trsf, gp_Vec, gp_Ax1, gp_Pnt, gp_Dir

    def step_to_stl(src, dst, lin=0.15):
        r = STEPControl_Reader()
        if r.ReadFile(src) != IFSelect_RetDone:
            raise RuntimeError("read fail " + src)
        r.TransferRoots()
        shape = r.OneShape()
        BRepMesh_IncrementalMesh(shape, lin, False, 0.3, True)
        w = StlAPI_Writer()
        w.ASCIIMode = False
        if not w.Write(shape, dst):
            raise RuntimeError("write fail " + dst)
        print(f"OK {os.path.basename(src)} -> {dst} ({os.path.getsize(dst)}B)")

    for name, p in targets:
        step_to_stl(p, os.path.join(OUT, name + ".stl"))
except ImportError as e:
    print("no OCP:", e)
    sys.exit(2)
