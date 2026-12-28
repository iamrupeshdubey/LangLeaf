#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DIST="$ROOT/dist"

echo "==> Building LangLeaf core..."
rm -rf "$DIST"
mkdir -p "$DIST/bergamot" "$DIST/icons"
wasm-pack build --target web --release --out-dir "$DIST/pkg" "$ROOT"

echo "==> Copying extension files..."
cp -R "$ROOT"/extension/* "$DIST/"
cp "$ROOT"/vendor/bergamot/* "$DIST/bergamot/"
rm -f "$DIST/pkg/.gitignore" "$DIST/pkg/package.json" "$DIST/pkg/README.md"

echo "==> Creating zip package..."
ZIP="$ROOT/langleaf.zip"
rm -f "$ZIP"
(cd "$DIST" && zip -qr "$ZIP" .)

echo "==> Packing CRX3..."
node "$ROOT/pack-crx.mjs"

echo "==> Build complete:"
ls -lh "$ZIP" "$ROOT/langleaf.crx" "$DIST/pkg"
