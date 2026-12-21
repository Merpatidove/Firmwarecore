#!/usr/bin/env python3
"""cmp_nets.py - compare node-set connectivity between two kicadsexpr netlists.
Names may differ (label style -> power symbols); only node SETS must match."""
import re
import sys


def parse(path):
    txt = open(path, encoding="utf-8").read()
    nets = []
    for m in re.finditer(
        r'\(net\s*\(code "[^"]+"\)\s*\(name "([^"]+)"\)(.*?)(?=\(net\s*\(code|\(nets?_class|\Z)',
        txt,
        re.S,
    ):
        nodes = set()
        for nm in re.finditer(r'\(ref "([^"]+)"\)\s*\(pin "([^"]+)"\)', m.group(2)):
            nodes.add((nm.group(1), nm.group(2)))
        # ignore pure no_connect / unconnected nets
        if len(nodes) > 1:
            nets.append(nodes)
    return nets


a = parse(sys.argv[1])
b = parse(sys.argv[2])
sa = {frozenset(n) for n in a}
sb = {frozenset(n) for n in b}
only_a = sa - sb
only_b = sb - sa
ok = True
for n in sorted(only_a, key=sorted):
    print("missing in new:", sorted(n))
    ok = False
for n in sorted(only_b, key=sorted):
    print("extra in new:  ", sorted(n))
    ok = False
print("OLD nets:", len(sa), " NEW nets:", len(sb), " ->", "IDENTICAL" if ok else "DIFFER")
sys.exit(0 if ok else 1)
