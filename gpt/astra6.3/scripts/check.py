"""Verify the actual offline build. No network, browser, or test fixtures needed."""
import json
import math
import struct
from prepare import LEVELS, OUT, RECORD


def main():
    manifest = json.loads((OUT / 'index.json').read_text())
    assert manifest['stride'] == RECORD.size
    counts = [0] * len(LEVELS)
    offsets = (OUT / 'hip.bin').read_bytes()
    deep, faintest = 0, -2
    for i, (level, _, _, _, n) in enumerate(manifest['tiles']):
        raw = (OUT / f'{i}.bin').read_bytes()
        assert len(raw) == n * RECORD.size, i
        counts[level] += n
        previous = -2 if level == 0 else LEVELS[level-1][0]
        for j, row in enumerate(RECORD.iter_unpack(raw)):
            mag, hip = row[10], int(row[12])
            assert previous <= mag <= LEVELS[level][0], (i, j, mag)
            assert all(map(math.isfinite, row)), (i, j)
            assert abs(math.hypot(*row[:3])-1) < 1e-6
            previous = mag
            if hip:
                address = struct.unpack_from('<I', offsets, hip * 4)[0]
                assert address == (i << 16) + j + 1, (i, j, hip)
            if mag >= 11:
                deep += 1
            faintest = max(mag, faintest)
    assert counts == manifest['counts'] and sum(counts) > 1_000_000
    labels = json.loads((OUT / 'names.json').read_text())
    named = (OUT / 'named.bin').read_bytes()
    assert len(labels)*RECORD.size == len(named)
    sirius = RECORD.unpack_from(named, labels.index(['天狼星', 'Sirius'])*RECORD.size)
    assert sirius[12] == 32349 and abs(sirius[10]+1.44)<1e-5
    groups = json.loads((OUT / 'cultures.json').read_text())
    assert len(groups['modern']) == 88
    assert len(groups['chinese']) == 312
    assert sum(g['name'].endswith('宿') for g in groups['chinese']) >= 28
    print(f'Validated {sum(counts):,} stars, {deep:,} at mag >= 11, faintest {faintest:.2f}')


if __name__ == '__main__':
    main()
