import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOOL_DEFS, createGatewayTools, readBuildInfo } from '../gateway/tools.mjs';

test('server_info reports only the running build and accepts no options', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'server-info-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const manifest = join(dataDir, 'package.json');
  const version = '0.10.1-pr.24';
  const commit = 'abcdef0123'.repeat(4);
  writeFileSync(manifest, JSON.stringify({ version, gitHead: commit, privateField: 'hidden' }));
  const call = createGatewayTools({ dataDir, smtp: { password: 'hidden' } }, readBuildInfo(manifest));
  // An upgrade on disk must not change the answer until the gateway restarts.
  writeFileSync(manifest, JSON.stringify({ version: '0.11.0', gitHead: 'invalid' }));
  const def = TOOL_DEFS.find(t => t.name === 'server_info');
  assert.equal(def.annotations.readOnlyHint, true);
  const result = await call('server_info', {});
  assert.deepEqual(JSON.parse(result.content[0].text), { version, commit });
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  assert.equal((await call('server_info', { config: true })).isError, true);
  assert.deepEqual(readBuildInfo(manifest), { version: '0.11.0' });
  writeFileSync(manifest, 'invalid');
  assert.deepEqual(readBuildInfo(manifest), { version: null });
});
