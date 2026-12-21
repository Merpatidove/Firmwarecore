#!/usr/bin/env python3
"""bom_view.py - readable view of rig.bom.tsv (the purchasing truth file).

TSV is for machines; this is for humans. Never edit output - edit the TSV.
  python tools/bom_view.py           neat console table
  python tools/bom_view.py --html    clickable HTML page (opens in browser)
"""
import csv, html, os, re, sys, tempfile, webbrowser

TSV = os.path.join(os.path.dirname(__file__), "..", "rig.bom.tsv")

rows = list(csv.reader(open(TSV, encoding="utf-8"), delimiter="\t"))[1:]
priced = [r for r in rows if r[5].isdigit()]
total = sum(int(r[5]) for r in priced)

WARN = ("VERIFY", "DO NOT", "CAUTION", "HABIS", "bench")

def shop_url(r):
    u = r[8]
    if not u.startswith("http"):
        return "", (u or "")
    parts = u.split("/")
    shop = parts[3] if len(parts) > 3 else u
    return u, shop

def linkify(note):
    """Make bare URLs in notes clickable."""
    return re.sub(r"(https?://[^\s]+)", lambda m: f'<a href="{m.group(1)}">[alt link]</a>', note)

if "--html" in sys.argv:
    trs = []
    for r in rows:
        u, shop = shop_url(r)
        price = f"{int(r[5]):,}".replace(",", ".") if r[5].isdigit() else "—"
        link = f'<a href="{html.escape(u)}">{html.escape(shop)}</a>' if u else ""
        note = linkify(html.escape(r[10]))
        if any(w in r[10] for w in WARN):
            note = f'<span style="color:#b00;font-weight:600">{note}</span>'
        trs.append(
            f"<tr><td>{r[0]}</td><td><b>{html.escape(r[4] or '—')}</b></td>"
            f"<td>{html.escape(r[1])}</td><td>{r[2]}</td>"
            f'<td style="text-align:right">{price}</td><td>{link}</td>'
            f"<td>{html.escape(r[9])}</td><td style='font-size:12px'>{note}</td></tr>"
        )
    doc = f"""<!doctype html><meta charset="utf-8">
<title>rig.bom.tsv — readable view (generated, do not edit)</title>
<style>
body{{font:14px/1.45 system-ui;margin:24px;max-width:1400px}}
table{{border-collapse:collapse;width:100%}}
td,th{{border:1px solid #ccc;padding:6px 9px;vertical-align:top;text-align:left}}
th{{background:#f2f2f2;position:sticky;top:0}}
tr:nth-child(even){{background:#fafafa}}
.total{{font-size:16px;margin-top:14px}}
</style><h2>Bacakilat cart <small style="font-weight:400">(generated from rig.bom.tsv — edit the TSV, not this)</small></h2>
<table><tr><th>#</th><th>Ref</th><th>Part</th><th>Qty</th><th>Rp</th><th>Shop (click)</th><th>As of</th><th>Notes</th></tr>
{''.join(trs)}</table>
<p class="total"><b>Total: Rp {total:,}</b> &nbsp;({len(priced)} priced rows) &nbsp;·&nbsp; breadboard NOT purchased (user call) &nbsp;·&nbsp; prices drift daily — re-check logged-in at click time</p>"""
    p = os.path.join(os.path.dirname(__file__), "..", "rig.bom.html")
    open(p, "w", encoding="utf-8").write(doc)
    print("wrote", os.path.abspath(p))
    if "--open" in sys.argv:
        webbrowser.open("file://" + p.replace("\\", "/"))
    sys.exit(0)

# ---- console view
W = (3, 8, 46, 4, 8, 14)
print(f"{'#':>{W[0]}} {'REF':<{W[1]}} {'PART':<{W[2]}} {'QTY':>{W[3]}} {'Rp':>{W[4]}} {'SHOP':<{W[5]}} NOTES")
print("-" * (sum(W) + 8 + 60))
for r in rows:
    u, shop = shop_url(r)
    price = f"{int(r[5]):,}".replace(",", ".") if r[5].isdigit() else "-"
    part = r[1] if len(r[1]) <= W[2] else r[1][: W[2] - 3] + "..."
    note = r[10] if len(r[10]) <= 60 else r[10][:57] + "..."
    print(f"{r[0]:>{W[0]}} {r[4]:<{W[1]}} {part:<{W[2]}} {r[2]:>{W[3]}} {price:>{W[4]}} {shop:<{W[5]}} {note}")
print("-" * (sum(W) + 8 + 60))
print(f"TOTAL (priced): Rp {total:,}   |   breadboard excluded (user call)   |   re-check prices logged-in at click time")
