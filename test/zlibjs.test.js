'use strict';

const zlibjs = require('../src/zlibjs.js');
const nodeZlib = require('node:zlib');
const assert = require('node:assert');
const { test } = require('node:test');

test('inflate real zlib streams (dynamic huffman)', () => {
  for (const size of [0, 1, 10, 100, 1000, 65535, 70000, 200000]) {
    const data = Buffer.alloc(size, 0);
    for (let i = 0; i < size; i++) data[i] = (i * 31 + 7) & 0xff;
    const compressed = nodeZlib.deflateSync(data, { level: 9 });
    const out = zlibjs.inflateSync(compressed);
    assert.strictEqual(Buffer.compare(Buffer.from(out), data), 0, `size ${size}`);
  }
});

test('inflate text-like data (dynamic huffman + backrefs)', () => {
  const text = Buffer.from(('{"gold":12345,"items":{"1":5},"actors":[{"level":99}]}').repeat(200), 'utf8');
  const compressed = nodeZlib.deflateSync(text, { level: 6 });
  const out = zlibjs.inflateSync(compressed);
  assert.strictEqual(Buffer.compare(Buffer.from(out), text), 0);
});

test('inflate level-1 (MZ pako default)', () => {
  const text = Buffer.from(JSON.stringify({ gold: 5, items: { '1': 2 }, text: 'x'.repeat(5000) }), 'utf8');
  const compressed = nodeZlib.deflateSync(text, { level: 1 });
  const out = zlibjs.inflateSync(compressed);
  assert.strictEqual(Buffer.compare(Buffer.from(out), text), 0);
});

test('stored deflate output is valid zlib (node can inflate it)', () => {
  const data = Buffer.from('hello world, this is stored-block zlib output!');
  const compressed = zlibjs.deflateSync(data);
  const out = nodeZlib.inflateSync(Buffer.from(compressed));
  assert.strictEqual(Buffer.compare(out, data), 0);
});

test('round trip via our own impl', () => {
  const data = new Uint8Array(300000).map((_, i) => i & 0xff);
  const compressed = zlibjs.deflateSync(data);
  const out = zlibjs.inflateSync(compressed);
  assert.strictEqual(out.length, data.length);
  for (let i = 0; i < data.length; i += 997) assert.strictEqual(out[i], data[i]);
});

test('gzip round trip', () => {
  const data = Buffer.from(JSON.stringify({ a: 1, b: 'two' }), 'utf8');
  const gz = zlibjs.gzipSync(data);
  assert.strictEqual(Buffer.compare(Buffer.from(nodeZlib.gunzipSync(Buffer.from(gz))), data), 0);
  const back = zlibjs.gunzipSync(nodeZlib.gzipSync(data));
  assert.strictEqual(Buffer.compare(Buffer.from(back), data), 0);
});

test('raw inflate round trip', () => {
  const data = Buffer.from('raw deflate test data 1234567890'.repeat(50), 'utf8');
  const raw = nodeZlib.deflateRawSync(data);
  const out = zlibjs.inflateRawSync(raw);
  assert.strictEqual(Buffer.compare(Buffer.from(out), data), 0);
});
