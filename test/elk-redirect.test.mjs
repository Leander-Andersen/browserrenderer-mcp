import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norulesRetry, buildRetailCode } from '../gateway/retail-page.mjs';
import { searchResult } from '../gateway/retail.mjs';

const redirect = Object.assign(new Error('redirect'), { code: 'redirect' });

test('Elkjop redirect: query rules are dropped for a brand, outlet or category filter, once', () => {
  assert.equal(norulesRetry(redirect, [], false, true, false), true, 'category filter ("tv" with PCs)');
  assert.equal(norulesRetry(redirect, ['LG'], false, false, false), true);
  assert.equal(norulesRetry(redirect, [], true, false, false), true);
  assert.equal(norulesRetry(redirect, [], false, false, false), false, 'no filter: the page path as before');
  assert.equal(norulesRetry(redirect, [], false, true, true), false, 'only once');
  assert.equal(norulesRetry(Object.assign(new Error('x'), { code: 'shape' }), [], false, true, false), false);
  assert.equal(norulesRetry(null, [], false, true, false), false);
});

test('Elkjop redirect: the helper travels with the browser code and a redirected series is reported', () => {
  assert.match(buildRetailCode({ sites: [] }), /function norulesRetry/);
  assert.deepEqual(searchResult('elkjop', { sites: { elkjop: { status: 'not_found', redirected: true } } }), { site: 'elkjop', status: 'not_found', redirected: true });
  assert.deepEqual(searchResult('elkjop', { sites: { elkjop: { status: 'not_found' } } }), { site: 'elkjop', status: 'not_found' });
});
