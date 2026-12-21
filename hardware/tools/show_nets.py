#!/usr/bin/env python3
"""show_nets.py - print multi-node nets of the CURRENT netlist."""
import re
import sys

import io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

txt = open(sys.argv[1] if len(sys.argv) > 1 else "kicad/pico_rig.net", encoding="utf-8").read()
for m in re.finditer(r'\(net\s*\(code "[^"]+"\)\s*\(name "([^"]+)"\)(.*?)(?=\(net\s*\(code|\(nets?_class|\Z)', txt, re.S):
    nodes = sorted(re.findall(r'\(ref "([^"]+)"\)\s*\(pin "([^"]+)"\)', m.group(2)))
    if nodes:
        print(f"{m.group(1)}: {nodes}")
