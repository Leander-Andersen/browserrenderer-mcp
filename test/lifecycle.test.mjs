import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pkg = 'browserrenderer-mcp';
const repo = 'Leander-Andersen/' + pkg;
const digest = 'sha256:' + createHash('sha256').update('test package').digest('hex');
function release(tag, prerelease, checksum = digest) {
  return { tag_name: tag, prerelease, assets: [{ name: pkg + '_release_all.deb', digest: checksum }] };
}

// Limit PATH to the exact commands under test. Never run the host's apt or touch its package database.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'brmcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Redirect only the root-owned state directory into this test's private tree.
  const installer = join(dir, 'install.sh');
  const source = readFileSync('install.sh', 'utf8');
  assert.match(source, /^state_dir=\/etc\/browserrenderer-mcp$/m);
  writeFileSync(installer, source.replace('state_dir=/etc/browserrenderer-mcp', 'state_dir="$TMPDIR"'));
  symlinkSync(join(process.cwd(), 'packaging'), join(dir, 'packaging'));
  const script = (name, body) => writeFileSync(join(dir, name), '#!/bin/sh\n' + body, { mode: 0o755 });
  for (const cmd of ['cp', 'rm', 'mv', 'chmod', 'cat', 'mktemp', 'dirname', 'dpkg', 'sh', 'readlink']) symlinkSync('/usr/bin/' + cmd, join(dir, cmd));
  symlinkSync(process.execPath, join(dir, 'node'));
  script('id', 'echo 0');
  script('dpkg-query', 'echo "$CURRENT"');
  script('dpkg-deb', `
    [ -s "$2" ] || exit 1
    case "$3" in
      Package) echo "$PACKAGE" ;;
      Version) echo "$VERSION" ;;
      Architecture) echo all ;;
    esac`);
  script('apt-get', 'echo "apt-get $*"; exit "$APT_EXIT"');
  const mock = join(dir, 'fetch.mjs');
  writeFileSync(mock, `
    import { appendFileSync } from 'node:fs';
    globalThis.fetch = async url => {
      appendFileSync(process.env.LOG, url + '\\n');
      if (url.startsWith('https://api.github.com/')) return Response.json(JSON.parse(process.env.RELEASES));
      return new Response('test package');
    };
  `);
  const deb = join(dir, 'local package.deb');
  writeFileSync(deb, 'test package');
  function run(args, overrides = {}, status = 0, input = '') {
    const log = join(dir, 'requests');
    writeFileSync(log, '');
    const result = spawnSync('/bin/sh', [installer, ...args], {
      encoding: 'utf8', timeout: 15000,
      ...(input ? { input } : { stdio: ['ignore', 'pipe', 'pipe'] }),
      env: {
        PATH: dir, LOG: log, TMPDIR: dir, NODE_OPTIONS: '--import=' + mock, PACKAGE: pkg, VERSION: '0.10.1',
        CURRENT: 'installed 0.10.0', APT_EXIT: '0', RELEASES: JSON.stringify(release('v0.10.1', false)),
        ...overrides
      }
    });
    const output = result.stdout + result.stderr + readFileSync(log, 'utf8');
    assert.equal(result.status, status, output);
    if (status && !overrides.APT_EXIT) assert.doesNotMatch(output, /apt-get /);
    return output;
  }
  return { run, deb, dir };
}

test('stable by default, installs a verified package and keeps local settings', t => {
  const { run } = fixture(t);
  const output = run(['install'], { CURRENT: '' });
  assert.ok(output.includes('https://api.github.com/repos/' + repo + '/releases/latest'));
  assert.ok(output.includes('https://github.com/' + repo + '/releases/download/v0.10.1/'));
  assert.match(output, /apt-get -o Dpkg::Options::=--force-confold --no-remove install .*\.deb/);
});

test('prerelease opt-in and Debian ordering across a stable release', t => {
  const { run } = fixture(t);
  const releases = [release('v0.10.1', false), release('v0.10.1-pr.2', true), release('v0.10.1-pr.11', true)];
  const options = { RELEASES: JSON.stringify(releases), VERSION: '0.10.1~pr.11' };
  const args = ['upgrade', '--prerelease'];
  assert.match(run(args, options), /releases\/download\/v0\.10\.1-pr\.11\//);
  assert.match(run(args, { ...options, CURRENT: 'installed 0.10.1' }, 1), /Refusing downgrade/);
  assert.match(run(['upgrade', '--stable'], { CURRENT: 'installed 0.10.1~pr.2' }), /apt-get /);
});

test('reject unverified, mislabeled and wrong-channel remote packages before apt', t => {
  const { run } = fixture(t);
  for (const checksum of [null, 'sha256:' + '0'.repeat(64)]) {
    assert.match(run(['upgrade'], { RELEASES: JSON.stringify(release('v0.10.1', false, checksum)) }, 1), /SHA-256/);
  }
  assert.match(run(['upgrade'], { VERSION: '0.10.2' }, 1), /differs/);
  assert.match(run(['upgrade'], { RELEASES: JSON.stringify(release('v0.10.1-pr.2', true)) }, 1), /No matching/);
});

test('trusted local files, repeated upgrades, wrong packages, failed apt and uninstall', t => {
  const { run, deb } = fixture(t);
  const args = ['upgrade', '--deb', deb];
  const result = run(args);
  assert.match(result, /apt-get /);
  assert.doesNotMatch(result, /github/);
  assert.match(run(args, { VERSION: '0.10.0' }), /already installed/);
  assert.match(run(args, { PACKAGE: 'wrong' }, 1), /Unexpected package/);
  assert.match(run(args, { CURRENT: '' }, 1), /not installed/);
  run(args, { APT_EXIT: '77' }, 77);
  assert.equal(run(['uninstall']), 'apt-get remove browserrenderer-mcp\n');
  run(['uninstall', '--purge'], {}, 1);
  assert.match(run(['upgrade', '--source'], {}, 1), /managed by dpkg/);
});

test('check syntax of both installers and package builder', () => {
  for (const path of ['install.sh', 'packaging/install-source.sh', 'build.sh']) {
    const result = spawnSync('/bin/sh', ['-n', path]);
    assert.equal(result.status, 0, result.stderr.toString());
  }
});

test('channel selection survives separate invocations, explicit switches and offline installs', t => {
  const { run, deb } = fixture(t);
  assert.equal(run(['channel']).trim(), 'stable');
  assert.equal(run(['channel', 'prerelease']).trim(), 'prerelease');
  const options = { RELEASES: JSON.stringify([release('v0.10.1-pr.11', true)]), VERSION: '0.10.1~pr.11' };
  assert.match(run(['upgrade'], options), /releases\/download\/v0.10.1-pr.11/);
  run(['upgrade', '--deb', deb]);
  assert.equal(run(['channel']).trim(), 'prerelease');
  run(['upgrade', '--stable'], { APT_EXIT: '77' }, 77);
  assert.equal(run(['channel']).trim(), 'prerelease');
  run(['channel', 'nightly'], {}, 1);
  assert.equal(run(['channel']).trim(), 'prerelease');
  run(['upgrade', '--stable']);
  assert.equal(run(['channel']).trim(), 'stable');
  run(['upgrade', '--prerelease'], { ...options, CURRENT: 'installed 0.10.1~pr.11' });
  assert.equal(run(['channel']).trim(), 'prerelease');
  assert.equal(run(['channel', 'stable']).trim(), 'stable');
});

test('prerelease installation remembers the channel only after success', t => {
  const { run } = fixture(t);
  const options = { CURRENT: '', RELEASES: JSON.stringify([release('v0.10.1-pr.11', true)]), VERSION: '0.10.1~pr.11' };
  run(['install', '--prerelease'], { ...options, APT_EXIT: '77' }, 77);
  assert.equal(run(['channel']).trim(), 'stable');
  run(['install', '--prerelease'], options);
  assert.equal(run(['channel']).trim(), 'prerelease');
});

test('rollback to stable requires confirmation and changes channel only on success', t => {
  const { run } = fixture(t);
  const args = ['rollback', '--stable'];
  const opts = { CURRENT: 'installed 0.10.1~pr.7', VERSION: '0.1.0', RELEASES: JSON.stringify(release('v0.1.0', false)) };
  run(['channel', 'prerelease']);
  assert.match(run(['upgrade', '--stable'], opts, 1), /Refusing downgrade/);
  for (const input of ['', 'no\n', 'y\n']) {
    const output = run(args, opts, 1, input);
    assert.match(output, /0\.10\.1~pr\.7.*0\.1\.0/);
    assert.match(output, /cancelled/i);
  }
  run(args, { ...opts, APT_EXIT: '77' }, 77, 'yes\n');
  assert.equal(run(['channel']).trim(), 'prerelease');
  const output = run(args, opts, 0, 'yes\n');
  assert.match(output, /releases\/latest/);
  assert.match(output, /apt-get .*--no-remove .*--allow-downgrades .*install /);
  assert.equal(run(['channel']).trim(), 'stable');
});

test('previous version and exact tag rollback preserve the channel and verify downloads', t => {
  const { run, dir } = fixture(t);
  const opts = { CURRENT: 'installed 0.10.1~pr.7', VERSION: '0.10.1~pr.5', RELEASES: JSON.stringify(release('v0.10.1-pr.5', true)) };
  assert.match(run(['rollback'], opts, 1), /previous version/i);
  writeFileSync(join(dir, 'previous-version'), '0.10.1~pr.5\n');
  for (const args of [['rollback'], ['rollback', 'v0.10.1-pr.5'], ['rollback', '0.10.1~pr.5']]) {
    assert.match(run(args, opts, 0, 'yes\n'), /releases\/tags\/v0.10.1-pr.5/);
  }
  assert.equal(run(['channel']).trim(), 'stable');
  const old = { ...opts, VERSION: '0.10.0', RELEASES: JSON.stringify(release('v0.10.0', true)) };
  assert.match(run(['rollback', '0.10.0'], old, 0, 'yes\n'), /--allow-downgrades/);
  assert.match(run(['rollback', '0.10.0'], opts, 1, 'yes\n'), /No matching/);
  assert.match(run(['rollback', '0.10.0'], { ...old, RELEASES: JSON.stringify(release('v0.10.0', true, null)) }, 1, 'yes\n'), /SHA-256/);
  for (const bad of ['--prerelease', '../latest', '0.1.0?x', 'v0.1']) {
    assert.doesNotMatch(run(['rollback', bad], opts, 1, 'yes\n'), /https:/);
  }
});

test('offline rollback accepts only an older package and keeps the selected channel', t => {
  const { run, deb } = fixture(t);
  const args = ['rollback', '--deb', deb];
  run(['channel', 'prerelease']);
  for (const VERSION of ['0.10.0', '0.10.1']) {
    assert.match(run(args, { VERSION }, 1, 'yes\n'), /older/);
  }
  const output = run(args, { VERSION: '0.9.2' }, 0, 'yes\n');
  assert.match(output, /--allow-downgrades/);
  assert.doesNotMatch(output, /github/);
  assert.equal(run(['channel']).trim(), 'prerelease');
});
