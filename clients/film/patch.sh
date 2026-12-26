#!/bin/sh
# Puts our changes into Blood's ui, which tools/setup.sh fetched: `ui.patch` hooks in `screen.inc`. Does nothing
# if they are there already, and takes back an older version of them first.
set -e
cd "$(dirname "$0")/../.."
new=clients/film/ui.patch old=clients/pkg/.patch
cmp -s $new $old && exit 0
if [ -f $old ]; then git apply -R --whitespace=nowarn --directory=clients/pkg/ui $old; rm $old; fi
git apply --whitespace=nowarn --directory=clients/pkg/ui $new
cp $new $old
