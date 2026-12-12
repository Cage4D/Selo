#!/bin/sh
# Regenerate the artwork offline. Requires a C++17 compiler, pkg-config and libwebp.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if [ "$(uname -s)" = Darwin ] && [ -z "${SDKROOT:-}" ]; then
  SDKROOT=$(xcrun --sdk macosx --show-sdk-path)
  export SDKROOT
fi
${CXX:-c++} -std=c++17 -O3 -pthread -Wall -Wextra art/render.cpp $(pkg-config --cflags --libs libwebp) -o "$tmp/render"
for scene in call put; do
  "$tmp/render" "$scene" "$tmp/$scene.webp" 1024 3
  "$tmp/render" "$scene" "$tmp/$scene-small.webp" 320 3
done
"$tmp/render" prism "$tmp/prism.webp" 700 2
"$tmp/render" strands "$tmp/strands.webp" 900 2
"$tmp/render" vortex "$tmp/vortex.webp" 880 2
mv "$tmp"/*.webp public/art/
