#!/usr/bin/env python3
"""Offline preprocessing for the xingtu sky.

Reads the raw catalogues in ``data/raw/`` and writes the tile set the web client
loads on demand into ``public/sky/``. Nothing here runs in the browser.

    python3 scripts/prepare.py                 # everything
    python3 scripts/prepare.py --only stars    # one stage

Stages
    stars        Hipparcos + Tycho-2 -> magnitude tiers of HEALPix tiles
    geometry     HEALPix tile centres and radii for the orders the tiers use
    names        IAU-CSN + Yale BSC5 -> the label set
    skycultures  Stellarium sky cultures -> line vertices in ICRS
    eop          IERS finals2000A -> a compact Earth orientation table
    hips         HiPS tile corners for the mirrored survey orders

Output layout (all little-endian):

    public/sky/manifest.json
    public/sky/geometry/{order}.bin      float32 x4 per tile: centre xyz, radius
    public/sky/stars/{tier}/{ipix}.bin   float32 x11 per star, see STAR_FIELDS
    public/sky/names.json
    public/sky/skycultures.json
    public/sky/eop.bin                   float64 MJD[N] then float32 [ut1,xp,yp][N]
    public/sky/hips_geometry.bin         float32 x15 per tile: centre, 4 corners
    public/sky/hips_geometry.json
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import re
import sys
import time
from datetime import datetime, timezone

import numpy as np
from astropy import units as u
from astropy_healpix import HEALPix

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "public", "sky")
HIPS_DIR = os.path.join(ROOT, "public", "hips")

DEG = math.pi / 180.0
MAS_TO_RAD = DEG / 3600.0 / 1000.0

# Magnitude tiers. A star lands in the first tier whose limit it is below, and
# each tier uses a coarser or finer HEALPix order so the tile size stays roughly
# constant in bytes.
TIERS = [
    {"max_mag": 6.5, "order": 0},
    {"max_mag": 9.0, "order": 2},
    {"max_mag": 11.0, "order": 3},
    {"max_mag": 99.0, "order": 4},
]

STAR_FIELDS = [
    "ox",
    "oy",
    "oz",
    "pmRa",
    "pmDec",
    "vmag",
    "bv",
    "parallax",
    "hip",
    "tycZone",
    "tycRun",
]
STAR_FLOATS = len(STAR_FIELDS)

# Tycho-2 running numbers are packed as run*8 + component.
TYC_COMP_SCALE = 8


def human_bytes(n: int) -> str:
    for unit in ("B", "KiB", "MiB", "GiB"):
        if n < 1024 or unit == "GiB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{n} B"
        n /= 1024.0
    return f"{n} B"


def log(msg: str) -> None:
    print(msg, flush=True)


# --------------------------------------------------------------------------- #
# raw parsing
# --------------------------------------------------------------------------- #


def tdat_rows(path: str):
    """Yield the pipe-delimited data rows of a HEASARC .tdat file."""
    with gzip.open(path, "rt", encoding="utf-8", errors="replace") as f:
        started = False
        for line in f:
            if not started:
                if line.startswith("<DATA>"):
                    started = True
                continue
            if line.startswith("<END>"):
                break
            line = line.rstrip("\n")
            if line:
                yield line.split("|")


def to_float(s: str):
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def to_int(s: str):
    try:
        return int(s)
    except (TypeError, ValueError):
        return None


def unit_vectors(ra_deg: np.ndarray, dec_deg: np.ndarray) -> np.ndarray:
    ra = ra_deg * DEG
    dec = dec_deg * DEG
    cd = np.cos(dec)
    return np.stack([cd * np.cos(ra), cd * np.sin(ra), np.sin(dec)], axis=-1)


# Hipparcos column indices in the HEASARC tdat file, in file order.
H_RA, H_DEC, H_HIP, H_VMAG, H_PLX, H_PMRA, H_PMDEC = 1, 2, 5, 7, 13, 14, 15
H_BT, H_VT, H_BV, H_HD, H_SPECT = 33, 35, 38, 72, 77

# Tycho-2 column indices.
T_NAME, T_RA, T_DEC, T_PMRA, T_PMDEC = 0, 2, 3, 4, 5
T_BT, T_VT, T_HIP = 17, 19, 23


def load_hipparcos():
    """Hipparcos rows propagated from the catalogue epoch J1991.25 to J2000."""
    ra, dec, pmra, pmdec, plx, vmag, bv, hip, hd, spect = ([] for _ in range(10))
    rejected = {"no_position": 0, "no_photometry": 0, "bad_motion": 0}
    for r in tdat_rows(os.path.join(RAW, "heasarc_hipparcos.tdat.gz")):
        if len(r) <= H_SPECT:
            continue
        ra_i, dec_i = to_float(r[H_RA]), to_float(r[H_DEC])
        if ra_i is None or dec_i is None:
            rejected["no_position"] += 1
            continue
        v = to_float(r[H_VMAG])
        bt, vt = to_float(r[H_BT]), to_float(r[H_VT])
        colour = to_float(r[H_BV])
        if v is None and bt is not None and vt is not None:
            v = vt - 0.090 * (bt - vt)
        if v is None:
            rejected["no_photometry"] += 1
            continue
        if colour is None and bt is not None and vt is not None:
            colour = 0.850 * (bt - vt)
        if colour is None:
            colour = 0.65
        pra, pdec = to_float(r[H_PMRA]) or 0.0, to_float(r[H_PMDEC]) or 0.0
        if abs(pra) > 1.0e5 or abs(pdec) > 1.0e5:
            rejected["bad_motion"] += 1
            continue
        ra.append(ra_i)
        dec.append(dec_i)
        pmra.append(pra)
        pmdec.append(pdec)
        plx.append(to_float(r[H_PLX]) or 0.0)
        vmag.append(v)
        bv.append(colour)
        hip.append(to_int(r[H_HIP]) or -1)
        hd.append(to_int(r[H_HD]) or -1)
        spect.append(r[H_SPECT].strip())

    ra = np.asarray(ra)
    dec = np.asarray(dec)
    pmra = np.asarray(pmra)
    pmdec = np.asarray(pmdec)
    # Rigorous space-motion propagation over the 8.75 years to J2000.
    dt = 8.75
    u0 = unit_vectors(ra, dec)
    rar, decr = ra * DEG, dec * DEG
    sa, ca = np.sin(rar), np.cos(rar)
    sd, cd = np.sin(decr), np.cos(decr)
    p = np.stack([-sa, ca, np.zeros_like(sa)], axis=-1)
    q = np.stack([-sd * ca, -sd * sa, cd], axis=-1)
    w = u0 + (pmra * MAS_TO_RAD * dt)[:, None] * p + (pmdec * MAS_TO_RAD * dt)[:, None] * q
    w /= np.linalg.norm(w, axis=-1, keepdims=True)
    ra2000 = np.degrees(np.arctan2(w[:, 1], w[:, 0])) % 360.0
    dec2000 = np.degrees(np.arcsin(np.clip(w[:, 2], -1.0, 1.0)))

    log(
        f"  hipparcos: {len(ra2000):,} kept, rejected {rejected}"
    )
    return {
        "ra": ra2000,
        "dec": dec2000,
        "pmra": pmra,
        "pmdec": pmdec,
        "plx": np.asarray(plx),
        "vmag": np.asarray(vmag),
        "bv": np.asarray(bv),
        "hip": np.asarray(hip, dtype=np.int64),
        "hd": np.asarray(hd, dtype=np.int64),
        "spect": spect,
    }


def load_tycho2(skip_hip: set):
    ra, dec, pmra, pmdec, vmag, bv, zone, run = ([] for _ in range(8))
    rejected = {"no_mean_position": 0, "no_photometry": 0, "duplicate_hip": 0, "malformed": 0}
    for r in tdat_rows(os.path.join(RAW, "heasarc_tycho2.tdat.gz")):
        if len(r) <= T_HIP:
            rejected["malformed"] += 1
            continue
        ra_i, dec_i = to_float(r[T_RA]), to_float(r[T_DEC])
        if ra_i is None or dec_i is None:
            # position_flag "X": the entry has no mean J2000 position and no
            # proper motion, so it cannot be placed reliably.
            rejected["no_mean_position"] += 1
            continue
        bt, vt = to_float(r[T_BT]), to_float(r[T_VT])
        if bt is None or vt is None:
            rejected["no_photometry"] += 1
            continue
        hip = to_int(r[T_HIP])
        if hip is not None and hip in skip_hip:
            rejected["duplicate_hip"] += 1
            continue
        m = re.match(r"TYC\s+(\d+)-(\d+)-(\d+)", r[T_NAME])
        if not m:
            rejected["malformed"] += 1
            continue
        ra.append(ra_i)
        dec.append(dec_i)
        pmra.append(to_float(r[T_PMRA]) or 0.0)
        pmdec.append(to_float(r[T_PMDEC]) or 0.0)
        # ESA 1997, vol. 1, section 1.3: Tycho photometry to Johnson V and B-V.
        vmag.append(vt - 0.090 * (bt - vt))
        bv.append(0.850 * (bt - vt))
        zone.append(int(m.group(1)))
        run.append(int(m.group(2)) * TYC_COMP_SCALE + int(m.group(3)))

    log(f"  tycho2: {len(ra):,} kept, rejected {rejected}")
    return {
        "ra": np.asarray(ra),
        "dec": np.asarray(dec),
        "pmra": np.asarray(pmra),
        "pmdec": np.asarray(pmdec),
        "vmag": np.asarray(vmag),
        "bv": np.asarray(bv),
        "zone": np.asarray(zone, dtype=np.int64),
        "run": np.asarray(run, dtype=np.int64),
    }


# --------------------------------------------------------------------------- #
# geometry
# --------------------------------------------------------------------------- #


def healpix_of(order: int) -> HEALPix:
    return HEALPix(nside=1 << order, order="nested")


def radec_of(quantity_lon, quantity_lat):
    lon = u.Quantity(quantity_lon).to_value(u.rad)
    lat = u.Quantity(quantity_lat).to_value(u.rad)
    return np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64)


def tile_centres_and_radii(order: int):
    """Centre direction and circumradius of every nested pixel at `order`."""
    hp = healpix_of(order)
    ipix = np.arange(hp.npix)
    lon, lat = radec_of(*hp.healpix_to_lonlat(ipix))
    centre = unit_vectors(np.degrees(lon), np.degrees(lat))
    blon, blat = radec_of(*hp.boundaries_lonlat(ipix, step=1))
    corners = unit_vectors(np.degrees(blon), np.degrees(blat))
    dots = np.clip(np.einsum("ij,ikj->ik", centre, corners), -1.0, 1.0)
    radius = np.arccos(dots.min(axis=1))
    return centre, radius


def tile_corners_xy(order: int):
    """Corner directions of every nested pixel, in image order.

    The returned corners are ordered as the tile image reads: 0 = top left,
    1 = top right, 2 = bottom left, 3 = bottom right.

    ``boundaries_lonlat`` does not document its corner order, so the corners are
    recovered from the children instead: each of the four children owns exactly
    one of the parent's corners, and that corner is found by matching the
    child's boundary points against the parent's four corners. Taking the
    child's point farthest from the parent's centre looks equivalent but is not:
    in the distorted cells near the poles two boundary points are almost
    equally far away, the wrong one wins, and those tiles tear.

    The child index within a cell is y-major (0=(0,0) 1=(0,1) 2=(1,0) 3=(1,1)),
    which is the transpose of the image layout, hence the swap of children 1
    and 2. This was confirmed empirically: only this ordering makes the pixels
    along shared edges of neighbouring tiles agree (r = 0.89 at order 2, 0.78
    at order 3, versus at most 0.53 for any of the other seven dihedral
    orientations). Getting it wrong rotates every tile and tears the survey.
    """
    hp = healpix_of(order)
    fine = healpix_of(order + 1)
    npix = hp.npix
    ipix = np.arange(npix)
    clon, clat = radec_of(*hp.healpix_to_lonlat(ipix))
    centre = unit_vectors(np.degrees(clon), np.degrees(clat))

    plon, plat = radec_of(*hp.boundaries_lonlat(ipix, step=1))
    pcorners = unit_vectors(np.degrees(plon), np.degrees(plat)).reshape(npix, 4, 3)
    children = (ipix[:, None] * 4 + np.arange(4)[None, :]).reshape(-1)
    blon, blat = radec_of(*fine.boundaries_lonlat(children, step=1))
    bcorners = unit_vectors(np.degrees(blon), np.degrees(blat)).reshape(npix, 4, 4, 3)

    # (pixel, child, parent corner, child boundary point)
    near = np.einsum("ipk,iclk->icpl", pcorners, bcorners)
    owned = np.argmax(near.max(axis=3), axis=2)  # (pixel, child)
    point = np.argmax(
        np.take_along_axis(near, owned[:, :, None, None], axis=2)[:, :, 0], axis=2
    )
    pick = np.take_along_axis(
        bcorners, point[:, :, None, None].repeat(3, axis=3), axis=2
    )[:, :, 0, :]
    # Children are y-major, image is x-major, so children 1 and 2 swap.
    xy = np.empty((npix, 4, 3))
    xy[:, 0] = pick[:, 0]
    xy[:, 1] = pick[:, 2]
    xy[:, 2] = pick[:, 1]
    xy[:, 3] = pick[:, 3]
    return centre, xy


# --------------------------------------------------------------------------- #
# stages
# --------------------------------------------------------------------------- #


def stage_stars() -> dict:
    log("stars: reading catalogues")
    hip = load_hipparcos()
    tyc = load_tycho2(set(int(h) for h in hip["hip"] if h >= 0))

    n_hip = len(hip["ra"])
    n_tyc = len(tyc["ra"])
    ra = np.concatenate([hip["ra"], tyc["ra"]])
    dec = np.concatenate([hip["dec"], tyc["dec"]])
    pmra = np.concatenate([hip["pmra"], tyc["pmra"]])
    pmdec = np.concatenate([hip["pmdec"], tyc["pmdec"]])
    vmag = np.concatenate([hip["vmag"], tyc["vmag"]])
    bv = np.concatenate([hip["bv"], tyc["bv"]])
    plx = np.concatenate([hip["plx"], np.zeros(n_tyc)])
    hipid = np.concatenate([hip["hip"], np.full(n_tyc, -1, dtype=np.int64)])
    zone = np.concatenate([np.zeros(n_hip, dtype=np.int64), tyc["zone"]])
    run = np.concatenate([np.zeros(n_hip, dtype=np.int64), tyc["run"]])

    order = np.digitize(vmag, [t["max_mag"] for t in TIERS[:-1]])
    log(f"stars: {len(ra):,} total ({n_hip:,} Hipparcos + {n_tyc:,} Tycho-2)")

    directions = unit_vectors(ra, dec)
    tiers_out = []
    total_bytes = 0
    for index, tier in enumerate(TIERS):
        hp = healpix_of(tier["order"])
        sel = np.flatnonzero(order == index)
        if sel.size == 0:
            tiers_out.append({**tier, "count": 0, "tiles": 0, "bytes": 0})
            continue
        tdir = directions[sel]
        lon = np.arctan2(tdir[:, 1], tdir[:, 0])
        lat = np.arcsin(np.clip(tdir[:, 2], -1.0, 1.0))
        pix = hp.lonlat_to_healpix(lon * u.rad, lat * u.rad)
        centre, _ = tile_centres_and_radii(tier["order"])

        tdir_dir = os.path.join(OUT, "stars", str(index))
        os.makedirs(tdir_dir, exist_ok=True)
        for name in os.listdir(tdir_dir):
            os.remove(os.path.join(tdir_dir, name))

        # Sort by pixel then magnitude so each tile is written in one pass.
        order_within = np.lexsort((vmag[sel], pix))
        pix_sorted = pix[order_within]
        sel_sorted = sel[order_within]
        bounds = np.flatnonzero(np.diff(pix_sorted)) + 1
        starts = np.concatenate([[0], bounds])
        ends = np.concatenate([bounds, [len(pix_sorted)]])

        tier_bytes = 0
        for start, end in zip(starts, ends):
            ipix = int(pix_sorted[start])
            idx = sel_sorted[start:end]
            n = len(idx)
            rec = np.empty((n, STAR_FLOATS), dtype=np.float32)
            offset = directions[idx] - centre[ipix][None, :]
            rec[:, 0:3] = offset
            rec[:, 3] = pmra[idx] * MAS_TO_RAD
            rec[:, 4] = pmdec[idx] * MAS_TO_RAD
            rec[:, 5] = vmag[idx]
            rec[:, 6] = bv[idx]
            rec[:, 7] = plx[idx] * MAS_TO_RAD
            rec[:, 8] = hipid[idx]
            rec[:, 9] = zone[idx]
            rec[:, 10] = run[idx]
            path = os.path.join(tdir_dir, f"{ipix}.bin")
            rec.tofile(path)
            tier_bytes += rec.nbytes

        total_bytes += tier_bytes
        tiers_out.append(
            {
                "id": index,
                "maxMagnitude": tier["max_mag"],
                "order": tier["order"],
                "npix": int(hp.npix),
                "count": int(sel.size),
                "tiles": int(len(starts)),
                "bytes": int(tier_bytes),
            }
        )
        log(
            f"  tier {index} (V<{tier['max_mag']}, order {tier['order']}): "
            f"{sel.size:,} stars in {len(starts):,} tiles, {human_bytes(tier_bytes)}"
        )

    return {
        "tiers": tiers_out,
        "bytes": total_bytes,
        "faintest": float(vmag.max()),
        "brightest": float(vmag.min()),
        "hip": hip,
        "tyc": tyc,
    }


def stage_geometry(orders) -> int:
    log(f"geometry: orders {sorted(orders)}")
    total = 0
    geo_dir = os.path.join(OUT, "geometry")
    os.makedirs(geo_dir, exist_ok=True)
    for order in sorted(orders):
        centre, radius = tile_centres_and_radii(order)
        data = np.empty((len(centre), 4), dtype=np.float32)
        data[:, 0:3] = centre
        data[:, 3] = radius
        path = os.path.join(geo_dir, f"{order}.bin")
        data.tofile(path)
        total += data.nbytes
        log(
            f"  order {order}: {len(centre):,} tiles, max radius "
            f"{np.degrees(radius.max()):.3f} deg, {human_bytes(data.nbytes)}"
        )
    return total


GREEK = {
    "alf": "α", "bet": "β", "gam": "γ", "del": "δ", "eps": "ε", "zet": "ζ",
    "eta": "η", "tet": "θ", "the": "θ", "iot": "ι", "kap": "κ", "lam": "λ",
    "mu": "μ", "nu": "ν", "xi": "ξ", "omi": "ο", "pi": "π", "rho": "ρ",
    "sig": "σ", "tau": "τ", "ups": "υ", "phi": "φ", "chi": "χ", "psi": "ψ",
    "ome": "ω",
}


def parse_csn(path: str):
    """IAU-CSN rows: proper name, Bayer letter, constellation, HIP and HD."""
    out = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.startswith("#") or not line.strip():
                continue
            t = line.split()
            if len(t) < 15 or t[2] != "HR":
                continue
            try:
                hip = int(t[11])
                hd = int(t[12])
                ra = float(t[13])
                dec = float(t[14])
                vmag = float(t[9])
            except (ValueError, IndexError):
                continue
            bayer_raw = t[4]
            greek = GREEK.get(bayer_raw[:3], t[5])
            out.append(
                {
                    "name": t[0],
                    "bayer": greek,
                    "con": t[6],
                    "hip": hip,
                    "hd": hd,
                    "ra": ra,
                    "dec": dec,
                    "vmag": vmag,
                }
            )
    return out


def stage_names(hip: dict) -> int:
    log("names: building the label set")
    csn = parse_csn(os.path.join(RAW, "IAU-CSN.txt"))
    by_hip = {int(h): i for i, h in enumerate(hip["hip"]) if h >= 0}
    by_hd = {int(h): i for i, h in enumerate(hip["hd"]) if h >= 0}

    labels: dict[int, dict] = {}
    for row in csn:
        idx = by_hip.get(row["hip"])
        if idx is None:
            continue
        labels[row["hip"]] = {
            "name": row["name"],
            "bayer": row["bayer"],
            "con": row["con"],
        }

    with open(os.path.join(RAW, "bsc5.json"), encoding="utf-8") as f:
        bsc = json.load(f)
    bsc_used = 0
    for row in bsc:
        designation = row.get("Name")
        if not designation:
            continue
        hd = to_int(row.get("HD", ""))
        idx = by_hd.get(hd) if hd is not None else None
        if idx is None:
            continue
        hip_id = int(hip["hip"][idx])
        if hip_id < 0:
            continue
        entry = labels.setdefault(hip_id, {"name": None, "bayer": None, "con": None})
        if entry["bayer"] is None and entry["con"] is None:
            entry["designation"] = designation
        bsc_used += 1

    stars = []
    for hip_id, text in labels.items():
        idx = by_hip[hip_id]
        designation = text.get("designation")
        if designation is None and text["bayer"] and text["con"]:
            designation = f"{text['bayer']} {text['con']}"
        if designation is None and text["name"] is None:
            continue
        stars.append(
            {
                "hip": hip_id,
                "name": text["name"],
                "designation": designation,
                "mag": round(float(hip["vmag"][idx]), 2),
                "bv": round(float(hip["bv"][idx]), 3),
                "ra": round(float(hip["ra"][idx]), 8),
                "dec": round(float(hip["dec"][idx]), 8),
                "pmRa": round(float(hip["pmra"][idx]), 3),
                "pmDec": round(float(hip["pmdec"][idx]), 3),
                "parallax": round(float(hip["plx"][idx]), 3),
                "spect": hip["spect"][idx] or None,
                "hd": int(hip["hd"][idx]) if hip["hd"][idx] >= 0 else None,
            }
        )
    stars.sort(key=lambda s: s["mag"])

    payload = {
        "note": "Label set from the IAU Catalog of Star Names and the Yale Bright Star Catalogue.",
        "stars": stars,
    }
    path = os.path.join(OUT, "names.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(path)
    log(
        f"  {len(stars):,} labelled stars "
        f"({len(csn):,} IAU-CSN names, {bsc_used:,} BSC5 designations), {human_bytes(size)}"
    )
    return size


def stage_skycultures(hip: dict) -> int:
    log("skycultures: resolving constellation lines")
    by_hip = {int(h): i for i, h in enumerate(hip["hip"]) if h >= 0}
    directions = unit_vectors(hip["ra"], hip["dec"])

    def vec(hip_id: int):
        idx = by_hip.get(hip_id)
        if idx is None:
            return None
        return directions[idx]

    cultures = []
    for culture_id, filename, label in (
        ("western", "skyculture_western.json", "Western (IAU)"),
        ("chinese", "skyculture_chinese.json", "Chinese (三垣二十八宿)"),
    ):
        path = os.path.join(RAW, filename)
        if not os.path.exists(path):
            log(f"  missing {filename}, skipping")
            continue
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
        constellations = []
        missing = 0
        for con in raw.get("constellations", []):
            segments = []
            points = []
            for line in con.get("lines", []):
                prev = None
                for hip_id in line:
                    # Stellarium marks optional segments with the literal "thin".
                    if not isinstance(hip_id, int):
                        prev = None
                        continue
                    v = vec(hip_id)
                    if v is None:
                        missing += 1
                        prev = None
                        continue
                    if prev is not None:
                        segments.append(prev)
                        segments.append(v)
                    points.append(v)
                    prev = v
            if not segments:
                continue
            centre = np.mean(np.asarray(points), axis=0)
            centre /= np.linalg.norm(centre)
            name = con.get("common_name", {}) or {}
            constellations.append(
                {
                    "id": con.get("iau") or str(con.get("id", "")).split()[-1],
                    "name": name.get("english"),
                    "native": name.get("native"),
                    "pronounce": name.get("pronounce"),
                    "center": [round(float(c), 6) for c in centre],
                    "segments": [round(float(c), 6) for s in segments for c in s],
                }
            )
        cultures.append({"id": culture_id, "label": label, "constellations": constellations})
        log(
            f"  {culture_id}: {len(constellations):,} figures, "
            f"{sum(len(c['segments']) // 6 for c in constellations):,} segments, "
            f"{missing} unresolved HIP references"
        )

    path = os.path.join(OUT, "skycultures.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"cultures": cultures}, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(path)
    log(f"  {human_bytes(size)}")
    return size


# The leading date columns are fixed-width and run together ("86 911"), so the
# row is anchored on the MJD instead. The UT1 flag can merge with its value
# ("I-0.1238500"), hence the optional separator.
EOP_ROW = re.compile(
    r"(\d{5}\.\d{2})\s+[IP]\s*(-?[\d.]+)\s+-?[\d.]+\s+(-?[\d.]+)\s+-?[\d.]+\s+"
    r"[IP]\s*(-?[\d.]+)"
)


def stage_eop() -> int:
    log("eop: converting IERS finals2000A")
    mjd, ut1, xp, yp = [], [], [], []
    skipped = 0
    with open(os.path.join(RAW, "finals2000A.all"), encoding="ascii", errors="replace") as f:
        for line in f:
            m = EOP_ROW.search(line)
            if not m:
                skipped += 1
                continue
            mjd.append(float(m.group(1)))
            xp.append(float(m.group(2)))
            yp.append(float(m.group(3)))
            ut1.append(float(m.group(4)))
    n = len(mjd)
    mjd_arr = np.asarray(mjd, dtype="<f8")
    values = np.empty((n, 3), dtype="<f4")
    values[:, 0] = ut1
    values[:, 1] = xp
    values[:, 2] = yp
    path = os.path.join(OUT, "eop.bin")
    with open(path, "wb") as f:
        f.write(mjd_arr.tobytes())
        f.write(values.tobytes())
    size = os.path.getsize(path)
    log(
        f"  {n:,} rows, MJD {mjd[0]:.0f}..{mjd[-1]:.0f}, "
        f"{skipped} lines without values, {human_bytes(size)}"
    )
    return size


def stage_hips(max_order: int | None) -> int:
    if not os.path.isdir(HIPS_DIR):
        log("hips: public/hips is missing, run scripts/fetch.py --hips N first")
        return 0
    orders = []
    for name in os.listdir(HIPS_DIR):
        if name.isdigit():
            orders.append(int(name))
    orders.sort()
    if max_order is not None:
        orders = [o for o in orders if o <= max_order]
    if not orders:
        log("hips: no orders found")
        return 0
    log(f"hips: geometry for orders {orders}")

    chunks = []
    offsets = {}
    cursor = 0
    for order in orders:
        centre, corners = tile_corners_xy(order)
        npix = len(centre)
        data = np.empty((npix, 15), dtype=np.float32)
        data[:, 0:3] = centre
        data[:, 3:15] = corners.reshape(npix, 12)
        chunks.append(data)
        offsets[order] = cursor
        cursor += npix
        log(f"  order {order}: {npix:,} tiles")

    blob = np.concatenate(chunks, axis=0)
    path = os.path.join(OUT, "hips_geometry.bin")
    blob.tofile(path)
    meta = {
        "orders": orders,
        "tileOffsets": offsets,
        "tileWidth": 512,
        "note": "Corner order is image order: top left, top right, bottom left, bottom right.",
    }
    with open(os.path.join(OUT, "hips_geometry.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, separators=(",", ":"))
    size = os.path.getsize(path) + os.path.getsize(os.path.join(OUT, "hips_geometry.json"))
    log(f"  {human_bytes(size)}")
    return size


# --------------------------------------------------------------------------- #


def write_manifest(star_stage: dict, sizes: dict) -> None:
    manifest = {
        "version": 1,
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "starFields": STAR_FIELDS,
        "starFloats": STAR_FLOATS,
        "faintestMagnitude": round(star_stage["faintest"], 3),
        "brightestMagnitude": round(star_stage["brightest"], 3),
        "tiers": star_stage["tiers"],
        "files": {
            "eop": "eop.bin",
            "names": "names.json",
            "skycultures": "skycultures.json",
            "hipsGeometry": "hips_geometry.bin",
            "hipsGeometryMeta": "hips_geometry.json",
        },
        "sources": [
            {
                "name": "Hipparcos (ESA SP-1200)",
                "use": "Bright stars to V~7.3, with parallaxes and proper motions",
                "url": "https://heasarc.gsfc.nasa.gov/W3Browse/hipparcos/hipparcos.html",
                "license": "Public domain (ESA); distributed by NASA HEASARC",
            },
            {
                "name": "Tycho-2 (Hog et al. 2000)",
                "use": "Fainter stars to V~14, about 2.5 million entries",
                "url": "https://heasarc.gsfc.nasa.gov/W3Browse/tycho2/tycho2.html",
                "license": "Public domain (CDS); distributed by NASA HEASARC",
            },
            {
                "name": "IAU Catalog of Star Names (IAU-CSN)",
                "use": "Official proper names and Bayer designations",
                "url": "https://www.iau.org/public/themes/naming_stars/",
                "license": "CC BY 4.0 (IAU)",
            },
            {
                "name": "Yale Bright Star Catalogue, 5th ed.",
                "use": "Bayer and Flamsteed designations for naked-eye stars",
                "url": "https://github.com/brettonw/YaleBrightStarCatalog",
                "license": "Public domain",
            },
            {
                "name": "IERS Earth Orientation Parameters (finals2000A)",
                "use": "UT1-UTC and polar motion",
                "url": "https://www.iers.org/IERS/EN/DataProducts/EarthOrientationData/eop.html",
                "license": "Public domain (IERS)",
            },
            {
                "name": "Stellarium sky cultures",
                "use": "Western constellation and Chinese asterism line figures",
                "url": "https://github.com/Stellarium/stellarium-skycultures",
                "license": "AGPL-3.0",
            },
            {
                "name": "DSS2 colour HiPS (CDS)",
                "use": "Milky Way background",
                "url": "https://alasky.cds.unistra.fr/DSS/DSSColor",
                "license": "ODbL 1.0; images (c) STScI/NASA, coloured and healpixed by CDS",
            },
            {
                "name": "ERFA / SOFA nutation series",
                "use": "IAU 1980 nutation coefficients",
                "url": "https://github.com/liberfa/erfa",
                "license": "BSD-3-Clause",
            },
            {
                "name": "astronomy-engine",
                "use": "Sun, Moon and planet positions",
                "url": "https://github.com/cosinekitty/astronomy",
                "license": "MIT",
            },
        ],
    }
    path = os.path.join(OUT, "manifest.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    sizes["manifest.json"] = os.path.getsize(path)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--only",
        choices=["stars", "geometry", "names", "skycultures", "eop", "hips"],
        action="append",
        help="run only the named stage (repeatable)",
    )
    parser.add_argument("--hips-max-order", type=int, default=None)
    args = parser.parse_args()
    stages = set(args.only or ["stars", "geometry", "names", "skycultures", "eop", "hips"])

    os.makedirs(OUT, exist_ok=True)
    started = time.time()
    sizes: dict[str, int] = {}
    star_stage = None

    if "stars" in stages:
        star_stage = stage_stars()
        sizes["stars"] = star_stage["bytes"]
    if "geometry" in stages:
        sizes["geometry"] = stage_geometry({t["order"] for t in TIERS})
    if {"names", "skycultures"} & stages:
        if star_stage is None:
            star_stage = {"hip": load_hipparcos()}
        if "names" in stages:
            sizes["names.json"] = stage_names(star_stage["hip"])
        if "skycultures" in stages:
            sizes["skycultures.json"] = stage_skycultures(star_stage["hip"])
    if "eop" in stages:
        sizes["eop.bin"] = stage_eop()
    if "hips" in stages:
        sizes["hips_geometry"] = stage_hips(args.hips_max_order)

    if star_stage is not None and "tiers" in star_stage:
        write_manifest(star_stage, sizes)

    log("")
    log("output summary")
    log("-------------")
    total = 0
    for name, size in sorted(sizes.items()):
        log(f"  {name:<20s} {human_bytes(size):>12s}")
        total += size
    log(f"  {'total':<20s} {human_bytes(total):>12s}")
    if star_stage is not None and "tiers" in star_stage:
        count = sum(t["count"] for t in star_stage["tiers"])
        log(f"  stars: {count:,}")
    log(f"  elapsed: {time.time() - started:.1f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
