#!/bin/sh
# Builds the container image peebee:VERSION from what tools/archive.sh made. Needs docker.
set -eu
cd "$(dirname "$0")/.."
version="$(cat VERSION)"; from="build/peebee-$version-linux-x86-64"
[ -x "$from/peebee" ] || tools/archive.sh
docker build -q --network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY -t "peebee:$version" -f packaging/Dockerfile "$from"
