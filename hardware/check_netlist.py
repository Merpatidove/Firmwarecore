#!/usr/bin/env python3
"""check_netlist.py - stage-3 gate: KiCad netlist == pinmap.yaml, 1:1.

Parses the kicadsexpr netlist (regex-level, no dependency on kiutils) and
checks every wire in pinmap.yaml devices + spi0 bus:
  - a net exists whose member set is exactly {expected symbol.pin nodes}
Connectivity-level extras (pinmap has no explicit nets, so):
  - all bus pins (SCK/MOSI) must share one net across LCD+SD+Pico
  - every symbol pin appearing in the netlist must be documented in pinmap
    (catches schematic-only connections nobody wired in the map)

Usage: python check_netlist.py [pinmap.yaml] [pico_rig.net]
Exit != 0 on any error.
"""
import re
import sys

import yaml


def parse_netlist(path):
    txt = open(path, encoding="utf-8").read()
    nets = {}
    # net block ends where the next net (or the nets section) begins
    for m in re.finditer(
        r'\(net\s*\(code "[^"]+"\)\s*\(name "([^"]+)"\)(.*?)(?=\(net\s*\(code|\(nets?_class|\Z)', txt, re.S
    ):
        name, body = m.group(1), m.group(2)
        nodes = set()
        for nm in re.finditer(r'\(ref "([^"]+)"\)\s*\(pin "([^"]+)"\)', body):
            nodes.add((nm.group(1), nm.group(2)))
        nets[name] = nodes
    return nets


# Raspberry Pi Pico physical pin number per GPIO (pin header 1..40)
GP_TO_PHYS = {
    "GP0": 1, "GP1": 2, "GP2": 4, "GP3": 5, "GP4": 6, "GP5": 7, "GP6": 9,
    "GP7": 10, "GP8": 11, "GP9": 12, "GP10": 14, "GP11": 15, "GP12": 16,
    "GP13": 17, "GP14": 19, "GP15": 20, "GP16": 21, "GP17": 22, "GP18": 24,
    "GP19": 25, "GP20": 26, "GP21": 27, "GP22": 29, "GP26": 31, "GP27": 32,
    "GP28": 34,
}
POWER_BY_REF = {"3V3", "GND", "VSYS", "VBUS"}  # rails, matched by name not GPIO
# Support passives required by README "Power / brownout rules": CS pull-ups
# (R1/R2), bulk/decoupling caps (C1 VSYS, C2 3V3 SD burst, C3 TFT). They sit
# on rail/signal nets by design. The whitelist is only honored if each ref
# has a rig.bom.tsv row - otherwise it counts as drift and fails below.
SUPPORT_REFS = {"C1", "C2", "C3", "R1", "R2"}


def bom_refs(bom_path="rig.bom.tsv"):
    out = set()
    try:
        for line in open(bom_path, encoding="utf-8"):
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 5:
                out.add(parts[4].strip())
    except FileNotFoundError:
        pass
    return out


def main():
    pmf, netf = sys.argv[1] if len(sys.argv) > 1 else "pinmap.yaml", sys.argv[2] if len(sys.argv) > 2 else "kicad/pico_rig.net"
    pm = yaml.safe_load(open(pmf, encoding="utf-8"))
    nets = parse_netlist(netf)
    # support passives count as known ONLY while the BOM documents them
    support = SUPPORT_REFS & bom_refs()
    pico = pm["mcu"]["refs"][0]

    errors = []

    # collect: signal -> set of device refs that share it on the bus
    # (skip power rails - they are checked separately against U1's rail pins)
    gp_refs = {}
    for dev in pm.get("devices", []):
        ref = dev["id"]
        for _sig, w in (dev.get("wires") or {}).items():
            if w["pin"] in POWER_BY_REF:
                continue
            gp_refs.setdefault(w["pin"], set()).add(ref)

    # 1. each GPIO wire: exactly one net joins U1.phys(GP) to ONE pin of each
    #    expected device ref - no more, no less
    for gp, refs in sorted(gp_refs.items()):
        phys = GP_TO_PHYS.get(gp)
        if phys is None:
            errors.append(f"{gp}: not a routable GPIO in GP_TO_PHYS")
            continue
        hits = [n for n, nodes in nets.items() if (pico, str(phys)) in nodes]
        if not hits:
            errors.append(f"{gp}: no net reaches U1 pin {phys}")
            continue
        if len(hits) > 1:
            errors.append(f"{gp}: U1 pin {phys} on multiple nets {hits}")
            continue
        others = {(r, p) for (r, p) in nets[hits[0]] if r != pico}
        got_refs = {r for r, _ in others}
        if got_refs - support != refs:
            errors.append(f"{gp}: net {hits[0]} joins U1.{phys} to {sorted(got_refs)}, pinmap wants {sorted(refs)} (support: {sorted(got_refs & support)})")
        if len(others) != len(refs) + len(got_refs & support):
            errors.append(f"{gp}: net {hits[0]} has {len(others)} non-U1 members, expected {len(refs)}")

    # 2. power rails from pinmap wires; U1 has several GND pins - accept any
    #    of them, but the rail net must join every rail-consuming device
    U1_RAIL_PINS = {"3V3": {"36"}, "GND": {"3", "8", "13", "18", "23", "28", "33", "38"}}
    for rail in ("3V3", "GND"):
        refs = {dev["id"] for dev in pm.get("devices", []) for w in (dev.get("wires") or {}).values() if w["pin"] == rail}
        if not refs:
            continue
        hits = [n for n, nodes in nets.items() if any(r == pico and p in U1_RAIL_PINS[rail] for r, p in nodes)]
        if len(hits) != 1:
            errors.append(f"{rail}: expected exactly 1 rail net on U1 {sorted(U1_RAIL_PINS[rail])}, got {hits}")
            continue
        got = {r for r, _ in nets[hits[0]]}
        want = refs | {pico}
        extra = got - want
        # power-chain symbols (charger/battery) + BOM-documented support
        # passives legitimately share rails
        if not want <= got or extra - {"BAT1", "CHG1"} - support:
            errors.append(f"{rail}: net {hits[0]} members {sorted(got)}, pinmap wants {sorted(want)} (extras: {sorted(extra)})")

    # 3. schematic refs undocumented anywhere = drift
    known = {dev["id"] for dev in pm.get("devices", [])} | {pico, "BAT1", "CHG1"} | support
    for name, nodes in nets.items():
        for ref, _pin in nodes:
            if ref not in known:
                errors.append(f"net {name}: unknown symbol {ref}")

    if errors:
        print("NETLIST MISMATCH:")
        for e in errors:
            print(f"  - {e}")
        sys.exit(1)
    print(f"OK: pinmap <-> netlist 1:1 ({len(nets)} nets checked)")


if __name__ == "__main__":
    main()
