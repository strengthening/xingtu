#!/usr/bin/env python3
"""Download every raw data set xingtu needs into data/raw/.

Nothing here is required to *run* the app if data/raw/ and public/sky/ already
exist; it exists so the pipeline is reproducible from scratch.

    python3 scripts/fetch.py              # catalogs, names, sky cultures, EOP
    python3 scripts/fetch.py --hips 4     # additionally mirror HiPS orders 0..4

Files are skipped when already present, so re-running is cheap.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
HIPS = os.path.join(ROOT, "public", "hips")

UA = {"User-Agent": "xingtu-fetch/1.0 (+https://example.invalid)"}

# name -> ordered list of mirrors
FILES: dict[str, list[str]] = {
    # Tycho-2: 2 539 913 stars, complete to V~11.5. NASA HEASARC mirror of CDS I/259.
    "heasarc_tycho2.tdat.gz": [
        "https://heasarc.gsfc.nasa.gov/FTP/heasarc/dbase/tdat_files/heasarc_tycho2.tdat.gz",
    ],
    # Hipparcos: 118 218 stars with parallaxes and Johnson photometry. CDS I/239.
    "heasarc_hipparcos.tdat.gz": [
        "https://heasarc.gsfc.nasa.gov/FTP/heasarc/dbase/tdat_files/heasarc_hipparcos.tdat.gz",
    ],
    # IAU Catalog of Star Names (proper names + Bayer letters + HIP).
    "IAU-CSN.txt": [
        "https://www.pas.rochester.edu/~emamajek/WGSN/IAU-CSN.txt",
    ],
    # Yale Bright Star Catalogue 5th ed. (Bayer / Flamsteed designations).
    "bsc5-short.json": [
        "https://raw.githubusercontent.com/brettonw/YaleBrightStarCatalog/master/bsc5-short.json",
    ],
    # IERS Earth orientation: UT1-UTC and polar motion.
    "finals2000A.all": [
        "https://datacenter.iers.org/data/9/finals2000A.all",
        "https://maia.usno.navy.mil/ser7/finals2000A.all",
    ],
    # Stellarium sky cultures (constellation / asterism line figures).
    "skyculture_western.json": [
        "https://raw.githubusercontent.com/Stellarium/stellarium-skycultures/master/western/index.json",
    ],
    "skyculture_chinese.json": [
        "https://raw.githubusercontent.com/Stellarium/stellarium-skycultures/master/chinese/index.json",
    ],
    "skycultures_LICENSE-AGPL-3.0.txt": [
        "https://raw.githubusercontent.com/Stellarium/stellarium-skycultures/master/LICENSE-AGPL-3.0.txt",
    ],
    # HiPS metadata for the Milky Way background.
    "hips_properties.txt": [
        "https://alasky.cds.unistra.fr/DSS/DSSColor/properties",
    ],
    # ERFA source for scripts/gen_nutation.py (IAU 1980 nutation series).
    "erfa/nut80.c": [
        "https://raw.githubusercontent.com/liberfa/erfa/master/src/nut80.c",
    ],
    "erfa/LICENSE": [
        "https://raw.githubusercontent.com/liberfa/erfa/master/LICENSE",
    ],
}

HIPS_BASE = "https://alasky.cds.unistra.fr/DSS/DSSColor"


def download(url: str, dest: str, tries: int = 4) -> int:
    last: Exception | None = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
            tmp = dest + ".part"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, dest)
            return len(data)
        except Exception as exc:  # noqa: BLE001 - report and retry
            last = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"failed {url}: {last}")


def fetch_file(name: str, urls: list[str]) -> None:
    dest = os.path.join(RAW, name)
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print(f"  skip  {name} ({os.path.getsize(dest) / 1e6:.1f} MB present)")
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for url in urls:
        try:
            n = download(url, dest)
            print(f"  ok    {name} ({n / 1e6:.1f} MB) <- {url}")
            return
        except Exception as exc:  # noqa: BLE001
            print(f"  warn  {name}: {exc}")
    raise SystemExit(f"could not download {name}")


def hips_tile(order: int, pix: int) -> tuple[int, bool]:
    d = pix // 10000
    dest = os.path.join(HIPS, str(order), f"{pix}.jpg")
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return pix, True
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    url = f"{HIPS_BASE}/Norder{order}/Dir{d}/Npix{pix}.jpg"
    try:
        download(url, dest, tries=3)
        return pix, True
    except Exception:  # noqa: BLE001
        return pix, False


def fetch_hips(max_order: int, workers: int) -> None:
    print(f"mirroring HiPS orders 0..{max_order} into {HIPS}")
    total = failed = 0
    for order in range(max_order + 1):
        npix = 12 * 4**order
        with cf.ThreadPoolExecutor(max_workers=workers) as pool:
            for _, ok in pool.map(lambda p: hips_tile(order, p), range(npix)):
                total += 1
                failed += 0 if ok else 1
        print(f"  order {order}: {npix} tiles ({failed} failures so far)")
    size = sum(
        os.path.getsize(os.path.join(dp, f))
        for dp, _, fs in os.walk(HIPS)
        for f in fs
    )
    print(f"  {total} tiles, {size / 1e6:.1f} MB, {failed} failures")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--hips", type=int, default=-1, help="mirror HiPS orders 0..N (default: skip)")
    ap.add_argument("--workers", type=int, default=12)
    args = ap.parse_args()

    os.makedirs(RAW, exist_ok=True)
    print(f"downloading raw data into {RAW}")
    for name, urls in FILES.items():
        fetch_file(name, urls)

    if args.hips >= 0:
        fetch_hips(args.hips, args.workers)
    print("done")


if __name__ == "__main__":
    sys.exit(main())
