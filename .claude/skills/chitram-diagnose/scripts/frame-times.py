#!/usr/bin/env python3
"""Summarise `dumpsys SurfaceFlinger --latency` output (see frame-times.sh).

usage: frame-times.py <file>

fps        frames shown per second, from real present times.
vsyncs     how many screen refreshes each frame stayed. A 24 fps film on a
           60 Hz screen alternates 2 and 3. Runs of 4, 5 or more are frames
           that came late or were dropped: the picture looks choppy.
breaks     same-length neighbours (2,2 or 3,3). For 24 fps on 60 Hz these
           are cadence breaks. For 30 fps content 2,2 is normal: ignore it.
"""
import collections
import sys

if len(sys.argv) != 2:
    sys.exit(__doc__)
frames, period = {}, None
for line in open(sys.argv[1], errors='replace'):
    p = line.split()
    if len(p) == 1 and p[0].isdigit():
        period = int(p[0])           # refresh period in ns, first line of each dump
    elif len(p) == 3 and all(x.isdigit() for x in p):
        desired, actual, ready = map(int, p)
        if 0 < actual < 9e18:        # 0 or INT64_MAX: not shown yet
            frames[desired] = actual
if not period or len(frames) < 3:
    sys.exit('no frame data: is the player on screen, and is the layer name right?')
t = sorted(set(frames.values()))
gaps = [(b - a) / 1e6 for a, b in zip(t, t[1:])]
ms = period / 1e6
span = (t[-1] - t[0]) / 1e9
k = [round(g / ms) for g in gaps]
print(f'refresh {ms:.2f} ms ({1000 / ms:.0f} Hz)  frames {len(t)}  span {span:.1f} s  fps {(len(t) - 1) / span:.2f}')
print('vsyncs per frame:', dict(sorted(collections.Counter(k).items())))
print(f'gaps over 60 ms: {sum(g > 60 for g in gaps)}  longest {max(gaps):.1f} ms')
print(f'breaks (same-length neighbours): {sum(a == b for a, b in zip(k, k[1:]))} of {len(k) - 1}')
mid = len(k) // 2
print('pattern (middle 100):', ''.join(str(min(x, 9)) for x in k[max(0, mid - 50):mid + 50]))
