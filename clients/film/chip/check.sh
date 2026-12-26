#!/bin/sh
# Tries this computer's graphics chip with six short films and writes chip-report.txt beside this file. Changes nothing else.
cd "$(dirname "$0")" || exit 2
if [ "$(uname -m)" != x86_64 ]; then echo "This check is for Intel and AMD computers (x86-64)." >&2; exit 2; fi
if ldd ./peebee-chip 2>&1 | grep -q 'libva.*not found\|libdrm.*not found'; then
    echo "Two small packages are missing. On Ubuntu and Debian: sudo apt install libva2 libva-drm2" >&2
    echo "For newer Intel chips also: sudo apt install intel-media-va-driver" >&2; exit 2
fi
if ldd ./peebee-chip 2>&1 | grep -q "GLIBC.*not found"; then echo "This Linux is older than Peebee's app needs (Ubuntu 24.04 or as new)." >&2; exit 2; fi
./peebee-chip films > chip-report.txt; went=$?
cat chip-report.txt
[ $went -gt 1 ] || echo "This is in chip-report.txt too. Send it to us: nothing in it says who you are."
exit $went
