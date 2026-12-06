#!/usr/bin/env sh
# Copyright 2026 ADeeds
# SPDX-License-Identifier: Apache-2.0
# Render 80x80 and 144x144 white-background PNG icons for the Pebble App Store.
set -eu

mkdir -p build

if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -w 144 -h 144 -b white src/icon.svg -o build/icon-large.png
  rsvg-convert -w 80 -h 80 -b white src/icon.svg -o build/icon-small.png
elif command -v convert >/dev/null 2>&1; then
  convert -density 384 -background white src/icon.svg -resize 144x144 -extent 144x144 -gravity center -flatten -depth 8 PNG24:build/icon-large.png
  convert -density 384 -background white src/icon.svg -resize 80x80 -extent 80x80 -gravity center -flatten -depth 8 PNG24:build/icon-small.png
else
  echo "error: install rsvg-convert (librsvg2-bin) or ImageMagick convert to render icons" >&2
  exit 1
fi

echo "rendered build/icon-large.png (144x144) and build/icon-small.png (80x80)"
