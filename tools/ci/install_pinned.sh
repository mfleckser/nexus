#!/usr/bin/env bash
# Install a requirements file, failing if anything it needs isn't pinned to an exact version.
set -euo pipefail
file="$1"

fix="Python packages must all be pinned, indirect ones too: see README, \"Python dependencies\"."
pin='[[:space:]]*[A-Za-z0-9._-]+[[:space:]]*(\[[^]]*\])?[[:space:]]*==[[:space:]]*[A-Za-z0-9.!+_-]+[[:space:]]*([;#].*)?$'
if grep -nEv "^([[:space:]]*(#|\$|-r )|$pin)" "$file"; then
  echo "::error::The lines above have no exact version (name==1.2.3). $fix"
  exit 1
fi
# The files it includes come first, so each has to pin all it needs by itself (the Pi installs
# requirements.txt without the dev packages).
for included in $(sed -nE 's/^[[:space:]]*-r +([^ #]+).*/\1/p' "$file"); do
  "$0" "$(dirname "$file")/$included"
done
pip install --no-deps -r "$file"
# Again with dependencies but no package index: finds only what's installed already.
if ! pip install --no-index --quiet -r "$file"; then
  echo "::error::$file doesn't pin the package named above, or pins a version that doesn't fit. $fix"
  exit 1
fi
