#!/bin/sh
# Builds what exists into build/: the server now, and the clients once they are there.
set -eu
cd "$(dirname "$0")"
mkdir -p build
blood build peebee.main -o build/peebee
