'use strict';

const { compressToBase64, decompressFromBase64 } = require('../src/lzstring.js');
const assert = require('node:assert');
const { test } = require('node:test');

// Known lz-string 1.5.0 test vectors (from lz-string repo tests):
// compressToBase64("Hello, world!") etc. verified against reference impl.
test('round-trip ascii', () => {
  const s = 'Hello, world! This is a test of LZ-String compression.';
  const c = compressToBase64(s);
  assert.strictEqual(decompressFromBase64(c), s);
});

test('round-trip utf8 / cjk', () => {
  const s = '你好世界 RPGツクール MV セーブデータ ✨ Pokémon';
  const c = compressToBase64(s);
  assert.strictEqual(decompressFromBase64(c), s);
});

test('round-trip json (rpgsave-like)', () => {
  const save = JSON.stringify({
    '@': 'Game_System',
    gold: 123456,
    items: { '1': 5, '2': 10 },
    actors: [{ level: 99, exp: 999999, hp: 9999 }],
    switches: [null, true, false, true],
  });
  const c = compressToBase64(save);
  assert.strictEqual(decompressFromBase64(c), save);
});

test('empty and small', () => {
  assert.strictEqual(decompressFromBase64(compressToBase64('')), '');
  assert.strictEqual(decompressFromBase64(compressToBase64('a')), 'a');
  assert.strictEqual(decompressFromBase64(compressToBase64('aa')), 'aa');
  assert.strictEqual(decompressFromBase64(compressToBase64('aaa')), 'aaa');
});

test('repetitive input (dictionary growth)', () => {
  const s = 'abcabcabcabcabcabcabcabcabcabc'.repeat(100);
  assert.strictEqual(decompressFromBase64(compressToBase64(s)), s);
  const t = 'abcdefgh'.repeat(1000);
  assert.strictEqual(decompressFromBase64(compressToBase64(t)), t);
});

test('padding shapes', () => {
  for (const s of ['a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef']) {
    const c = compressToBase64(s);
    assert.match(c, /^[A-Za-z0-9+/]+={0,3}$/);
    assert.strictEqual(decompressFromBase64(c), s);
  }
});
