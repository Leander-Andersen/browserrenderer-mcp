import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDirectTools, DEFAULT_DIRECT_TOOLS, loadConfig } from '../gateway/config.mjs';

test('BRMCP_DIRECT_TOOLS: default, all, list, invalid', () => {
  assert.deepEqual([...parseDirectTools(undefined)], DEFAULT_DIRECT_TOOLS);
  assert.deepEqual([...parseDirectTools('  ')], DEFAULT_DIRECT_TOOLS);
  assert.equal(parseDirectTools('ALL'), null);
  assert.equal(parseDirectTools('"all"'), null);
  assert.deepEqual([...parseDirectTools('browser_navigate, browser_hover,')], ['browser_navigate', 'browser_hover']);
  assert.throws(() => parseDirectTools('browser_navigate;rm'));
  for (const n of ['browser_close', 'browser_hover', 'browser_drag', 'browser_file_upload', 'browser_resize']) assert.ok(!DEFAULT_DIRECT_TOOLS.includes(n));
});

test('retail pool settings: defaults and clamping', () => {
  const keys = ['BRMCP_RETAIL_WORKERS', 'BRMCP_RETAIL_QUEUE_MAX', 'BRMCP_RETAIL_QUEUE_WAIT_MS', 'BRMCP_HOSTNAME'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.BRMCP_HOSTNAME = 'x.example';
    for (const k of keys.slice(0, 3)) delete process.env[k];
    let c = loadConfig();
    assert.deepEqual([c.retailWorkers, c.retailQueueMax, c.retailQueueWaitMs], [5, 100, 90000]);
    process.env.BRMCP_RETAIL_WORKERS = '0'; assert.equal(loadConfig().retailWorkers, 1);
    process.env.BRMCP_RETAIL_WORKERS = '99'; assert.equal(loadConfig().retailWorkers, 16);
    process.env.BRMCP_RETAIL_WORKERS = '5'; assert.equal(loadConfig().retailWorkers, 5);
    process.env.BRMCP_RETAIL_WORKERS = 'many'; assert.throws(() => loadConfig());
  } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
});

test('product info settings: on by default, off, daily limit clamped, token checked without repeating it', () => {
  const load = (env = {}) => loadConfig({ env: { BRMCP_HOSTNAME: 'x.example', BRMCP_GATEWAY_DATA_DIR: '/nonexistent', ...env }, log: () => {} }).info;
  assert.deepEqual(load().enabled, { icecat: true, upcitemdb: true, openfacts: true, kassalapp: true });
  assert.deepEqual(load().limits, { upcitemdb: 90, kassalapp: 320 });
  const off = load({ BRMCP_INFO_ICECAT: 'off', BRMCP_INFO_UPCITEMDB: 'off', BRMCP_INFO_OPENFACTS: 'off', BRMCP_INFO_UPCITEMDB_PER_DAY: '0' });
  assert.deepEqual(off.enabled, { icecat: false, upcitemdb: false, openfacts: false, kassalapp: true });
  assert.deepEqual(off.limits, { upcitemdb: 0, kassalapp: 320 });
  assert.equal(load({ BRMCP_INFO_UPCITEMDB_PER_DAY: '5000' }).limits.upcitemdb, 100);
  assert.throws(() => load({ BRMCP_INFO_UPCITEMDB_PER_DAY: '-1' }), /BRMCP_INFO_UPCITEMDB_PER_DAY/);
  assert.throws(() => load({ BRMCP_INFO_UPCITEMDB: 'yes' }), /BRMCP_INFO_UPCITEMDB must be on or off/);
  assert.equal(load({ BRMCP_ICECAT_TOKEN: '"abc-123"' }).icecat.token, 'abc-123');
  assert.deepEqual(load({ BRMCP_KASSALAPP_TOKEN: '"k-123"' }).kassalapp, { token: 'k-123' });
  assert.deepEqual(load({ BRMCP_INFO_KASSALAPP: 'off', BRMCP_INFO_KASSALAPP_PER_DAY: '12' }).limits, { upcitemdb: 90, kassalapp: 12 });
  assert.equal(load({ BRMCP_INFO_KASSALAPP: 'off' }).enabled.kassalapp, false);
  for (const bad of ['SECRET with space', `SECRET${'x'.repeat(400)}`]) {
    assert.throws(() => load({ BRMCP_KASSALAPP_TOKEN: bad }), (e) => /BRMCP_KASSALAPP_TOKEN/.test(e.message) && !e.message.includes('SECRET'));
  }
  for (const bad of ['SECRET with space', `SECRET${'x'.repeat(200)}`, 'SECRET\u00e6', 'SECRET\tx']) {
    assert.throws(() => load({ BRMCP_ICECAT_TOKEN: bad }), (e) => /BRMCP_ICECAT_TOKEN/.test(e.message) && !e.message.includes('SECRET'));
  }
});
