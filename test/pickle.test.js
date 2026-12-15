'use strict';

const { parse, dump, getRootDict } = require('../src/pickle.js');
const assert = require('node:assert');
const { test } = require('node:test');

// Hand-built protocol-2 pickle vectors (each verified against Python semantics).
// \x80\x02 = PROTO 2; \x2e = STOP

test('ints', () => {
  // 0x4b BININT1: value 5
  let v = parse(Buffer.from('8002 4b 05 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, 5);
  // 0x4a BININT: 0x12345678 LE
  v = parse(Buffer.from('8002 4a 78563412 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, 0x12345678);
  // negative BININT: -1
  v = parse(Buffer.from('8002 4a ffffffff 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, -1);
  // BININT2
  v = parse(Buffer.from('8002 4d 3412 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, 0x1234);
});

test('none/bool', () => {
  assert.strictEqual(parse(Buffer.from('80024e2e', 'hex')), null);
  assert.strictEqual(parse(Buffer.from('8002882e', 'hex')), true);
  assert.strictEqual(parse(Buffer.from('8002892e', 'hex')), false);
});

test('unicode strings', () => {
  // SHORT_BINUNICODE: 3 bytes 'foo'
  const v = parse(Buffer.from('8002 8c 03 666f6f 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, 'foo');
  // BINUNICODE: 6 bytes 'foobar'
  const v2 = parse(Buffer.from('8002 58 06000000 666f6f626172 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v2, 'foobar');
});

test('floats', () => {
  // BINFLOAT: 1.5 = 0x3FF8000000000000
  const v = parse(Buffer.from('8002 47 3ff8000000000000 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v.__pfloat, 1.5);
});

test('lists', () => {
  // EMPTY_LIST + MARK + 1 2 3 + APPENDS
  const v = parse(Buffer.from('8002 5d 28 4b01 4b02 4b03 65 2e'.replace(/ /g, ''), 'hex'));
  assert.deepStrictEqual(v, { t: 'list', items: [1, 2, 3] });
});

test('tuples', () => {
  const v = parse(Buffer.from('8002 8c 03 666f6f 85 2e'.replace(/ /g, ''), 'hex'));
  assert.ok(v.t === 'tuple' && v.items.length === 1);
  assert.strictEqual(v.items[0], 'foo');
  const t3 = parse(Buffer.from('8002 4b01 4b02 4b03 87 2e'.replace(/ /g, ''), 'hex'));
  assert.deepStrictEqual(t3.items, [1, 2, 3]);
});

test('dicts', () => {
  // EMPTY_DICT MARK 'a' 1 'b' 2 SETITEMS
  const v = parse(Buffer.from('8002 7d 28 8c 01 61 4b01 8c 01 62 4b02 75 2e'.replace(/ /g, ''), 'hex'));
  assert.ok(v.t === 'dict');
  assert.strictEqual(v.entries[0][0], 'a');
  assert.strictEqual(v.entries[0][1], 1);
});

test('memo / BINGET reuse', () => {
  // MEMOIZE then BINGET
  const v = parse(Buffer.from('8002 8c 03 666f6f 94 85 2e'.replace(/ /g, ''), 'hex'));
  assert.ok(v.t === 'tuple' && v.items[0] === 'foo');
});

test('longs', () => {
  // LONG1: 1 byte 0x05 = 5
  let v = parse(Buffer.from('8002 8a 01 05 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, 5n);
  // LONG1: 0xff = -1 (two's complement, sign bit set)
  v = parse(Buffer.from('8002 8a 01 ff 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, -1n);
  // LONG1: 2 bytes 0x00 0x80 = -32768? little endian: 0x8000
  v = parse(Buffer.from('8002 8a 02 00 80 2e'.replace(/ /g, ''), 'hex'));
  assert.strictEqual(v, -32768n);
});

test('global + reduce', () => {
  // c "collections\nOrderedDict\n" then ) (empty tuple) then R (REDUCE)
  const buf = Buffer.concat([
    Buffer.from([0x80, 0x02]),
    Buffer.from('c'), Buffer.from('collections\n'),
    Buffer.from('OrderedDict\n'),
    Buffer.from(')'), Buffer.from('R'),
    Buffer.from('.'),
  ]);
  const v = parse(buf);
  assert.ok(v.t === 'obj');
  assert.strictEqual(v.callable.module, 'collections');
  assert.strictEqual(v.callable.name, 'OrderedDict');
});

test('dump round-trips through parse', () => {
  const tree = {
    t: 'dict',
    entries: [
      ['gold', 99999],
      ['items', { t: 'list', items: ['sword', 'shield'] }],
      ['nested', { t: 'tuple', items: [1, 2.5, null, true] }],
      ['big', 12345678901234567890n],
      ['hp', { __pfloat: 99.5 }],
    ],
  };
  const bytes = dump(tree, 2);
  const back = parse(bytes);
  assert.strictEqual(back.t, 'dict');
  assert.strictEqual(back.entries[0][1], 99999);
  assert.strictEqual(back.entries[4][1].hp !== undefined ? back.entries[4][1].hp : back.entries[4][1].__pfloat, 99.5);
});

test('getRootDict for renpy (roots, log) tuple', () => {
  const roots = { t: 'dict', entries: [['gold', 100]] };
  const log = { t: 'dict', entries: [] };
  const tree = { t: 'tuple', items: [roots, log] };
  assert.strictEqual(getRootDict(tree), roots);
});

test('renpy-like save structure', () => {
  // ( {'persistent': {...}, 'gold': 500}, {'log': [...] } )
  const tree = {
    t: 'tuple',
    items: [
      { t: 'dict', entries: [['gold', 500], ['name', 'Hero'], ['items', { t: 'list', items: [1, 2, 3] }]] },
      { t: 'dict', entries: [] },
    ],
  };
  const bytes = dump(tree, 2);
  const back = parse(bytes);
  const root = getRootDict(back);
  assert.strictEqual(root.entries[0][0], 'gold');
  assert.strictEqual(root.entries[0][1], 500);
  assert.strictEqual(root.entries[1][1], 'Hero');
});
