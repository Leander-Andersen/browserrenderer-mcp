#!/bin/sh
# Source checkout only. Called by install.sh from the project root.
# Run as root from a checkout. Requires: node >= 18, npm, a chromium, systemd.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "Run as root." >&2; exit 1; }
if command -v dpkg-query >/dev/null && dpkg-query -W browserrenderer-mcp >/dev/null 2>&1; then
  echo 'This installation is managed by dpkg. Omit --source.' >&2
  exit 1
fi

APP=/opt/browserrenderer-mcp
ETC=/etc/browserrenderer-mcp
D=/var/lib/browserrenderer-mcp
G=/var/lib/browserrenderer-gateway

UNITS=/etc/systemd/system
backend=browserrenderer-mcp.service
gateway=browserrenderer-gateway.service
for target in "$APP" "$UNITS/$backend" "$UNITS/$gateway"; do
  if [ -L "$target" ]; then
    echo "Refusing to replace a symbolic link at $target." >&2
    exit 1
  fi
done
if [ -e "$APP" ]; then
  if [ ! -f "$APP/bin/start.sh" ] || [ ! -f "$APP/gateway/server.mjs" ] ||
     [ ! -f "$UNITS/$backend" ] || [ ! -f "$UNITS/$gateway" ]; then
    echo "Unrecognised source installation. Inspect $APP and $UNITS." >&2
    exit 1
  fi
elif [ "$1" != install ] || [ -e "$UNITS/$backend" ] || [ -e "$UNITS/$gateway" ]; then
  echo 'No matching source installation.' >&2
  exit 1
fi

case "$1" in
  install|upgrade)
    command -v node >/dev/null || { echo "node (>=18) is required." >&2; exit 1; }
    command -v npm >/dev/null || { echo "npm is required." >&2; exit 1; }
    # Prepare everything before stopping a running instance.
    stage=$(mktemp -d /opt/.brmcp-stage.XXXXXXXX)
    trap 'rm -rf "$stage"' EXIT
    mkdir -p "$stage/bin" "$stage/gateway/ui" "$ETC"
    cp package.json package-lock.json LICENSE "$stage/"
    (cd "$stage" && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
    install -m 0644 gateway/*.mjs gateway/categories.json "$stage/gateway/"
    install -m 0644 gateway/ui/* "$stage/gateway/ui/"
    install -m 0755 packaging/bin/start.sh packaging/bin/install-bundled-chromium packaging/bin/identity.mjs "$stage/bin/"
    install -m 0644 packaging/bin/identity-lib.mjs "$stage/bin/"
    chmod 0755 "$stage"
    ;;
  uninstall) ;;
  *) exit 2 ;;
esac
if [ -e "$APP" ]; then
  backup=$(mktemp -d /opt/.brmcp-backup.XXXXXXXX)
  echo "Saving previous installation to $backup"
  cp -a "$UNITS/$backend" "$UNITS/$gateway" "$backup/"
  systemctl stop "$gateway" "$backend"
  if [ "$1" = uninstall ]; then
    systemctl disable "$gateway" "$backend"
    rm "$UNITS/$backend" "$UNITS/$gateway"
    systemctl daemon-reload
  fi
  mv "$APP" "$backup/app"
fi
if [ "$1" = uninstall ]; then exit 0; fi
mv "$stage" "$APP"
trap - EXIT
[ -e "$ETC/browserrenderer-mcp.env" ] || install -m 0644 packaging/etc/browserrenderer-mcp.env "$ETC/"
[ -e "$ETC/notify.env" ] || install -m 0640 packaging/etc/notify.env "$ETC/"
install -m 0644 packaging/systemd/browserrenderer-mcp.service packaging/systemd/browserrenderer-gateway.service /etc/systemd/system/

getent group browserrenderer >/dev/null || groupadd --system browserrenderer
getent passwd browserrenderer >/dev/null || \
  useradd --system --gid browserrenderer --home-dir "$D" --no-create-home \
    --shell /usr/sbin/nologin browserrenderer
getent group brgateway >/dev/null || groupadd --system brgateway
getent passwd brgateway >/dev/null || \
  useradd --system --gid brgateway --home-dir "$G" --no-create-home \
    --shell /usr/sbin/nologin brgateway
mkdir -p "$G"
chown brgateway:brgateway "$G"
chmod 0750 "$G"
# SMTP credentials: readable by the gateway user only (not by browserrenderer).
chown root:brgateway "$ETC/notify.env"
chmod 0640 "$ETC/notify.env"
mkdir -p "$D/output" "$D/profile"
chown browserrenderer:browserrenderer "$D" "$D/output" "$D/profile"
chmod 0750 "$D" "$D/output" "$D/profile"

systemctl daemon-reload
systemctl enable browserrenderer-mcp.service browserrenderer-gateway.service
host=$(sed -n 's/^BRMCP_HOSTNAME=//p' "$ETC/browserrenderer-mcp.env" | tail -n 1 | tr -d ' "'"'")
if [ -z "$host" ]; then
  echo "BRMCP_HOSTNAME is not set. Edit $ETC/browserrenderer-mcp.env, then:" >&2
  echo "  systemctl restart browserrenderer-mcp browserrenderer-gateway" >&2
else
  systemctl restart browserrenderer-mcp.service
  systemctl restart browserrenderer-gateway.service
fi
echo "Note: install a browser yourself (e.g. apt install chromium fonts-liberation) or run $APP/bin/install-bundled-chromium."
