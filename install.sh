#!/bin/sh
# Standalone Debian installer. Also shipped as /usr/bin/brmcp.
set -eu
die() { echo "brmcp: $*" >&2; exit 1; }
usage() {
  cat <<'HELP'
Usage: brmcp install | upgrade [--stable | --prerelease | --deb PATH]
       brmcp channel [stable | prerelease]
       brmcp uninstall
The channel defaults to stable. --stable and --prerelease save the channel
after a successful install or upgrade. Use --deb only for a
trusted local package. Uninstall keeps settings, accounts and application data.
From a source checkout only: ./install.sh install | upgrade | uninstall --source
HELP
}
pkg=browserrenderer-mcp
checkout=$(dirname "$(readlink -f "$0")")
if [ "$#" = 0 ]; then
  # Preserve the original checkout installer.
  if [ "${0##*/}" = install.sh ] && [ -f "$checkout/packaging/install-source.sh" ]; then
    set -- install --source
  else
    usage
    exit 0
  fi
fi
action=$1
shift
case "$action" in
  -h|--help|help) usage; exit 0 ;;
  install|upgrade|uninstall|channel) ;;
  *) usage >&2; exit 2 ;;
esac
[ "$(id -u)" = 0 ] || die 'Run as root.'
if [ "$#" = 1 ] && [ "$1" = --source ]; then
  [ "$action" != channel ] || die "Channels require a Debian installation."
  [ "${0##*/}" = install.sh ] || die 'Use ./install.sh from a trusted source checkout.'
  cd "$checkout"
  exec sh packaging/install-source.sh "$action"
fi

current=$(dpkg-query -W -f='${db:Status-Status} ${Version}' "$pkg" 2>/dev/null || :)
case "$current" in
  installed\ *) current=${current#* } ;;
  ""|config-files\ *|not-installed\ *) current= ;;
  *) die 'Incomplete package state. Check dpkg --audit first.' ;;
esac
if [ -z "$current" ]; then
  [ ! -e "/opt/$pkg/package.json" ] || die 'Source installation detected. Use ./install.sh with --source.'
  [ "$action" = install ] || die "$pkg is not installed. Use install first."
fi
if [ "$action" = uninstall ]; then
  [ "$#" = 0 ] || die 'Unexpected uninstall option.'
  exec apt-get remove "$pkg"
fi

# Only the root CLI writes this file. Service settings never control updates.
state_dir=/etc/browserrenderer-mcp
channel_file="$state_dir/update-channel"
check_channel() {
  case "$1" in stable|prerelease) ;; *) die 'Expected stable or prerelease.' ;; esac
}
read_channel() {
  channel=stable
  if [ -f "$channel_file" ]; then
    channel=$(cat "$channel_file")
    check_channel "$channel"
  fi
}
save_channel() {
  check_channel "$1"
  staged=$(mktemp "$state_dir/.update-channel.XXXXXXXX")
  if ! printf '%s\n' "$1" > "$staged" || ! mv -fT "$staged" "$channel_file"; then
    rm -f "$staged"
    die 'Could not save the update channel.'
  fi
}
if [ "$action" = channel ]; then
  case "$#" in
    0) read_channel ;;
    1) channel=$1; save_channel "$channel" ;;
    *) die 'Usage: brmcp channel [stable | prerelease]' ;;
  esac
  echo "$channel"
  exit 0
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
file="$tmp/$pkg.deb"
expected=
remember=
if [ "$#" = 2 ] && [ "$1" = --deb ]; then
  [ -f "$2" ] || die 'Provide the path to a trusted .deb file.'
  cp -- "$2" "$file"
else
  if [ "$#" = 0 ]; then read_channel
  elif [ "$#" = 1 ] && { [ "$1" = --prerelease ] || [ "$1" = --stable ]; }; then
    channel=${1#--}
    remember=$channel
  else usage >&2; exit 2
  fi
  command -v node >/dev/null || die 'Install Node.js 18+ first or use --deb PATH.'
  expected=$(node --input-type=module - "$channel" "$file" <<'NODE'
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const [, , channel, file] = process.argv;
const repo = 'Leander-Andersen/browserrenderer-mcp';
const pre = channel === 'prerelease';
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${url}`);
  return response;
}
const endpoint = 'https://api.github.com/repos/' + repo + '/releases';
const data = await (await download(endpoint + (pre ? '?per_page=100' : '/latest'))).json();
// A slower build may publish after a newer one. Compare numeric version parts.
const release = pre ? data
  .filter(r => !r.draft && r.prerelease && /^v\d+\.\d+\.\d+-pr\.\d+$/.test(r.tag_name))
  .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))[0] : data;
if (!release || release.draft || release.prerelease !== pre || (!pre && !/^v\d+\.\d+\.\d+$/.test(release.tag_name))) {
  throw new Error('No matching published ' + channel + ' release');
}
const version = release.tag_name.slice(1).replace('-', '~');
const assets = release.assets.filter(a => /^browserrenderer-mcp_[\w.~+-]+_all\.deb$/.test(a.name));
if (assets.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(assets[0].digest)) {
  throw new Error('Expected one Debian package with a SHA-256 digest on ' + release.tag_name);
}
const asset = assets[0];
const url = 'https://github.com/' + repo + '/releases/download/' + release.tag_name + '/' + asset.name;
const bytes = new Uint8Array(await (await download(url)).arrayBuffer());
if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== asset.digest) {
  throw new Error('SHA-256 mismatch for ' + asset.name);
}
writeFileSync(file, bytes);
console.log(version);
NODE
  )
fi

[ "$(dpkg-deb -f "$file" Package)" = "$pkg" ] || die 'Unexpected package name.'
[ "$(dpkg-deb -f "$file" Architecture)" = all ] || die 'Unexpected architecture.'
version=$(dpkg-deb -f "$file" Version)
[ -n "$version" ] || die 'Missing package version.'
[ -z "$expected" ] || [ "$version" = "$expected" ] || die 'Package version differs from the release tag.'
if [ -n "$current" ]; then
  if dpkg --compare-versions "$version" eq "$current"; then
    if [ -n "$remember" ]; then save_channel "$remember"; fi
    echo "$pkg $current is already installed."
    exit 0
  fi
  dpkg --compare-versions "$version" gt "$current" || die "Refusing downgrade from $current to $version."
fi
# Let apt's sandbox read the verified public asset. Keep private local copies private.
if [ -n "$expected" ]; then chmod 0644 "$file"; chmod 0711 "$tmp"; fi
echo "Installing $pkg $version"
apt-get -o Dpkg::Options::=--force-confold --no-remove install "$file"
if [ -n "$remember" ]; then save_channel "$remember"; fi
