#!/usr/bin/env python3
"""Build the standalone offline application.

    python3 build.py               # rebuild data from Data/*.xlsx, then bundle
    python3 build.py --skip-data   # bundle using the existing generated/fehb-<year>.json

Output: dist/fehb-<year>-cost-comparator.html (one file, no external resources).
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SIZE_BUDGET_BYTES = 3 * 1024 * 1024  # uncompressed single-file budget
SCRIPTS = ["src/assumptions.js", "src/engine.js", "src/app.js"]


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def csp_hash(text: str) -> str:
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode() + "'"


def bundle(year: int) -> str:
    data_path = os.path.join(ROOT, "generated", f"fehb-{year}.json")
    with open(data_path, encoding="utf-8") as f:
        data = json.load(f)
    if data["meta"]["validation"]["status"] != "pass":
        sys.exit("Refusing to bundle: data validation failed. See reports/data-validation-report.json")
    # Escape '<' so source text can never close the data block.
    data_text = json.dumps(data, separators=(",", ":"), ensure_ascii=False).replace("<", "\\u003c")
    script = "\n".join(read(p) for p in SCRIPTS)
    if "</script" in script.lower():
        sys.exit("Script contains '</script'; refusing to inline")
    style = read("src/styles.css")
    csp = "; ".join([
        "default-src 'none'",
        f"script-src {csp_hash(script)}",
        f"style-src {csp_hash(style)}",
        "img-src data:",
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
    ])
    html = read("src/template.html")
    for key, val in (("{{CSP}}", csp), ("{{YEAR}}", str(year)), ("{{STYLE}}", style), ("{{SCRIPT}}", script)):
        html = html.replace(key, val)
    html = html.replace("{{DATA}}", data_text)  # last, so data cannot contain a placeholder that gets replaced
    os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
    out = os.path.join(ROOT, "dist", f"fehb-{year}-cost-comparator.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write(html)
    size = len(html.encode("utf-8"))
    print(f"Wrote {os.path.relpath(out, ROOT)} ({size / 1024:.0f} KB)")
    if size > SIZE_BUDGET_BYTES:
        sys.exit(f"Bundle exceeds size budget of {SIZE_BUDGET_BYTES} bytes")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", type=int, default=2027)
    ap.add_argument("--skip-data", action="store_true", help="reuse generated/fehb-<year>.json")
    a = ap.parse_args()
    if not a.skip_data:
        rc = subprocess.call([sys.executable, os.path.join(ROOT, "pipeline", "build_data.py"), "--year", str(a.year)])
        if rc != 0:
            sys.exit("Data build failed")
    bundle(a.year)


if __name__ == "__main__":
    main()
