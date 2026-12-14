#!/usr/bin/env python3
"""
Independent reference positions for the xingtu unit tests.

The reference is computed with astropy, i.e. ERFA's IAU 2006 precession and
IAU 2000A nutation, a completely separate implementation from the TypeScript
astrometry in src/astro. Stellarium reduces star positions with the same IAU
model, so agreeing with ERFA here means agreeing with Stellarium to far inside
the 0.1 degree the project requires.

The file this writes is committed (tests/fixtures/reference.json); the test
suite never downloads anything and never reads the generated sky data.

Usage:
    python3 scripts/reference_positions.py --out tests/fixtures/reference.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import astropy.units as u
from astropy.coordinates import AltAz, Distance, EarthLocation, SkyCoord, get_body
from astropy.time import Time
from astropy.utils.iers import earth_orientation_table

# Hipparcos (ESA SP-1200) entries, the same values scripts/prepare.py stores.
STARS = {
    "Sirius": {
        "hip": 32349,
        "ra": 101.28715539,
        "dec": -16.71611582,
        "pmRa": -546.01,  # mas/yr, already multiplied by cos(dec)
        "pmDec": -1223.08,  # mas/yr
        "parallax": 379.21,  # mas
        "radialVelocity": -5.5,  # km/s
        "vmag": -1.44,
    },
    "Canopus": {
        "hip": 30438,
        "ra": 95.9879578,
        "dec": -52.69566046,
        "pmRa": 19.99,
        "pmDec": 23.67,
        "parallax": 10.43,
        "radialVelocity": 20.3,
        "vmag": -0.62,
    },
    "Arcturus": {
        "hip": 69673,
        "ra": 213.9153001,
        "dec": 19.1824103,
        "pmRa": -1093.45,
        "pmDec": -1999.34,
        "parallax": 88.85,
        "radialVelocity": -5.19,
        "vmag": -0.05,
    },
}

BODIES = ["sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune"]


def horizontal(coord, time, location, pressure=0.0, temperature=15.0):
    """Apparent topocentric azimuth / altitude in degrees."""
    frame = AltAz(
        obstime=time,
        location=location,
        pressure=pressure * u.hPa,
        temperature=temperature * u.deg_C,
    )
    altaz = coord.transform_to(frame)
    return float(altaz.az.deg) % 360.0, float(altaz.alt.deg)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--utc", default="2026-01-15T18:00:00Z", help="ISO 8601 UTC instant")
    parser.add_argument("--lat", type=float, default=31.23, help="geodetic latitude, degrees north")
    parser.add_argument("--lon", type=float, default=121.47, help="longitude, degrees east")
    parser.add_argument("--height", type=float, default=0.0, help="height above the ellipsoid, metres")
    parser.add_argument("--out", default="tests/fixtures/reference.json")
    args = parser.parse_args()

    time = Time(args.utc, scale="utc")
    location = EarthLocation.from_geodetic(args.lon * u.deg, args.lat * u.deg, args.height * u.m)

    table = earth_orientation_table.get()
    xp, yp = table.pm_xy(time)
    eop = {
        "mjdUtc": float(time.mjd),
        "ut1MinusUtc": float(table.ut1_utc(time).to_value(u.s)),
        "xp": float(xp.to_value(u.arcsec)),
        "yp": float(yp.to_value(u.arcsec)),
        "ttMinusUtc": float((time.tt.jd - time.utc.jd) * 86400.0),
    }

    stars = {}
    for name, entry in STARS.items():
        coord = SkyCoord(
            ra=entry["ra"] * u.deg,
            dec=entry["dec"] * u.deg,
            pm_ra_cosdec=entry["pmRa"] * u.mas / u.yr,
            pm_dec=entry["pmDec"] * u.mas / u.yr,
            distance=Distance(parallax=entry["parallax"] * u.mas),
            radial_velocity=entry["radialVelocity"] * u.km / u.s,
            obstime=Time("J2000"),
            frame="icrs",
        )
        # transform_to() does not propagate the catalogue epoch to the
        # observing instant; the apparent place needs the space motion applied
        # first, otherwise the reference silently drops proper motion.
        coord = coord.apply_space_motion(time)
        az, alt = horizontal(coord, time, location)
        _, refracted = horizontal(coord, time, location, pressure=1010.0)
        stars[name] = {**entry, "azimuth": az, "altitude": alt, "refractedAltitude": refracted}

    bodies = {}
    for name in BODIES:
        coord = get_body(name, time, location)
        az, alt = horizontal(coord, time, location)
        bodies[name] = {"azimuth": az, "altitude": alt}

    document = {
        "source": "astropy %s (ERFA / IAU 2006 precession, IAU 2000A nutation)" % __import__("astropy").__version__,
        "note": "Airless apparent topocentric horizontal coordinates, azimuth from north through east.",
        "utc": args.utc,
        "observer": {"lat": args.lat, "lon": args.lon, "height": args.height},
        "eop": eop,
        "stars": stars,
        "bodies": bodies,
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {out}")
    for name, entry in stars.items():
        print(f"  {name:9s} az {entry['azimuth']:9.5f}  alt {entry['altitude']:9.5f}")
    for name, entry in bodies.items():
        print(f"  {name:9s} az {entry['azimuth']:9.5f}  alt {entry['altitude']:9.5f}")


if __name__ == "__main__":
    main()
