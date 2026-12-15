'use strict';

// Test vectors from real Marshal.dump output (verified against ruby/spec
// and clayzermk1/node-marshal's test suite).
const { parse, dump, formatFloat } = require('../src/marshal.js');
const assert = require('node:assert');
const { test } = require('node:test');

function h(hex) { return Buffer.from(hex, 'hex'); }

function rt(hex) {
  const buf = h(hex);
  const value = parse(buf);
  const out = dump(value);
  assert.deepStrictEqual(out, buf,
    `round-trip mismatch\n  in:  ${buf.toString('hex')}\n  out: ${out.toString('hex')}`);
  return value;
}

test('nil / true / false', () => {
  assert.strictEqual(parse(h('040830')), null);
  rt('040830'); rt('040854'); rt('040846');
});

test('fixnums', () => {
  assert.strictEqual(parse(h('04086900')), 0);
  assert.strictEqual(parse(h('04086906')), 1);
  assert.strictEqual(parse(h('040869017b')), 123);
  assert.strictEqual(parse(h('0408690196')), 150);
  assert.strictEqual(parse(h('040869020001')), 256);
  assert.strictEqual(parse(h('04086903000001')), 65536);
  assert.strictEqual(parse(h('04086904ffffff3f')), 0x3fffffff);
  assert.strictEqual(parse(h('040869fa')), -1);
  assert.strictEqual(parse(h('040869ff84')), -124);
  assert.strictEqual(parse(h('040869ff7f')), -129);
  assert.strictEqual(parse(h('040869ff6a')), -150);
  assert.strictEqual(parse(h('040869fefffe')), -257);
  assert.strictEqual(parse(h('040869ff00')), -256);
  assert.strictEqual(parse(h('040869fdfffffe')), -65537);
  assert.strictEqual(parse(h('040869fc000000c0')), -0x40000000);
  for (const hex of ['04086900', '04086906', '040869017b', '0408690196',
    '040869020001', '04086903000001', '04086904ffffff3f',
    '040869fa', '040869ff84', '040869ff7f', '040869ff6a',
    '040869fefffe', '040869ff00', '040869fdfffffe', '040869fc000000c0']) rt(hex);
});

test('bignums', () => {
  assert.strictEqual(rt('04086c2b0700000040'), 1073741824n);
  assert.strictEqual(rt('04086c2b09ffffffffffff1f00'), 9007199254740991n);
  assert.strictEqual(rt('04086c2b0a00000000000000000100'), 18446744073709551616n);
  assert.strictEqual(rt('04086c2b0b000000000000000000000004'), 1237940039285380274899124224n);
  assert.strictEqual(rt('04086c2d0701000040'), -1073741825n);
  assert.strictEqual(rt('04086c2d09ffffffffffff1f00'), -9007199254740991n);
  assert.strictEqual(rt('04086c2d0a00000000000000000100'), -18446744073709551616n);
});

test('strings', () => {
  const empty = rt('04082200');
  assert.strictEqual(empty.data.length, 0);
  const hello = rt('0408220a68656c6c6f');
  assert.strictEqual(Buffer.from(hello.data).toString(), 'hello');
  // IVAR string with UTF-8 encoding: I " hello " 06 : E T
  const utf = rt('040849220a68656c6c6f063a064554');
  assert.strictEqual(Buffer.from(utf.data).toString(), 'hello');
  assert.strictEqual(utf.encoding, 'UTF-8');
  // IVAR string US-ASCII
  const asc = rt('040849220a68656c6c6f063a064546');
  assert.strictEqual(asc.encoding, 'US-ASCII');
  // IVAR string ISO-8859-1 (long-form :encoding ivar)
  const iso = rt('040849220a68656c6c6f063a0d656e636f64696e67220f49534f2d383835392d31');
  assert.strictEqual(iso.encoding, 'ISO-8859-1');
});

test('symbols and symbol links', () => {
  const s = rt('04083a0a68656c6c6f');
  assert.ok(s.__symbol);
  assert.strictEqual(Buffer.from(s.name).toString(), 'hello');
  // [ :hello, ;0 ]
  const a = rt('04085b073a0a68656c6c6f3b00');
  assert.strictEqual(a.items[0], a.items[1]);
});

test('object links', () => {
  // [ I "hello" (ivar), @0 ]
  const a = rt('04085b0749220a68656c6c6f063a0645544006');
  assert.strictEqual(a.items[1], a.items[0]);
});

test('arrays', () => {
  const e = rt('04085b00');
  assert.strictEqual(e.items.length, 0);
  const one = rt('04085b066906');
  assert.strictEqual(one.items[0], 1);
});

test('objects', () => {
  const o = rt('04086f3a0b4f626a65637400');
  assert.ok(o.__object);
  assert.strictEqual(Buffer.from(o.classPath.name).toString(), 'Object');
  assert.strictEqual(o.ivars.size, 0);
  const foo = rt('04086f3a0b4f626a656374063a0940666f6f492208626172063a064554');
  assert.strictEqual(Buffer.from([...foo.ivars.keys()][0].name).toString(), '@foo');
  const fooVal = [...foo.ivars.values()][0];
  assert.strictEqual(Buffer.from(fooVal.data).toString(), 'bar');
  assert.strictEqual(fooVal.encoding, 'UTF-8');
});

test('hashes', () => {
  const e = rt('04087b00');
  assert.strictEqual(e.pairs.length, 0);
  const oneTwo = rt('04087b0669066907');
  assert.strictEqual(oneTwo.pairs[0][0], 1);
  assert.strictEqual(oneTwo.pairs[0][1], 2);
});

test('floats', () => {
  const f = parse(h('0408660c31322e33343536'));
  assert.strictEqual(f.value, 12.3456);
  rt('0408660c31322e33343536');
  rt('0408660d2d31322e33343536');
  rt('04086608696e66');
  rt('040866092d696e66');
  rt('040866086e616e');
  assert.ok(Number.isNaN(parse(h('040866086e616e')).value));
});

test('struct / userdef / class / module', () => {
  // u :Time "deadbeef"
  const u = rt('0408753a0954696d650d6465616462656566');
  assert.strictEqual(Buffer.from(u.data).toString(), 'deadbeef');
  assert.strictEqual(Buffer.from(u.classPath.name).toString(), 'Time');
  // c String, m Kernel
  const c = rt('0408630b537472696e67');
  assert.ok(c.__class);
  assert.strictEqual(Buffer.from(c.path).toString(), 'String');
  const m = rt('04086d0b4b65726e656c');
  assert.ok(m.__module);
  assert.strictEqual(Buffer.from(m.path).toString(), 'Kernel');
});

test('formatFloat matches ruby dtoa shapes', () => {
  assert.strictEqual(formatFloat(0.5), '0.5');
  assert.strictEqual(formatFloat(100.0), '100.0');
  assert.strictEqual(formatFloat(1e21), '1.0e+21');
  assert.strictEqual(formatFloat(1.5e-7), '1.5e-07');
  assert.strictEqual(formatFloat(0.0), '0');
  assert.strictEqual(formatFloat(-0.0), '-0');
  assert.strictEqual(formatFloat(Infinity), 'inf');
  assert.strictEqual(formatFloat(-Infinity), '-inf');
  assert.strictEqual(formatFloat(NaN), 'nan');
  assert.strictEqual(formatFloat(12.3456), '12.3456');
});

test('hash with default value', () => {
  const v = rt('04087d006900');
  assert.strictEqual(v.defaultValue, 0);
});

test('reused objects become links (not duplicates)', () => {
  const s = { __string: true, data: Buffer.from('x') };
  const arr = { __array: true, items: [s, s] };
  const out = dump(arr);
  const back = parse(out);
  assert.strictEqual(back.items[1], back.items[0]);
  assert.ok(Buffer.from(back.items[1].data).equals(Buffer.from('x')));
});
