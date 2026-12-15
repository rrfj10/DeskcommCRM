"""Runs inside the setup image; requires Linux /proc.

Default: PID 1 must be Tini and every orphan must be reaped.
--without-init: negative control, PID 1 is not Tini and orphans must stay zombies.
"""
import os
import subprocess
import sys
import time

without_init = '--without-init' in sys.argv
pid1 = open('/proc/1/comm').read().strip()
assert (pid1 != 'tini') if without_init else (pid1 == 'tini'), pid1
# Git may spawn a detached descendant. Model that lifecycle without relying on
# network, Git maintenance thresholds, or the process scheduler's timing.
program = 'import os,time; p=os.fork(); p and os._exit(0); os.setsid(); time.sleep(.05); os._exit(0)'
for _ in range(100):
    subprocess.run([sys.executable, '-c', program], check=True)
time.sleep(1)
zombies = []
for entry in os.listdir('/proc'):
    if not entry.isdigit():
        continue
    try:
        with open('/proc/' + entry + '/stat') as stat:
            state = stat.read().rsplit(')', 1)[1].split()[0]
        if state == 'Z':
            zombies.append(entry)
    except FileNotFoundError:
        pass
if without_init:
    assert len(zombies) >= 90, 'negative control did not reproduce zombies'
    print(f'negative control: {len(zombies)} zombies')
else:
    assert not zombies, 'unreaped processes: ' + ', '.join(zombies)
    print('100 orphaned descendants reaped')
