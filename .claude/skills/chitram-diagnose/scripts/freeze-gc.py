#!/usr/bin/env python3
"""Freeze and memory-cleanup summary around the first frame of a play.

usage: freeze-gc.py [--before 12] [--after 20] <logcat-file>...
Capture with: adb -s <device> logcat -d -v time > play.txt

Per file, for the Chitram process only:
  first frame   the "play: first-frame total=" line (start time, provider)
  GCs, objects  art "GC freed" lines and the objects they freed
  gc waits      art "WaitForGcToComplete blocked for X": a thread waited for
                memory cleanup. This is allocation pressure, not a lock.
  main          FreezeMeter "[freeze] main thread blocked Nms", Choreographer
                "Skipped N frames" (N / 60 = seconds at 60 Hz)
With no first-frame line the whole file is used.
"""
import argparse
import datetime as dt
import re

TS = re.compile(r'^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) ')


def when(line):
    return dt.datetime.strptime(line[6:18], '%H:%M:%S.%f')


ap = argparse.ArgumentParser(usage=__doc__)
ap.add_argument('--before', type=float, default=12)
ap.add_argument('--after', type=float, default=20)
ap.add_argument('files', nargs='+')
a = ap.parse_args()
for f in a.files:
    lines = [l for l in open(f, errors='replace') if TS.match(l)]
    ff = next((l for l in lines if 'play: first-frame total=' in l), None)
    anchor = ff or next((l for l in lines if '/Chitram' in l), None)
    if not anchor:
        print(f, ': no Chitram lines: the app logged nothing, or the file was not captured with -v time')
        continue
    pid = re.search(r'\( *(\d+)\)', anchor).group(1)
    mine = [l for l in lines if re.search(r'\( *%s\)' % pid, l)]
    if ff:
        t0 = when(ff)
        mine = [l for l in mine if -a.before <= (when(l) - t0).total_seconds() <= a.after]
    gcs = [re.search(r'GC freed (\d+)\(', l) for l in mine]
    gcs = [int(m[1]) for m in gcs if m]
    waits = [w for l in mine for w in re.findall(r'WaitForGcToComplete blocked for ([\d.]+m?s)', l)]
    main = [l[6:18] + ' ' + l.split(': ', 1)[-1].strip()[:110] for l in mine
            if re.search(r'\[freeze\] main thread blocked|Skipped \d+ frames', l)]
    print(f'== {f}  pid {pid}')
    print('first frame:', (ff[6:18] + ' ' + ff.split('play: ', 1)[1].strip()) if ff else 'none (whole file)')
    print(f'GCs {len(gcs)}  objects freed {sum(gcs)}  gc waits {len(waits)}: {" ".join(waits[:12])}')
    print('main thread:', *(main or ['none']), sep='\n  ')
