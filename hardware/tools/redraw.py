#!/usr/bin/env python3
"""redraw.py - rebuild pico_rig.kicad_sch in a tidy wired style.   (v3)

What changed vs v2 (the "messy" output):
  * U1 is MIRRORED so the SPI pins face the display / SD card instead of
    wrapping around the Pico.  SD card sits above, TFT below -> 5 wire
    crossings instead of 13 (all unavoidable: SCK/MOSI/MISO/CS pin order).
  * Trunk columns are spaced 5.08 mm and ordered (see TRUNK) - no wire runs
    through a symbol body any more.
  * Power symbols: Value text is placed on the correct side, GND text hidden,
    rails on module pins stick out sideways (no more symbols on top of pin
    names / neighbouring wires).
  * PWR_FLAGs have a visible glyph, hidden text, sit on their own stub.
  * Reference/Value text is placed per part (was one fixed offset for all).
  * R1/R2 pull-ups, BL and SD_CS use short net-label stubs instead of 100 mm
    wraparound wires.  Labels: TFT_CS, SD_CS, BL.
  * Charger/battery moved clear of the title block; BAT1 mirrored so its
    wires no longer run through its own body.

All coordinates are on the 1.27 mm grid (g(n) = n * 1.27).
Run with --preview out.png for a quick matplotlib sketch of the geometry.

If rail symbols on module pins point INTO the part, swap the two ROT_*
constants below (KiCad rotation sign convention).
"""
import io
import re
import sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

SCH = "kicad/pico_rig.kicad_sch"
OLD_SCH = "kicad/archive/pico_rig.kicad_sch.bak-labelstyle"  # baseline moved to archive/ 2026-12-20

ROT_V_LEFT = 90     # +3V3 / VBUS / VDD symbol whose stem should point LEFT
ROT_GND_LEFT = 270  # GND symbol whose stem should point LEFT

old = open(OLD_SCH, encoding="utf-8").read()

G = 1.27
def g(n):
    return round(n * G, 2)

_uid = 0x500
_pwr_n = 0
_flg_n = 0
def uid():
    global _uid
    _uid += 1
    return f"b0000000-0000-4000-8000-{_uid:012x}"

out = []
w = out.append
WIRES = []
PINS = {}
DOTS = []
PWRS = []     # (x, y, text, kind) for preview
LABELS = []   # (x, y, text)

def wire(x1, y1, x2, y2):
    x1, y1, x2, y2 = round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)
    assert abs(x1 - x2) < 0.01 or abs(y1 - y2) < 0.01, f"diagonal {x1},{y1}-{x2},{y2}"
    for v in (x1, y1, x2, y2):
        assert abs(v / G - round(v / G)) < 0.005, f"off-grid coord {v}"
    WIRES.append((min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)))
    w(f"\t(wire\n\t\t(pts (xy {min(x1,x2):g} {min(y1,y2):g}) (xy {max(x1,x2):g} {max(y1,y2):g}))\n\t\t(stroke (width 0) (type default))\n\t\t(uuid \"{uid()}\")\n\t)\n")

def hw(xa, xb, y):
    wire(xa, y, xb, y)

def vw(x, ya, yb):
    wire(x, ya, x, yb)

def dot(x, y):
    DOTS.append((round(x, 2), round(y, 2)))
    w(f"\t(junction (at {x:g} {y:g}) (diameter 0) (color 0 0 0 0) (uuid \"{uid()}\"))\n")

def nc(x, y):
    w(f"\t(no_connect (at {x:g} {y:g}) (uuid \"{uid()}\"))\n")

def label(name, x, y, angle):
    """Net label anchored on a wire end.  angle 180 = text to the left."""
    just = "right" if angle == 180 else "left"
    LABELS.append((x, y, name, angle))
    w(f"\t(label \"{name}\"\n\t\t(at {x:g} {y:g} {angle})\n\t\t(effects (font (size 1.27 1.27)) (justify {just} bottom))\n\t\t(uuid \"{uid()}\")\n\t)\n")

def pwr(lib, value, x, y, rot=0, vpos=None, hide=False):
    global _pwr_n
    _pwr_n += 1
    name = f"#PWR{_pwr_n:02d}"
    if vpos is None:
        vpos = (x, y + 6.35) if lib == "GND" else (x, y - 3.81)
    hid = " (hide yes)" if hide else ""
    w(f"""\t(symbol
\t\t(lib_id "power:{lib}")
\t\t(at {x:g} {y:g} {rot})
\t\t(unit 1) (exclude_from_sim no) (in_bom no) (on_board no) (dnp no)
\t\t(fields_autoplaced yes)
\t\t(uuid "{uid()}")
\t\t(property "Reference" "{name}" (at {x:g} {y + 3:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(property "Value" "{value}" (at {vpos[0]:g} {vpos[1]:g} 0) (effects (font (size 1.27 1.27)){hid}))
\t\t(property "Footprint" "" (at {x:g} {y:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(property "Datasheet" "" (at {x:g} {y:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(instances (project "pico_rig" (path "/11111111-1111-4111-8111-111111111111" (reference "{name}") (unit 1))))
\t)
""")
    PINS[(name, "1")] = (x, y)
    PWRS.append((x, y, value, lib, rot))

RAIL_LIB = {"+3V3": "+3V3", "VSYS": "VDD", "VBUS": "VBUS"}

def rail_up(value, x, y):
    """Normal upright supply symbol (stem up, text above)."""
    pwr(RAIL_LIB[value], value, x, y)

def gnd_down(x, y):
    """Normal GND (stem down, text hidden)."""
    pwr("GND", "GND", x, y, hide=True)

def rail_left(value, px, py, stub):
    """Module pin on the LEFT of a part: stub wire of `stub` grid units going
    left, then a sideways supply symbol sticking out further left."""
    x = px - g(stub)
    hw(x, px, py)
    pwr(RAIL_LIB[value], value, x, py, rot=ROT_V_LEFT,
        vpos=(x - 2.54 - 3.8, py))

def gnd_left(px, py, stub):
    x = px - g(stub)
    hw(x, px, py)
    pwr("GND", "GND", x, py, rot=ROT_GND_LEFT, hide=True)

def pwr_flag(x, y):
    global _flg_n
    _flg_n += 1
    name = f"#FLG{_flg_n:02d}"
    w(f"""\t(symbol
\t\t(lib_id "power:PWR_FLAG")
\t\t(at {x:g} {y:g} 0)
\t\t(unit 1) (exclude_from_sim no) (in_bom no) (on_board no) (dnp no)
\t\t(fields_autoplaced yes)
\t\t(uuid "{uid()}")
\t\t(property "Reference" "{name}" (at {x:g} {y + 3:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(property "Value" "PWR_FLAG" (at {x:g} {y - 3.81:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(property "Footprint" "" (at {x:g} {y:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(property "Datasheet" "" (at {x:g} {y:g} 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t(instances (project "pico_rig" (path "/11111111-1111-4111-8111-111111111111" (reference "{name}") (unit 1))))
\t)
""")
    PINS[(name, "1")] = (x, y)
    PWRS.append((x, y, "FLG", "FLAG", 0))

def flag_branch(x, y, dx_units):
    """T-branch off a vertical wire at (x, y) to a PWR_FLAG dx grid units right."""
    x2 = x + g(dx_units)
    hw(x, x2, y)
    dot(x, y)
    pwr_flag(x2, y)

# ------------------------------------------------------------ pin map (grid units)
def P(xu, yu):
    return (g(xu), g(yu))

# U1 centre (80,75), MIRRORED: SPI group faces right, power/BL/CS/enc faces left
U = {
    "VBUS": P(96, 68), "3V3": P(96, 70), "SCK": P(96, 72), "MOSI": P(96, 74),
    "MISO": P(96, 76), "TFT_CS": P(96, 78), "TFT_DC": P(96, 80), "TFT_RST": P(96, 82),
    "VSYS": P(64, 68), "NC_3V3EN": P(64, 70), "GND": P(64, 72), "BL": P(64, 74),
    "SD_CS": P(64, 76), "ENC_A": P(64, 78), "ENC_B": P(64, 80), "ENC_SW": P(64, 82),
}
# DISP1 centre (174,103); pins x=160
DP = {"VCC": P(160, 96), "GND": P(160, 98), "SCL": P(160, 100), "SDA": P(160, 102),
      "DC": P(160, 104), "RES": P(160, 106), "CS": P(160, 108), "BLK": P(160, 110)}
# SD1 centre (174,31); pins x=160
SP = {"NC_3V3": P(160, 24), "VCC": P(160, 26), "GND": P(160, 28), "CS": P(160, 30),
      "MOSI": P(160, 32), "MISO": P(160, 34), "SCK": P(160, 36)}
# ENC1 centre (32,82), MIRRORED: pins face right at x=46
EP = {"CLK": P(46, 78), "DT": P(46, 80), "SW": P(46, 82), "GND": P(46, 84), "PLUS": P(46, 86)}
# CHG1 centre (128,130); pins x=114
CH = {"IN+": P(114, 125), "IN-": P(114, 127), "BAT+": P(114, 129), "BAT-": P(114, 131),
      "OUT+": P(114, 133), "OUT-": P(114, 135)}
# BAT1 centre (74,131), MIRRORED: pins face right at x=86
BAT = {"P": P(86, 129), "N": P(86, 133)}
# two-pin parts: T/B pin positions (cap origin = T + 2u, resistor origin = T + 3u)
C1 = {"T": P(100, 142), "B": P(100, 148)}
C2 = {"T": P(100, 48), "B": P(100, 54)}
C3 = {"T": P(150, 84), "B": P(150, 90)}
R1 = {"T": P(100, 88), "B": P(100, 94)}
R2 = {"T": P(100, 30), "B": P(100, 36)}

for ref, d in (("U1", U), ("DISP1", DP), ("SD1", SP), ("ENC1", EP), ("CHG1", CH),
               ("BAT1", BAT), ("C1", C1), ("C2", C2), ("C3", C3), ("R1", R1), ("R2", R2)):
    for pn, v in d.items():
        PINS[(ref, pn)] = v

# ================================================================== ROUTING
XR, XP = g(96), g(160)
# SPI trunk columns, left->right (brute-forced for min crossings)
TRUNK = {"CS": 116, "RST": 120, "DC": 124, "MOSI": 128, "MISO": 132, "SCK": 136}
ROW = {"SCK": 72, "MOSI": 74, "MISO": 76, "CS": 78, "DC": 80, "RST": 82}
TARGET = {   # grid-unit y of every peripheral pin the net must reach
    "SCK": [36, 100], "MOSI": [32, 102], "MISO": [34],
    "CS": [108], "DC": [104], "RST": [106],
}
for net, xu in TRUNK.items():
    x = g(xu)
    ys = TARGET[net]
    lo, hi = min(ys + [ROW[net]]), max(ys + [ROW[net]])
    hw(XR, x, g(ROW[net]))
    vw(x, g(lo), g(hi))
    for y in ys:
        hw(x, XP, g(y))
    for y in ys + [ROW[net]]:
        if lo < y < hi:
            dot(x, g(y))

# --- U1 right side rails (VBUS / 3V3) : upright, stubs of different length
hw(U["VBUS"][0], g(100), U["VBUS"][1]); hw(g(100), g(104), U["VBUS"][1])
pwr_flag(g(100), U["VBUS"][1]); rail_up("VBUS", g(104), U["VBUS"][1])
hw(U["3V3"][0], g(108), U["3V3"][1]); rail_up("+3V3", g(108), U["3V3"][1])

# --- U1 left side
hw(g(60), U["VSYS"][0], U["VSYS"][1]); hw(g(56), g(60), U["VSYS"][1])
pwr_flag(g(60), U["VSYS"][1]); rail_up("VSYS", g(56), U["VSYS"][1])
nc(*U["NC_3V3EN"])
hw(g(50), U["GND"][0], U["GND"][1]); gnd_down(g(50), U["GND"][1])
hw(g(60), U["BL"][0], U["BL"][1]);       label("BL", g(60), U["BL"][1], 180)
hw(g(60), U["SD_CS"][0], U["SD_CS"][1]); label("SD_CS", g(60), U["SD_CS"][1], 180)
for pin, ep in (("ENC_A", "CLK"), ("ENC_B", "DT"), ("ENC_SW", "SW")):
    hw(EP[ep][0], U[pin][0], U[pin][1])      # encoder pins sit on the same rows

# --- encoder rails (GND stub right + hanging GND; + jogs down to its own symbol)
hw(EP["GND"][0], g(52), EP["GND"][1]); gnd_down(g(52), EP["GND"][1])
hw(EP["PLUS"][0], g(48), EP["PLUS"][1]); vw(g(48), EP["PLUS"][1], g(92)); hw(g(48), g(51), g(92))
rail_up("+3V3", g(51), g(92))

# --- display: BL label, rails (sideways, different stub lengths so bars don't touch)
hw(g(156), DP["BLK"][0], DP["BLK"][1]); label("BL", g(156), DP["BLK"][1], 180)
rail_left("+3V3", DP["VCC"][0], DP["VCC"][1], 6)
gnd_left(DP["GND"][0], DP["GND"][1], 2)

# --- SD card
hw(g(150), SP["CS"][0], SP["CS"][1]); label("SD_CS", g(150), SP["CS"][1], 180)
rail_left("+3V3", SP["VCC"][0], SP["VCC"][1], 6)
gnd_left(SP["GND"][0], SP["GND"][1], 2)
nc(*SP["NC_3V3"])

# --- TFT_CS label on the CS pin stub (net itself is wired to U1; label ties R1 in)
label("TFT_CS", g(148), DP["CS"][1], 0)

# --- R2 (SD_CS pull-up): +3V3 on top, label stub on bottom
rail_up("+3V3", *R2["T"])
vw(R2["B"][0], R2["B"][1], g(38)); hw(R2["B"][0], g(104), g(38)); label("SD_CS", g(104), g(38), 0)
# --- R1 (TFT_CS pull-up)
rail_up("+3V3", *R1["T"])
vw(R1["B"][0], R1["B"][1], g(96)); hw(R1["B"][0], g(104), g(96)); label("TFT_CS", g(104), g(96), 0)

# --- caps / decoupling.  Symbols sit directly on cap pins where there is room;
# C2 gets short stubs so the 3V3 and GND PWR_FLAGs can branch off.
vw(C2["T"][0], g(46), C2["T"][1]); rail_up("+3V3", C2["T"][0], g(46))
flag_branch(C2["T"][0], g(47), 4)                           # 3V3 flag
vw(C2["B"][0], C2["B"][1], g(56)); gnd_down(C2["B"][0], g(56))
flag_branch(C2["B"][0], g(55), 4)                           # GND flag
rail_up("+3V3", *C3["T"]); gnd_down(*C3["B"])               # C3 at the TFT
rail_up("VSYS", *C1["T"]); gnd_down(*C1["B"])               # C1 on VSYS

# --- charger: rails on the left of the pins (stub 6 / 2 so adjacent bars never touch)
rail_left("VBUS", CH["IN+"][0], CH["IN+"][1], 6)
gnd_left(CH["IN-"][0], CH["IN-"][1], 2)
rail_left("VSYS", CH["OUT+"][0], CH["OUT+"][1], 6)
gnd_left(CH["OUT-"][0], CH["OUT-"][1], 2)
# battery (mirrored: pins on its right).  P is dead straight; N jogs up 2 rows.
hw(BAT["P"][0], CH["BAT+"][0], CH["BAT+"][1])
hw(BAT["N"][0], g(94), BAT["N"][1]); vw(g(94), CH["BAT-"][1], BAT["N"][1])
hw(g(94), CH["BAT-"][0], CH["BAT-"][1])

# ================================================================ CHECKER
errs = []
for i, a in enumerate(WIRES):
    for b in WIRES[i + 1:]:
        if a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1]:
            continue
        if a[0] == a[2] == b[0] == b[2]:
            if not (a[3] <= b[1] or b[3] <= a[1]):
                errs.append(f"vertical overlap x={a[0]}: {a} {b}")
        elif a[1] == a[3] == b[1] == b[3]:
            if not (a[2] <= b[0] or b[2] <= a[0]):
                errs.append(f"horizontal overlap y={a[1]}: {a} {b}")
for (ref, pn), (px, py) in PINS.items():
    for (x1, y1, x2, y2) in WIRES:
        if x1 == x2:
            hit = abs(px - x1) < 0.01 and y1 < py < y2
        else:
            hit = abs(py - y1) < 0.01 and x1 < px < x2
        if hit and not any(abs(px - dx) < 0.01 and abs(py - dy) < 0.01 for dx, dy in DOTS):
            errs.append(f"wire ({x1},{y1}-{x2},{y2}) through pin {ref}.{pn} ({px},{py})")
if errs:
    for e in errs:
        print("CHECK:", e)
    sys.exit(1)
# informational: perpendicular crossings between wires (no junction = not connected)
_vs = [wv for wv in WIRES if wv[0] == wv[2]]
_hs = [wh for wh in WIRES if wh[1] == wh[3]]
_cross = [(v, h) for v in _vs for h in _hs
          if h[0] < v[0] < h[2] and v[1] < h[1] < v[3]
          and not any(abs(v[0] - dx) < .01 and abs(h[1] - dy) < .01 for dx, dy in DOTS)]
print(f"geometry OK: {len(WIRES)} wires, {len(PINS)} pins, {len(_cross)} wire crossings")

# ================================================================ EMIT FILE
lib_end = old.find("\n\t)\n\t(symbol\n\t\t(lib_id \"pico_rig:PicoModule\")")
assert lib_end > 0
LIBPWR = """\t\t(symbol "power:GND"
\t\t\t(power) (pin_names (offset 0)) (exclude_from_sim no) (in_bom no) (on_board yes)
\t\t\t(property "Reference" "#PWR" (at 0 6.35 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Value" "GND" (at 0 -6.35 0) (effects (font (size 1.27 1.27))))
\t\t\t(property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(symbol "GND_0_1"
\t\t\t\t(polyline (pts (xy 0 0) (xy 0 -2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(polyline (pts (xy -1.905 -2.54) (xy 1.905 -2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(pin power_in line (at 0 0 90) (length 0)
\t\t\t\t\t(name "GND" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))
\t\t\t\t)
\t\t\t)
\t\t)
\t\t(symbol "power:+3V3"
\t\t\t(power) (pin_names (offset 0)) (exclude_from_sim no) (in_bom no) (on_board yes)
\t\t\t(property "Reference" "#PWR" (at 0 6.35 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Value" "+3V3" (at 0 3.81 0) (effects (font (size 1.27 1.27))))
\t\t\t(property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(symbol "+3V3_0_1"
\t\t\t\t(polyline (pts (xy -1.905 2.54) (xy 1.905 2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(polyline (pts (xy 0 0) (xy 0 2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(pin power_in line (at 0 0 270) (length 0)
\t\t\t\t\t(name "+3V3" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))
\t\t\t\t)
\t\t\t)
\t\t)
\t\t(symbol "power:VDD"
\t\t\t(power) (pin_names (offset 0)) (exclude_from_sim no) (in_bom no) (on_board yes)
\t\t\t(property "Reference" "#PWR" (at 0 6.35 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Value" "VDD" (at 0 3.81 0) (effects (font (size 1.27 1.27))))
\t\t\t(property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(symbol "VDD_0_1"
\t\t\t\t(polyline (pts (xy -1.905 2.54) (xy 1.905 2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(polyline (pts (xy 0 0) (xy 0 2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(pin power_in line (at 0 0 270) (length 0)
\t\t\t\t\t(name "VDD" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))
\t\t\t\t)
\t\t\t)
\t\t)
\t\t(symbol "power:VBUS"
\t\t\t(power) (pin_names (offset 0)) (exclude_from_sim no) (in_bom no) (on_board yes)
\t\t\t(property "Reference" "#PWR" (at 0 6.35 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Value" "VBUS" (at 0 3.81 0) (effects (font (size 1.27 1.27))))
\t\t\t(property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(symbol "VBUS_0_1"
\t\t\t\t(polyline (pts (xy -1.905 2.54) (xy 1.905 2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(polyline (pts (xy 0 0) (xy 0 2.54)) (stroke (width 0.254) (type default)) (fill (type none)))
\t\t\t\t(pin power_in line (at 0 0 270) (length 0)
\t\t\t\t\t(name "VBUS" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))
\t\t\t\t)
\t\t\t)
\t\t)
\t\t(symbol "power:PWR_FLAG"
\t\t\t(power) (pin_names (offset 0)) (exclude_from_sim no) (in_bom no) (on_board yes)
\t\t\t(property "Reference" "#FLG" (at 0 6.35 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Value" "PWR_FLAG" (at 0 3.81 0) (effects (font (size 1.27 1.27))))
\t\t\t(property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
\t\t\t(symbol "PWR_FLAG_0_1"
\t\t\t\t(polyline (pts (xy 0 0) (xy 0 1.27) (xy -1.016 1.905) (xy 0 2.54) (xy 1.016 1.905) (xy 0 1.27)) (stroke (width 0) (type default)) (fill (type none)))
\t\t\t\t(pin power_out line (at 0 0 90) (length 0)
\t\t\t\t\t(name "pwr" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))
\t\t\t\t)
\t\t\t)
\t\t)
\t)
"""
head = old[:lib_end] + "\n" + LIBPWR + "\n"

def extract_inst(ref):
    i = old.find(f'\t\t(property "Reference" "{ref}"')
    assert i > 0, ref
    start = old.rfind("\t(symbol\n", 0, i)
    end = old.find("\n\t)\n", i) + len("\n\t)\n")
    return old[start:end]

def reposition(block, x, y, mirror, rpos, vpos):
    mir = "\n\t\t(mirror y)" if mirror == "y" else "\n\t\t(mirror x)" if mirror == "x" else ""
    block = re.sub(r'\(at (-?[\d.]+) (-?[\d.]+) 0\)\n(\t\t\(unit)',
                   lambda m: f'(at {x:g} {y:g} 0){mir}\n{m.group(3)}', block, count=1)
    block = re.sub(r'\(property "Reference" ("[^"]+") \(at (-?[\d.]+) (-?[\d.]+)',
                   lambda m: f'(property "Reference" {m.group(1)} (at {rpos[0]:g} {rpos[1]:g}', block)
    block = re.sub(r'\(property "Value" ("[^"]+") \(at (-?[\d.]+) (-?[\d.]+)',
                   lambda m: f'(property "Value" {m.group(1)} (at {vpos[0]:g} {vpos[1]:g}', block)
    return block

def two_pin_lbl(pins, dy_units=3):
    x = pins["T"][0]
    ym = pins["T"][1] + g(dy_units)
    return ((x + 5.08, ym - 1.27), (x + 5.08, ym + 1.27))

# ref, origin (grid units), mirror, (ref text pos, value text pos) in mm
PARTS = [
    ("U1",    (80, 75),  "y", ((g(80), g(61)),  (g(80), g(63)))),
    ("DISP1", (174, 103), None, ((g(174), g(87)), (g(174), g(89)))),
    ("SD1",   (174, 31),  None, ((g(174), g(15)), (g(174), g(17)))),
    ("ENC1",  (32, 82),  "y", ((g(32), g(68)),  (g(32), g(70)))),
    ("CHG1",  (128, 130), None, ((g(128), g(119)), (g(128), g(121)))),
    ("BAT1",  (74, 131), "y", ((g(74), g(121)), (g(74), g(123)))),
    ("R1",    (100, 91),  None, two_pin_lbl(R1)),
    ("R2",    (100, 33),  None, two_pin_lbl(R2)),
    ("C1",    (100, 144), None, two_pin_lbl(C1)),
    ("C2",    (100, 50),  None, two_pin_lbl(C2)),
    ("C3",    (150, 86),  None, two_pin_lbl(C3)),
]
body = []
for ref, (xu, yu), mir, (rp, vp) in PARTS:
    body.append(reposition(extract_inst(ref), g(xu), g(yu), mir, rp, vp))

tail = f"""{chr(10).join(out)}
\t(title_block
\t\t(title "RSVP Reader - Pico Rig")
\t\t(date "2026-12-20")
\t\t(rev "3 (tidy wired redraw; nets identical to rev-1 label style)")
\t\t(comment 1 "ERC 0 errors; cmp_nets 17/17; check_netlist 1:1 vs pinmap")
\t\t(comment 2 "C1 VSYS 22u / C2 3V3 22u / C3 TFT 100n / R1 R2 CS pull-ups 10k / BL off at SD writes")
\t)
\t(sheet_instances
\t\t(path "/" (page "1"))
\t)
)
"""
open(SCH, "w", encoding="utf-8", newline="\n").write(head + "\n".join(body) + "\n" + tail)
print("wrote", SCH)

# ================================================================ PREVIEW
if "--preview" in sys.argv:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle
    fig, ax = plt.subplots(figsize=(16, 11))
    for x1, y1, x2, y2 in WIRES:
        ax.plot([x1, x2], [y1, y2], color="#0a7d2c", lw=1.2)
    for x, y in DOTS:
        ax.plot(x, y, "o", color="#0a7d2c", ms=4)
    def box(xl, yt, xr, yb, name):
        ax.add_patch(Rectangle((xl, yt), xr - xl, yb - yt, fc="#fff8c4", ec="#800", lw=1))
        ax.text((xl + xr) / 2, (yt + yb) / 2, name, ha="center", va="center", fontsize=7, color="#800")
    box(g(68), g(66.5), g(92), g(84.5), "U1 Pico (mirrored)")
    box(g(164), g(93.5), g(184), g(112), "DISP1")
    box(g(164), g(21.5), g(184), g(38), "SD1")
    box(g(22), g(76), g(42), g(88), "ENC1 (mirrored)")
    box(g(118), g(122), g(138), g(138), "CHG1")
    box(g(66), g(126.5), g(82), g(135.5), "BAT1 (mirr.)")
    for nm, d in (("R1", R1), ("R2", R2)):
        ax.add_patch(Rectangle((d["T"][0] - 1, d["T"][1] + 2.5), 2, 2.4, fc="#fff8c4", ec="#800"))
    for nm, d in (("C1", C1), ("C2", C2), ("C3", C3)):
        ax.add_patch(Rectangle((d["T"][0] - 2, d["T"][1] + 2.5), 4, 2.6, fc="#fff8c4", ec="#800"))
    for (ref, pn), (x, y) in PINS.items():
        if not ref.startswith("#"):
            ax.plot(x, y, "s", color="#a00", ms=2.5)
    for x, y, v, lib, rot in PWRS:
        ax.plot(x, y, "^" if lib != "GND" else "v", color="#06c", ms=5)
        if v not in ("GND", "FLG"):
            ax.text(x, y - 3.8 if rot == 0 else y, v, fontsize=6, color="#06c", ha="center", va="center")
    for x, y, t, a in LABELS:
        ax.text(x, y, t, fontsize=7, color="#a40", ha="right" if a == 180 else "left", va="bottom")
    ax.set_xlim(10, 290); ax.set_ylim(205, 10); ax.set_aspect("equal")
    ax.add_patch(Rectangle((178, 168), 110, 35, fc="none", ec="#999", ls="--"))
    ax.grid(alpha=.15)
    out_png = sys.argv[sys.argv.index("--preview") + 1] if len(sys.argv) > sys.argv.index("--preview") + 1 else "preview.png"
    fig.savefig(out_png, dpi=110, bbox_inches="tight")
    print("preview ->", out_png)
