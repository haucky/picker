#!/bin/sh
# Holt pdf.js (Mozilla, Apache-2.0) in der Version aus package.json für die Folien-Ansicht (features/slides.js).
# .mjs heißt hier .js, damit jeder Webserver den richtigen Typ schickt.
set -e
cd "$(dirname "$0")"
npm install --no-audit --no-fund --ignore-scripts
P=node_modules/pdfjs-dist
cp $P/build/pdf.min.mjs pdf.js
cp $P/build/pdf.worker.min.mjs pdf.worker.js
cp $P/LICENSE LICENSE
rm -rf cmaps standard_fonts iccs wasm
cp -R $P/cmaps $P/standard_fonts $P/iccs .
mkdir wasm
cp $P/wasm/jbig2.wasm $P/wasm/openjpeg.wasm $P/wasm/qcms_bg.wasm $P/wasm/LICENSE_* wasm/
