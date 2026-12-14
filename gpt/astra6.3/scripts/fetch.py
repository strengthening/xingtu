"""Fetch immutable inputs. HiPS order zero is a local overview for offline use."""
import concurrent.futures
import subprocess
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'data/raw'
ATHYG = 'e7ee3a737a17d84530e0012b77492f412e0e02c0'
STELLARIUM = '8608a7b52c18b802c0c35de47a057f1d6b50ccdf'
GH = 'https://raw.githubusercontent.com'
sources = {
    'hygdata_v41.csv': f'{GH}/astronexus/HYG-Database/c7f7f883fe678cc7680169a50ccd7dcc49b060ce/hyg/CURRENT/hygdata_v41.csv',
    'finals2000A.all': 'https://maia.usno.navy.mil/ser7/finals2000A.all',
    **{f'athyg_v32-{i}.csv.gz': f'{GH}/astronexus/ATHYG-Database/{ATHYG}/data/athyg_v32-{i}.csv.gz' for i in (1, 2)},
    **{f'{c}.json': f'{GH}/Stellarium/stellarium/{STELLARIUM}/skycultures/{c}/index.json' for c in ('modern', 'chinese')},
    **{f'Npix{i}.jpg': f'https://alasky.cds.unistra.fr/2MASS/Color/Norder0/Dir0/Npix{i}.jpg' for i in range(12)}
}

CHECKSUMS = {
    'athyg_v32-1.csv.gz': 'c71d6863d1bbab46511bf680209e424ece9435790e46025f12477a105edd1c2f',
    'athyg_v32-2.csv.gz': 'bd8fe86f089c7fd3104761458cd2b0c9955ea97259440585164e4b24ed9d2fd8',
    'chinese.json': 'f81e5d65a5b1c2e48d93fe30e2c4d0d1507352a0cd50ca6cbd209b65008b2674',
    'hygdata_v41.csv': 'd9f69fd86bbf90a4e4d52b4c5c53eacfa6dfc0bfdef85bfd94f095e0bebe4ebd',
    'modern.json': 'a988b8b0062f86bcc09726f8f09d492300dec44ba0a968908dc7ae59494c93ec',
}


def valid(path, name):
    if not path.is_file():
        return False
    if name in CHECKSUMS:
        sha = hashlib.sha256()
        with path.open('rb') as fp:
            for chunk in iter(lambda: fp.read(1024*1024), b''):
                sha.update(chunk)
        return sha.hexdigest() == CHECKSUMS[name]
    if name.endswith('.jpg'):
        return path.read_bytes().endswith(b'\xff\xd9')
    return path.stat().st_size > 3000000


def fetch(name):
    path = RAW / name
    if valid(path, name):
        return
    tmp = RAW / (name + '.partial')
    for attempt in range(6):
        command = ['curl', '-fLsS', '--speed-time', '45', '--speed-limit', '512',
                   '--connect-timeout', '15', '-o', tmp]
        if tmp.exists() and name in CHECKSUMS and attempt % 3:
            command.extend(['-C', '-'])
        url = sources[name]
        if attempt % 2 and name in CHECKSUMS:
            # Fall back to the public branch only if the content hash matches.
            url = url.replace(ATHYG, 'main').replace('c7f7f883fe678cc7680169a50ccd7dcc49b060ce', 'main')
        ret = subprocess.run(command+[url])
        if ret.returncode == 0 and valid(tmp, name):
            tmp.replace(path)
            print(name, path.stat().st_size, flush=True)
            return
    raise RuntimeError('Incomplete download or checksum mismatch: '+name)


if __name__ == '__main__':
    RAW.mkdir(exist_ok=True, parents=True)
    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        list(pool.map(fetch, sources))
