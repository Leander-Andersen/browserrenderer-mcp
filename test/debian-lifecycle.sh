#!/bin/bash
# Only for the disposable Debian container in the release workflow.
set -euo pipefail
test -f /.dockerenv
cd /new
sha256sum -c SHA256SUMS
pkg=browserrenderer-mcp
file="/new/${pkg}_${VERSION}_all.deb"
version=${VERSION/-/\~}
test "$(dpkg-deb -f "$file" Version)" = "$version"
export DEBIAN_FRONTEND=noninteractive
echo 'APT::Get::Assume-Yes "true";' > /etc/apt/apt.conf.d/99-test
apt-get update
apt-get install --no-install-recommends /old/*.deb
test "$(dpkg-query -W -f='${Version}' "$pkg")" = 0.10.0
conf=/etc/$pkg/browserrenderer-mcp.env
data=/var/lib/browserrenderer-gateway/test-record
echo '# local setting' >> "$conf"
echo saved > "$data"
sh install.sh upgrade --deb "$file"
test "$(dpkg-query -W -f='${Version}' "$pkg")" = "$version"
test "$(node -p "require('/opt/$pkg/package.json').version")" = "$VERSION"
[[ "$(node -p "require('/opt/$pkg/package.json').gitHead")" =~ ^[a-f0-9]{40}$ ]]
brmcp upgrade --deb "$file" | grep 'already installed'
test "$(brmcp channel)" = stable
brmcp channel prerelease
test "$(brmcp channel)" = prerelease
test "$(cat /etc/$pkg/previous-version)" = 0.10.0
if brmcp rollback --deb /old/*.deb </dev/null; then
  echo 'Rollback accepted without confirmation' >&2
  exit 1
fi
test "$(dpkg-query -W -f='${Version}' "$pkg")" = "$version"
printf 'yes\n' | brmcp rollback --deb /old/*.deb
test "$(dpkg-query -W -f='${Version}' "$pkg")" = 0.10.0
test ! -e /usr/bin/brmcp
grep -Fx '# local setting' "$conf"
grep -Fx saved "$data"
# Recover using the standalone installer because 0.10.0 predates the CLI.
sh install.sh upgrade --deb "$file"
test "$(dpkg-query -W -f='${Version}' "$pkg")" = "$version"
test "$(brmcp channel)" = prerelease
brmcp uninstall
test "$(cat /etc/$pkg/update-channel)" = prerelease
test ! -e /usr/bin/brmcp
grep -Fx '# local setting' "$conf"
grep -Fx saved "$data"
apt-get purge "$pkg"
test ! -e /etc/$pkg/previous-version
sh install.sh install --deb "$file"
brmcp --help
test "$(brmcp channel)" = stable
test -r "/opt/$pkg/gateway/categories.json"
test -x "/opt/$pkg/bin/start.sh"
grep -Fx '# PolyForm Noncommercial License 1.0.0' "/usr/share/doc/$pkg/copyright"
test -s "/opt/$pkg/gateway/ui/zxing.LICENSE.txt"
brmcp uninstall
