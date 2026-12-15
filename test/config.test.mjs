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
