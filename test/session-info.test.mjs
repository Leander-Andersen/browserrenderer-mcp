import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionInfo } from '../gateway/session-info.mjs';

test('session diagnostics are isolated, read-only and have a closed set of public fields', () => {
  const a = createSessionInfo(), b = createSessionInfo();
  const first = a.report().structuredContent;
  assert.match(first.sessionLabel, /^s-[a-f0-9]{16}$/);
  assert.deepEqual(first, { sessionLabel: first.sessionLabel, context: 'fresh', generation: 0, lastReset: null });
  assert.notEqual(b.report().structuredContent.sessionLabel, first.sessionLabel);
  assert.deepEqual(JSON.parse(a.report({}).content[0].text), first);
  assert.equal(a.report({ sessionId: 'private' }).isError, true);
  assert.equal(a.report([]).isError, true);
  assert.deepEqual(a.report().structuredContent, first);
  a.used();
  assert.equal(a.report().structuredContent.context, 'used');
  assert.equal(b.report().structuredContent.context, 'fresh');
  assert.equal(first.context, 'fresh');
});

test('disconnection after listing tools is harmless, losing a used browser is detectable', () => {
  const info = createSessionInfo();
  const first = info.snapshot();
  info.disconnected();
  assert.deepEqual(info.snapshot(), first);
  info.used();
  info.disconnected();
  info.disconnected();
  const after = { ...first, context: 'reset', generation: 1, lastReset: 'backend_disconnected' };
  assert.deepEqual(info.snapshot(), after);
  info.used();
  assert.deepEqual(info.snapshot(), { ...after, context: 'used' });
  info.closed();
  assert.deepEqual(info.snapshot(), { ...first, context: 'reset', generation: 2, lastReset: 'browser_close' });
});
