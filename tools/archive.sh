#!/bin/sh
# Builds the archive that people install the server from: build/peebee-VERSION-linux-x86-64.tar.gz, and its checksum.
# The program is built on Debian 12, in a container, because it runs on no older system than the one it was built on.
# With --here it is built on this computer instead, to try the installer.
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != --here ]; }; then echo 'usage: tools/archive.sh [--here]' >&2; exit 2; fi
version="$(cat VERSION)" name="peebee-$(cat VERSION)-linux-x86-64" out="$PWD/build"
[ -f "$out/web/index.html" ] || clients/build.sh web
rm -rf "$out/$name"; mkdir -p "$out/$name"
if [ "${1:-}" = --here ]; then blood build peebee.main -o "$out/$name/peebee"; else
  docker build -q --network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY -t peebee-build - <<DOCKER
FROM debian:12-slim
RUN apt-get update -qq && apt-get install -y -qq clang-16 lld-16 lld git ca-certificates >/dev/null
DOCKER
  # A proxy and its certificate, if this computer needs them. The packages are pinned by their hashes.
  set -- -e HTTPS_PROXY -e HTTP_PROXY
  if [ -n "${SSL_CERT_FILE:-}" ]; then set -- "$@" -v "$SSL_CERT_FILE:/ca.crt:ro" -e SSL_CERT_FILE=/ca.crt -e GIT_SSL_CAINFO=/ca.crt; fi
  # Build only what is committed. Keep the compiler's files inside the container:
  # they belong to its user, so the host may not be able to remove them.
  git archive HEAD | docker run --rm -i --network host -v "$HOME/.blood:/root/.blood:ro" -v "$out/$name:/out" -w /src -e BLOOD_CC=clang-16 "$@" peebee-build \
    sh -c 'tar xf - && PATH=/root/.blood/bin:$PATH && blood pkg fetch && blood build peebee.main -o /out/peebee'
fi
cp -R "$out/web" LICENSE VERSION packaging/install.sh packaging/peebee.service "$out/$name/"
# Include the examples linked from the guides, without picking up anyone's local settings.
git archive HEAD docs | tar xf - -C "$out/$name"
[ "$("$out/$name/peebee" --version)" = "peebee $version" ] || { echo "archive: the program doesn't say that it is $version" >&2; exit 1; }
# The same files give the same archive.
when="$(git log -1 --format=%ct)"
tar -C "$out" --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$when" -I 'gzip -9n' -cf "$out/$name.tar.gz.part" "$name"
mv "$out/$name.tar.gz.part" "$out/$name.tar.gz"
(cd "$out" && sha256sum "$name.tar.gz" | tee "$name.tar.gz.sha256")
