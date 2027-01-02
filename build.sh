#!/bin/sh
# Reproducible build of dist/browserrenderer-mcp_<ver>_all.deb
set -eu
cd "$(dirname "$0")"
ROOT=$(pwd)
# package.json uses semver (0.2.0-rc.1); Debian needs "~" so a pre-release sorts before the release (0.2.0~rc.1 < 0.2.0).
VERSION=$(node -p "require('./package.json').version" | sed 's/-/~/')
DEB="dist/browserrenderer-mcp_${VERSION}_all.deb"

if SDE=$(git log -1 --format=%ct 2>/dev/null) && [ -n "$SDE" ]; then :; else SDE=1767225600; fi
export SOURCE_DATE_EPOCH="$SDE"
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

STAGE="$ROOT/staging"
rm -rf "$STAGE"
mkdir -p "$STAGE/opt/browserrenderer-mcp/bin" "$STAGE/opt/browserrenderer-mcp/gateway/ui" "$STAGE/etc/browserrenderer-mcp" \
  "$STAGE/lib/systemd/system" "$STAGE/DEBIAN" "$STAGE/usr/share/doc/browserrenderer-mcp"

APP="$STAGE/opt/browserrenderer-mcp"
cp package.json package-lock.json "$APP/"
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
# Only stamp the packaged copy. Source archives may have no Git metadata.
if [ "$(git rev-parse --show-toplevel 2>/dev/null)" = "$ROOT" ]; then
  revision=$(git rev-parse --verify HEAD)
  (cd "$APP" && npm pkg set gitHead="$revision")
fi
cp packaging/bin/brmcp-events packaging/bin/start.sh packaging/bin/install-bundled-chromium packaging/bin/identity.mjs packaging/bin/identity-lib.mjs "$APP/bin/"
cp gateway/*.mjs gateway/categories.json "$APP/gateway/"
cp gateway/ui/* "$APP/gateway/ui/"
mkdir -p "$STAGE/usr/bin"
ln -s /opt/browserrenderer-mcp/bin/brmcp-events "$STAGE/usr/bin/brmcp-events"
cp packaging/etc/browserrenderer-mcp.env packaging/etc/notify.env "$STAGE/etc/browserrenderer-mcp/"
cp packaging/systemd/browserrenderer-mcp.service packaging/systemd/browserrenderer-gateway.service "$STAGE/lib/systemd/system/"
cp install.sh "$STAGE/usr/bin/brmcp"
DOC="$STAGE/usr/share/doc/browserrenderer-mcp"
cp README.md INSTALL.md ROADMAP.md LICENSE packaging/etc/identity.example.json "$DOC/"
ln -s LICENSE "$DOC/copyright"
mkdir -p "$DOC/releases"
cp releases/*.md "$DOC/releases/"
# Always-current copy of the settings reference (the /etc one is a conffile and keeps admin edits on upgrade).
cp packaging/etc/browserrenderer-mcp.env "$STAGE/usr/share/doc/browserrenderer-mcp/browserrenderer-mcp.env.default"
sed "s/@VERSION@/$VERSION/" packaging/debian/control > "$STAGE/DEBIAN/control"
cp packaging/debian/conffiles packaging/debian/postinst packaging/debian/prerm packaging/debian/postrm "$STAGE/DEBIAN/"

# Native module check: package is Architecture: all.
if find "$APP/node_modules" -name '*.node' -o -name binding.gyp | grep -q .; then
  echo "native modules found; Architecture must not be 'all'" >&2; exit 1
fi

# Normalise: drop npm's cache/metadata that varies, fix modes and mtimes.
rm -f "$APP/node_modules/.package-lock.json"
find "$STAGE" -type d -exec chmod 0755 {} +
find "$STAGE" -type f -exec chmod 0644 {} +
chmod 0755 "$STAGE/usr/bin/brmcp" "$APP/bin/brmcp-events" "$APP/bin/start.sh" "$APP/bin/install-bundled-chromium" "$APP/bin/identity.mjs" \
  "$STAGE/DEBIAN/postinst" "$STAGE/DEBIAN/prerm" "$STAGE/DEBIAN/postrm"
chmod 0640 "$STAGE/etc/browserrenderer-mcp/notify.env"
for f in "$APP"/node_modules/.bin/*; do [ -e "$f" ] && chmod 0755 "$f" || true; done
find "$STAGE" -exec touch -h -d "@$SDE" {} +

mkdir -p dist
rm -f "$DEB"
fakeroot dpkg-deb --build --root-owner-group -Zxz "$STAGE" "$DEB"
sha256sum "$DEB"
