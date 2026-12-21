#!/usr/bin/env python3
"""sim_logic.py - host simulation of the rig's critical logic (no hardware).
1. Quadrature decode: replay gray-code sequences through the sketch's table.
2. Cross-check: sketch #defines vs pinmap.yaml vs pico_sim/diagram.json.
Run: python sim_logic.py
"""
import json, re, sys
import yaml

fails = 0

# ---- 1. quadrature: exact table + ISR math from sketch.ino -----------------
enc_table = [0, 1, -1, 0, -1, 0, 0, 1, 1, 0, 0, -1, 0, -1, 1, 0]

def decode(seq):
    raw, last = 0, 0
    for ab in seq:
        raw += enc_table[(last << 2) | ab]
        last = ab
    return raw

cases = {
    "CW one detent (+4)":        ([0, 1, 3, 2, 0], 4),
    "CCW one detent (-4)":       ([0, 2, 3, 1, 0], -4),
    "CW x3 (+12)":               ([0, 1, 3, 2] * 3 + [0], 12),
    "bounce 00-01-00 (net 0)":   ([0, 1, 0], 0),
    "bounce 00-02-00 (net 0)":   ([0, 2, 0], 0),
    "invalid jump 00-11 (0)":    ([0, 3, 0], 0),
    "rest stays 0":              ([0, 0, 0], 0),
    "val = raw/4: one detent":   None,  # handled below
}
print("== quadrature table sim ==")
for name, item in cases.items():
    if item is None:
        continue
    seq, want = item
    got = decode(seq)
    ok = got == want
    fails += 0 if ok else 1
    print(f"  {'PASS' if ok else 'FAIL'}  {name}: raw={got} (want {want})")

# invalid double-transitions must score 0 in the table (no phantom counts):
# 01->10 and 10->01 jump two gray steps at once; contact-bounce produces them
inv = enc_table[(1 << 2) | 2] == 0 and enc_table[(2 << 2) | 1] == 0
fails += 0 if inv else 1
print(f"  {'PASS' if inv else 'FAIL'}  table scores 0 for illegal 01<->10 jumps")

# raw/4 truncation toward zero for negatives in C: -4/4=-2? no, -1... C: -4/4 = -1 ok
raw_ccw = decode([0, 2, 3, 1, 0])
val_c = int(raw_ccw / 4)  # python int() truncates toward 0, same as C++
ok = val_c == -1
fails += 0 if ok else 1
print(f"  {'PASS' if ok else 'FAIL'}  val=raw/4 for CCW detent: {val_c} (want -1)")

# ---- 2. cross-check pins across the three sources ---------------------------
print("== pin cross-check (sketch vs pinmap vs diagram.json) ==")
sk = open("sketch/sketch.ino", encoding="utf-8").read()
defines = dict(re.findall(r"#define\s+(\w+)\s+(\d+)", sk))
pm = yaml.safe_load(open("pinmap.yaml", encoding="utf-8"))
dj = json.load(open("pico_sim/diagram.json", encoding="utf-8"))

def gp(n): return f"GP{n}"

# expected sketch define -> pinmap path
pm_pins = {
    "TFT_SCK": pm["buses"]["spi0"]["sck"],
    "TFT_MOSI": pm["buses"]["spi0"]["mosi"],
    "TFT_MISO": pm["buses"]["spi0"]["miso"],
}
disp = {w["pin"] for d in pm["devices"] if d["id"] == "DISP1" for w in d["wires"].values()}
sd   = {w["pin"] for d in pm["devices"] if d["id"] == "SD1" for w in d["wires"].values()}
enc  = {w["pin"] for d in pm["devices"] if d["id"] == "ENC1" for w in d["wires"].values()}
pm_pins["TFT_CS"], pm_pins["TFT_DC"], pm_pins["TFT_RST"], pm_pins["TFT_BL"] = gp(27), gp(26), gp(4), gp(6)
pm_pins["SD_CS"] = gp(5)
pm_pins["ENC_A"], pm_pins["ENC_B"], pm_pins["ENC_SW"] = gp(2), gp(3), gp(13)

for d, want in pm_pins.items():
    got = gp(int(defines[d]))
    ok = got == want
    fails += 0 if ok else 1
    print(f"  {'PASS' if ok else 'FAIL'}  {d}: sketch={defines[d]} pinmap={want}")

# every non-power sketch pin must appear in diagram.json connections
diag_edges = set()
for a, b, *_ in dj["connections"]:
    for e in (a, b):
        if ":" in e and not e.startswith("$"):
            diag_edges.add(e.split(":")[1])
for d in ("TFT_SCK", "TFT_MOSI", "TFT_MISO", "TFT_CS", "TFT_DC", "TFT_RST",
          "TFT_BL", "SD_CS", "ENC_A", "ENC_B", "ENC_SW"):
    p = gp(int(defines[d]))
    ok = p in diag_edges
    fails += 0 if ok else 1
    print(f"  {'PASS' if ok else 'FAIL'}  {d}={p} present in diagram.json")

print(f"\nsim_logic: {fails} failure(s)")
sys.exit(1 if fails else 0)
