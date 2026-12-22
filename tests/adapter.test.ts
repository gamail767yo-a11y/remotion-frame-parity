import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkedDimensions, checkedFrames, effectiveProps } from '../src/adapter.js';

test('capture metadata accepts legal browser frame endpoints exactly', () => {
  assert.doesNotThrow(() => checkedFrames([0, 23], 24));
});
test('zero-duration metadata rejects otherwise legal frame zero', () => {
  assert.throws(() => checkedFrames([0], 0), /duration/);
});
test('capture rejects a final frame equal to duration rather than clamping', () => {
  assert.throws(() => checkedFrames([24], 24), /outside 0–23/);
});
test('fractional capture positions are never rounded', () => {
  assert.throws(() => checkedFrames([1.5], 24), /outside/);
});
test('empty capture suite cannot emit a successful render comparison', () => {
  assert.throws(() => checkedFrames([], 24), /At least one/);
});
test('capture supports fractional framerates from selected metadata', () => {
  assert.doesNotThrow(() => checkedDimensions(1920, 1080, 24000 / 1001));
});
test('capture rejects pathological viewport even below total pixel limit', () => {
  assert.throws(() => checkedDimensions(4097, 1, 24), /dimensions/);
});
test('capture rejects invalid framerate', () => {
  assert.throws(() => checkedDimensions(1920, 1080, NaN), /fps/);
});
test('effective props retain empty string, false, zero and null exactly', () => {
  const props = { greeting: '', wrap: false, count: 0, badge: null, nested: [1, '文'] };
  assert.deepEqual(effectiveProps(props), props);
});
test('effective props do not silently serialize Date to string on the Player lane', () => {
  assert.throws(() => effectiveProps({ date: new Date(0) }), /unsupported object/);
});
test('resolved non-finite numbers are not silently replaced with null', () => {
  assert.throws(() => effectiveProps({ position: Infinity }), /outside JSON/);
});
test('unexpected undefined from calculateMetadata does not disappear quietly', () => {
  assert.throws(() => effectiveProps({ id: undefined }), /outside JSON/);
});
test('canonical props cycle is a structured input error', () => {
  const root: { loop?: object } = {};
  root.loop = root;
  assert.throws(() => effectiveProps(root), /circular/);
});
test('effective props support non-cyclic repeated object references', () => {
  const one = { enabled: true };
  assert.deepEqual(effectiveProps({ a: one, b: one }), { a: { enabled: true }, b: { enabled: true } });
});
test('effective props bound large imported JSON objects', () => {
  assert.throws(() => effectiveProps({ css: 'x'.repeat(513 * 1024) }), /512 KiB/);
});

