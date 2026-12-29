#!/bin/sh
# Tries this computer's graphics chip with six short films and writes chip-report.txt beside this file. Changes nothing else.
cd "$(dirname "$0")" || exit 2
if [ "$(uname -m)" != x86_64 ]; then echo "This check is for Intel and AMD computers (x86-64)." >&2; exit 2; fi
client=../bin/peebee-client
[ -x "$client" ] || client="$(command -v peebee-client || true)"
[ -x "$client" ] || { echo "peebee-client was not found beside this folder or on PATH." >&2; exit 2; }
if LC_ALL=C ldd "$client" 2>&1 | grep -q "GLIBC.*not found"; then echo "This Linux is older than Peebee's app needs (Ubuntu 24.04 or as new)." >&2; exit 2; fi
"$client" --check-chip films > chip-report.txt; went=$?
cat chip-report.txt
[ $went -gt 1 ] || echo "This is in chip-report.txt too. Send it to us: nothing in it says who you are."
exit $went
