# Install, upgrade and remove

Run these commands as root. In a root shell, omit `sudo`.

## Existing server on 0.10.0

Check the installation method first.

    dpkg-query -W -f='${Status} ${Version}\n' browserrenderer-mcp

If this prints `install ok installed`, take a guest snapshot or back up
`/etc/browserrenderer-mcp`, `/var/lib/browserrenderer-mcp` and
`/var/lib/browserrenderer-gateway` privately. Upgrades restart both services.
If the package is absent and the server was installed from a checkout, see
[Source installations](#source-installations).

Version 0.10.0 has no management command. To upgrade today, copy a trusted newer
Debian package to the host, check its SHA-256 against the release, then run
the following from its directory. Substitute the actual filename.

    sha256sum ./browserrenderer-mcp_0.10.1_all.deb
    sudo apt-get -o Dpkg::Options::=--force-confold --no-remove install ./browserrenderer-mcp_0.10.1_all.deb

Alternatively, use the reviewed `install.sh` from the newer checkout on the
host. The file works on its own for Debian packages.

    sudo sh ./install.sh upgrade
    sudo sh ./install.sh upgrade --prerelease
    sudo sh ./install.sh upgrade --deb ./browserrenderer-mcp_0.10.1~pr.1_all.deb

Choose **one** command. A package built with this installer adds `/usr/bin/brmcp`.
For removal on older versions, use `sudo apt-get remove browserrenderer-mcp`.

## Debian packages

On Debian 13 with systemd, install Node.js 18 or newer and CA certificates
for GitHub downloads. Use a reviewed copy of this repository's `install.sh`.

    sudo apt-get update
    sudo apt-get install nodejs ca-certificates
    sudo sh ./install.sh install

The initial install also accepts `--prerelease` or `--deb PATH`. Apt resolves
dependencies. Set `BRMCP_HOSTNAME` in `/etc/browserrenderer-mcp/browserrenderer-mcp.env`
before starting a fresh installation.

    sudo systemctl restart browserrenderer-mcp browserrenderer-gateway
    systemctl is-active browserrenderer-mcp browserrenderer-gateway

### Update channels

Check or change the channel without installing anything. Existing installations
start on stable until a channel is saved. If upgrading with an older CLI,
run `sudo brmcp upgrade --prerelease` once to get the new CLI, then select
prerelease with the new command.

    sudo brmcp channel
    sudo brmcp channel prerelease
    sudo brmcp upgrade
    sudo brmcp channel stable

The root CLI stores the selection in `/etc/browserrenderer-mcp/update-channel`.
An ordinary uninstall keeps it. Purging the package removes it.

### Package commands

    sudo brmcp upgrade
    sudo brmcp upgrade --prerelease
    sudo brmcp upgrade --stable
    sudo brmcp upgrade --deb ./browserrenderer-mcp_0.10.1_all.deb
    sudo brmcp uninstall

- Install and upgrade follow the saved channel. An explicit `--stable` or
  `--prerelease` saves the choice only on success, including when already
  up to date. Offline packages leave the choice alone. Stable uses GitHub’s
  latest stable release. Prerelease selects the highest `vX.Y.Z-pr.N`
  version among the 100 most recent published releases.
- Automatic downloads require one matching `.deb` asset with a GitHub SHA-256
  digest on the selected release. Source archives and test artifacts alone
  cannot be installed this way. The command checks the digest, package name,
  architecture and version. A local `--deb` file bypasses GitHub entirely.
  Verify its origin and checksum yourself before granting it root access.
- Normal upgrades skip equal versions and refuse downgrades. Debian orders
  `0.10.0 < 0.10.1~pr.1 < 0.10.1`. Select stable before upgrading to the next stable version.
- Upgrades preserve modified settings. Compare them with
  `/usr/share/doc/browserrenderer-mcp/browserrenderer-mcp.env.default` for
  new options. Check both services with `systemctl is-active` after upgrading.
  For startup failures, use `sudo journalctl -u browserrenderer-mcp -u browserrenderer-gateway -n 50`.
- Uninstall removes the package and CLI while retaining settings, service
  accounts and persistent data. Debian purge deletes the data directories.

### Roll back a Debian package

Take a snapshot first. Rollback installs older code and restarts the services.
It does **not** reverse changes to stored data. Save a reviewed copy of
`install.sh` outside the installation before going back. Older releases can
lack the web interface or the `brmcp` command.

| Command | Target | Channel after success |
| --- | --- | --- |
| `sudo brmcp rollback` | Version recorded during the last upgrade | Unchanged |
| `sudo brmcp rollback v0.10.1-pr.7` | Exact GitHub release tag | Unchanged |
| `sudo brmcp rollback --deb ./older.deb` | Trusted local package | Unchanged |
| `sudo brmcp rollback --stable` | Latest stable release | Stable |

Check both version numbers at the prompt and type `yes` to proceed.
A blank response or any other answer cancels the operation. Rollback only
accepts older versions. For an equal or newer stable release, run
`sudo brmcp upgrade --stable`.

The last upgrade records a version number in
`/etc/browserrenderer-mcp/previous-version`, not a copy of the package.
On a fresh install or if that version has no downloadable release, specify
a tag or a trusted local file. Exact versions also accept the Debian spelling
such as `0.10.1~pr.7`. A subsequent upgrade follows the selected channel and
may reinstall the version you just left.

To recover on a release without the CLI, use the saved installer, for example
`sudo sh ./install.sh upgrade --prerelease`. Verify both services with
`systemctl is-active browserrenderer-mcp browserrenderer-gateway`.

## Source installations

Use a trusted checkout of the desired version, with Node.js, npm, Chromium
and systemd installed. Keep the checkout outside `/opt/browserrenderer-mcp`.
Use the matching command for each operation.

    sudo sh ./install.sh install --source
    sudo sh ./install.sh upgrade --source
    sudo sh ./install.sh uninstall --source

The original no-argument checkout installer still runs a source install.
An upgrade prepares dependencies before stopping either service. Upgrades
and removal save the old application tree and service files in the printed
root-only directory under `/opt`. Review any customizations there. Configuration,
service accounts and persistent data remain in place. Restore from the guest
snapshot if necessary. Use this checkout procedure consistently to avoid
mixing source files and Debian-managed files.
