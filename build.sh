#!/bin/sh
# Builds everything into build/. Skips the clients on a machine that isn't set up for them.
set -eu
cd "$(dirname "$0")"
mkdir -p build
blood pkg fetch
blood build peebee.main -o build/peebee
if [ -f clients/pkg/.commit ]; then clients/build.sh; else echo 'build: no clients (tools/setup.sh clients)'; fi
