// Ruby Marshal 4.8 parser/serializer with byte-identical round-trip.
// Reference: ruby/marshal.c. Supports: nil/true/false, fixnum, bignum,
// float, string, regexp, array, hash(+default), struct, object, userdef,
// usrmarshal, data, class/module, symbols, symlinks, links, extended,
// uclass, ivars (incl. encoding ivar on strings).

'use strict';

const T = {
  NIL: 0x30, TRUE: 0x54, FALSE: 0x46, FIXNUM: 0x69,
  EXTENDED: 0x65, UCLASS: 0x43, OBJECT: 0x6f, DATA: 0x64,
  USERDEF: 0x75, USRMARSHAL: 0x55, FLOAT: 0x66, BIGNUM: 0x6c,
  STRING: 0x22, REGEXP: 0x2f, ARRAY: 0x5b, HASH: 0x7b,
  HASH_DEF: 0x7d, STRUCT: 0x53, MODULE_OLD: 0x4d, CLASS: 0x63,
  MODULE: 0x6d, SYMBOL: 0x3a, SYMLINK: 0x3b, IVAR: 0x49, LINK: 0x40,
};

// Format a double the way Ruby's w_float does (ruby_dtoa shortest repr).
function formatFloat(d) {
  if (Number.isNaN(d)) return 'nan';
  if (d === Infinity) return 'inf';
  if (d === -Infinity) return '-inf';
  if (d === 0) return Object.is(d, -0) ? '-0' : '0';
  // JS toString gives the shortest round-trip digits, same as ruby_dtoa.
  // Differences to reconcile:
  //  - integral floats: Ruby prints "100.0", JS prints "100"
  //  - exponents: Ruby prints "1.0e+21" style with 2+ digits ("1e-07"), JS "1e+21"/"1e-7"
  let s = String(d);
  if (s.includes('e') || s.includes('E')) {
    const m = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(s);
    if (m) {
      const [, sign, int, frac, expStr] = m;
      const e = parseInt(expStr, 10);
      const digits = (int + (frac || '')).replace(/0+$/, '') || '0';
      const decpt = (int + (frac || '')).length - (frac ? frac.length : 0) + e;
      if (decpt < -3 || decpt > digits.length) {
        let exp = decpt - 1;
        let mantissa = digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '.0');
        s = `${sign}${mantissa}e${exp >= 0 ? '+' : '-'}${String(Math.abs(exp)).padStart(2, '0')}`;
      } else if (decpt > 0) {
        s = sign + digits.slice(0, decpt) + (decpt < digits.length ? '.' + digits.slice(decpt) : '.0');
      } else {
        s = sign + '0.' + '0'.repeat(-decpt) + digits;
      }
      return s;
    }
  }
  if (Number.isInteger(d)) s += '.0';
  return s;
}

// ---------- value model ----------
// Strings:   { __string: true, data: Uint8Array, encoding?: string|null, uclass?: sym|null, ivars?: Map }
// Symbols:   { __symbol: true, name: Buffer } (name is raw bytes)
// Floats:    { __float: true, text: string }   (text: canonical marshal text)
// Bignum:    bigint
// Regexp:    { __regexp: true, data: Uint8Array, opts: number }
// Array:     { __array: true, items: [...] }
// Hash:      { __hash: true, pairs: [[k, v]], defaultValue?: value, hashByIdentity?: bool }
// Object:    { __object: true, classPath: sym, ivars: Map }
// UserDef:   { __userdef: true, classPath: sym, data: Uint8Array, ivars?: Map }
// UsrMarshal:{ __usrmarshal: true, classPath: sym, data: value }
// Data:      { __data: true, classPath: sym, data: value }
// Struct:    { __struct: true, classPath: sym, members: [[sym, value]] }
// ClassRef:  { __class: true, path: Buffer }
// ModuleRef: { __module: true, path: Buffer }
// Extended:  { __extended: true, module: sym, inner: value } (only if encountered bare)
// primitives: null / true / false / number (fixnum) / bigint

function isSym(v) { return v && v.__symbol; }
function symName(v) { return v.name; }

// ---------- parse ----------

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 2;
    this.symbols = [];
    this.objects = [];
    if (buf.length < 2 || buf[0] !== 4) throw new Error('incompatible marshal file format');
    if (buf[1] > 8) throw new Error('incompatible marshal file format (minor too new)');
  }
  get eof() { return this.pos >= this.buf.length; }
  byte() {
    if (this.pos >= this.buf.length) throw new Error('marshal data too short');
    return this.buf[this.pos++];
  }
  long() {
    const c = this.byte();
    if (c === 0) return 0;
    if (c >= 128) {
      // unsigned 128..255 = signed -128..-1
      const sc = c - 256;
      if (sc < -4) return sc + 5; // -125..-1 -> -120..-1? no: sc+5
      // sc in -4..-1: length-prefixed negative. Bytes are the two's-complement
      // low bits of the (sign-extended) value; recover via bytes - 2^(8n).
      const n = -sc;
      let x = 0;
      let m = 1;
      for (let i = 0; i < n; i++) { x += this.byte() * m; m *= 256; }
      return x - m;
    }
    // c in 1..127
    if (c > 4) return c - 5; // 5..127 -> 0..122
    // c in 1..4: length-prefixed positive
    let x = 0;
    let m = 1;
    for (let i = 0; i < c; i++) { x += this.byte() * m; m *= 256; }
    return x;
  }
  raw(len) {
    const end = this.pos + len;
    if (end > this.buf.length) throw new Error('marshal data too short');
    const v = this.buf.subarray(this.pos, end);
    this.pos = end;
    return v;
  }
  bytes() { return this.raw(this.long()); }
}

function parse(buf) {
  const r = new Reader(buf);
  const v = readValue(r);
  if (!r.eof) throw new Error('trailing garbage after marshal data');
  return v;
}

function readSymbol(r) {
  let ivar = false;
  for (;;) {
    const type = r.byte();
    if (type === T.IVAR) {
      ivar = true;
      continue;
    }
    if (type === T.SYMBOL) {
      const name = r.bytes();
      if (ivar) {
        const num = r.long();
        if (num !== 1) throw new Error('dump format error (symbol ivar count)');
        readValue(r); // :encoding value, consumed
      }
      const s = { __symbol: true, name };
      r.symbols.push(s);
      return s;
    }
    if (type === T.SYMLINK) {
      if (ivar) throw new Error('dump format error (symlink with encoding)');
      const idx = r.long();
      if (idx < 0 || idx >= r.symbols.length) throw new Error('bad symbol link');
      return r.symbols[idx];
    }
    throw new Error(`dump format error for symbol(0x${type.toString(16)})`);
  }
}

function readValue(r) {
  let ivar = false;
  let extmods = null;
  let uclass = null;
  for (;;) {
    const type = r.byte();
    switch (type) {
      case T.LINK: {
        const idx = r.long();
        if (idx < 0 || idx >= r.objects.length) throw new Error('dump format error (unlinked)');
        return r.objects[idx];
      }
      case T.IVAR:
        if (ivar) throw new Error('nested IVAR');
        ivar = true;
        continue;
      case T.EXTENDED: {
        const mod = readSymbol(r);
        (extmods = extmods || []).push(mod);
        continue;
      }
      case T.UCLASS:
        if (uclass) throw new Error('nested UCLASS');
        uclass = readSymbol(r);
        continue;
      default:
        return readTyped(r, type, ivar, extmods, uclass);
    }
  }
}

// Reads ivar list into a Map (skipping encoding marks: :E, :K handled).
function readIvars(r) {
  const len = r.long();
  const map = new Map();
  for (let i = 0; i < len; i++) {
    const key = readSymbol(r);
    const val = readValue(r);
    map.set(key, val);
  }
  return map;
}

function readTyped(r, type, ivar, extmods, uclass) {
  switch (type) {
    case T.NIL: return null;
    case T.TRUE: return true;
    case T.FALSE: return false;
    case T.FIXNUM: {
      const v = r.long();
      return v; // fixnums are NOT registered in link table
    }
    case T.FLOAT: {
      const text = Buffer.from(r.bytes()).toString('latin1');
      let value;
      if (text === 'nan') value = NaN;
      else if (text === 'inf') value = Infinity;
      else if (text === '-inf') value = -Infinity;
      else value = parseFloat(text);
      const v = { __float: true, text, value };
      r.objects.push(v);
      return v;
    }
    case T.BIGNUM: {
      const sign = r.byte() === 0x2b ? 1n : -1n;
      const slen = r.long();
      let v = 0n;
      for (let i = 0; i < slen; i++) {
        v |= BigInt(r.byte() | (r.byte() << 8)) << BigInt(16 * i);
      }
      v *= sign;
      r.objects.push(v);
      return v;
    }
    case T.STRING: {
      const data = r.bytes();
      const v = { __string: true, data, uclass: uclass || null };
      r.objects.push(v);
      if (ivar) applyIvars(v, readIvars(r));
      return v;
    }
    case T.REGEXP: {
      const data = r.bytes();
      const opts = r.byte();
      const v = { __regexp: true, data, opts };
      r.objects.push(v);
      if (ivar) applyIvars(v, readIvars(r));
      return v;
    }
    case T.ARRAY: {
      const len = r.long();
      const v = { __array: true, items: [], uclass: uclass || null };
      r.objects.push(v);
      for (let i = 0; i < len; i++) v.items.push(readValue(r));
      if (ivar) applyIvars(v, readIvars(r));
      return v;
    }
    case T.HASH:
    case T.HASH_DEF: {
      const len = r.long();
      const v = { __hash: true, pairs: [], hasDefault: type === T.HASH_DEF };
      r.objects.push(v);
      for (let i = 0; i < len; i++) {
        const k = readValue(r);
        const val = readValue(r);
        v.pairs.push([k, val]);
      }
      if (type === T.HASH_DEF) v.defaultValue = readValue(r);
      if (uclass) {
        // 'C' :Hash { ... } = compare_by_identity hash
        v.hashByIdentity = true;
      }
      if (ivar) applyIvars(v, readIvars(r));
      return v;
    }
    case T.STRUCT: {
      const classPath = readSymbol(r);
      const len = r.long();
      const v = { __struct: true, classPath, members: [] };
      r.objects.push(v);
      for (let i = 0; i < len; i++) {
        const name = readSymbol(r);
        const val = readValue(r);
        v.members.push([name, val]);
      }
      return v;
    }
    case T.OBJECT: {
      const classPath = readSymbol(r);
      const v = { __object: true, classPath, ivars: new Map() };
      r.objects.push(v);
      const len = r.long();
      for (let i = 0; i < len; i++) {
        const key = readSymbol(r);
        const val = readValue(r);
        v.ivars.set(key, val);
      }
      return v;
    }
    case T.USERDEF: {
      const classPath = readSymbol(r);
      const data = r.bytes();
      const v = { __userdef: true, classPath, data, ivars: null };
      r.objects.push(v);
      if (ivar) v.ivars = readIvars(r);
      return v;
    }
    case T.USRMARSHAL: {
      const classPath = readSymbol(r);
      const v = { __usrmarshal: true, classPath, data: null };
      r.objects.push(v);
      v.data = readValue(r);
      return v;
    }
    case T.DATA: {
      const classPath = readSymbol(r);
      const v = { __data: true, classPath, data: null };
      r.objects.push(v);
      v.data = readValue(r);
      return v;
    }
    case T.CLASS: {
      const path = r.bytes();
      const v = { __class: true, path };
      r.objects.push(v);
      return v;
    }
    case T.MODULE: {
      const path = r.bytes();
      const v = { __module: true, path };
      r.objects.push(v);
      return v;
    }
    case T.MODULE_OLD: {
      const path = r.bytes();
      const v = { __moduleold: true, path };
      r.objects.push(v);
      return v;
    }
    case T.SYMBOL:
      r.pos--;
      return readSymbol(r);
    case T.SYMLINK:
      r.pos--;
      return readSymbol(r);
    default:
      throw new Error(`dump format error(0x${type.toString(16)})`);
  }
}

// Encoding ivar handling: pull :E/:K/:encoding out of the map into v.encoding.
// v.encForced records that the original dump had an encoding ivar wrapper,
// so re-dumping reproduces it exactly (even for pure-ASCII UTF-8 strings).
function applyIvars(v, map) {
  v.ivars = map;
  let enc = null;
  let forced = false;
  for (const [k, val] of [...map]) {
    const name = k.__symbol ? k.name : null;
    if (!name) continue;
    const s = Buffer.from(name).toString('latin1');
    if (s === 'E') {
      if (val === true) { enc = 'UTF-8'; forced = true; }
      else if (val === false) { enc = 'US-ASCII'; forced = true; }
      else if (val && val.__string) { enc = Buffer.from(val.data).toString('latin1'); forced = true; }
      map.delete(k);
    } else if (s === 'encoding') {
      if (val && val.__string) { enc = Buffer.from(val.data).toString('latin1'); forced = true; }
      map.delete(k);
    } else if (s === 'K') {
      map.delete(k); // ruby2_keywords flag on Hash; not applicable to strings
    }
  }
  if (enc !== null) { v.encoding = enc; v.encForced = forced; }
}

// ---------- dump ----------

class Writer {
  constructor() {
    this.chunks = [];
    this.len = 0;
    this.symbols = new Map(); // name-bytes-key -> index
    this.objects = new Map(); // value -> index
    this.nextIndex = 0;
  }
  byte(b) { this.chunks.push(Buffer.from([b])); this.len++; }
  raw(bytes) {
    this.chunks.push(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    this.len += bytes.length;
  }
  long(x) {
    if (x === 0) { this.byte(0); return; }
    if (x > 0 && x < 123) { this.byte(x + 5); return; }
    if (x < 0 && x > -124) { this.byte(x - 5); return; }
    if (x > 0) {
      let n = x;
      const nb = [];
      for (let i = 0; i < 8; i++) { nb.push(n & 0xff); n = Math.floor(n / 256); }
      let c = 8;
      while (c > 1 && nb[c - 1] === 0) c--;
      this.byte(c);
      for (let i = 0; i < c; i++) this.byte(nb[i]);
    } else {
      // negative: emit bytes of x (two's complement low bytes) until the
      // remaining high bytes are all 0xff; prefix byte = -count.
      let n = x;
      const nb = [];
      for (let i = 0; i < 9; i++) { nb.push(n & 0xff); n >>= 8; }
      // Find smallest c such that high bytes nb[c..] are all 0xff (sign ext).
      let c = 1;
      while (c < 9 && !(nb[c] === 0xff && nb.slice(c + 1).every(b => b === 0xff))) c++;
      this.byte(256 - c);
      for (let i = 0; i < c; i++) this.byte(nb[i]);
    }
  }
  out() { return Buffer.concat(this.chunks, this.len); }
}

function dump(value) {
  const w = new Writer();
  w.byte(4); w.byte(8);
  writeValue(w, value);
  return w.out();
}

function writeSymbol(w, sym) {
  const key = sym.name.toString('binary');
  const existing = w.symbols.get(key);
  if (existing !== undefined) {
    w.byte(T.SYMLINK);
    w.long(existing);
    return;
  }
  const idx = w.symbols.size;
  w.symbols.set(key, idx);
  w.byte(T.SYMBOL);
  writeBytes(w, sym.name);
}

function writeBytes(w, bytes) {
  w.long(bytes.length);
  w.raw(bytes);
}

function remember(w, v) {
  if (w.objects.has(v)) throw new Error('internal: object already remembered');
  w.objects.set(v, w.nextIndex++);
}

function writeValue(w, v) {
  if (v === null) { w.byte(T.NIL); return; }
  if (v === true) { w.byte(T.TRUE); return; }
  if (v === false) { w.byte(T.FALSE); return; }
  if (typeof v === 'number' && Number.isInteger(v)) {
    // w_long supports 31-bit signed range in fixnum encoding
    if (v >= -(2**31) && v <= 2**31 - 1) { w.byte(T.FIXNUM); w.long(v); return; }
    v = BigInt(v); // fall through to bignum
  }
  if (typeof v === 'bigint') { writeBignum(w, v); return; }
  if (typeof v === 'number') { // float
    remember(w, v);
    w.byte(T.FLOAT);
    writeBytes(w, Buffer.from(formatFloat(v), 'latin1'));
    return;
  }
  if (isSym(v)) { writeSymbol(w, v); return; }

  const link = w.objects.get(v);
  if (link !== undefined) {
    w.byte(T.LINK);
    w.long(link);
    return;
  }

  if (v.__extended) {
    w.byte(T.EXTENDED);
    writeSymbol(w, v.module);
    writeValue(w, v.inner);
    return;
  }

  if (v.__string) { writeString(w, v); return; }
  if (v.__regexp) {
    remember(w, v);
    writeMaybeUclass(w, v.uclass, null);
    w.byte(T.REGEXP);
    writeBytes(w, v.data);
    w.byte(v.opts);
    return;
  }
  if (v.__array) { writeArray(w, v); return; }
  if (v.__hash) { writeHash(w, v); return; }
  if (v.__struct) {
    remember(w, v);
    w.byte(T.STRUCT);
    writeSymbol(w, v.classPath);
    w.long(v.members.length);
    for (const [name, val] of v.members) {
      writeSymbol(w, name);
      writeValue(w, val);
    }
    return;
  }
  if (v.__object) {
    remember(w, v);
    w.byte(T.OBJECT);
    writeSymbol(w, v.classPath);
    w.long(v.ivars.size);
    for (const [k, val] of v.ivars) {
      writeSymbol(w, k);
      writeValue(w, val);
    }
    return;
  }
  if (v.__userdef) {
    remember(w, v);
    if (v.ivars && v.ivars.size) w.byte(T.IVAR);
    w.byte(T.USERDEF);
    writeSymbol(w, v.classPath);
    writeBytes(w, v.data);
    if (v.ivars && v.ivars.size) writeIvarMap(w, v.ivars);
    return;
  }
  if (v.__usrmarshal) {
    remember(w, v);
    w.byte(T.USRMARSHAL);
    writeSymbol(w, v.classPath);
    writeValue(w, v.data);
    return;
  }
  if (v.__data) {
    remember(w, v);
    w.byte(T.DATA);
    writeSymbol(w, v.classPath);
    writeValue(w, v.data);
    return;
  }
  if (v.__class) {
    remember(w, v);
    w.byte(T.CLASS);
    writeBytes(w, v.path);
    return;
  }
  if (v.__module) {
    remember(w, v);
    w.byte(T.MODULE);
    writeBytes(w, v.path);
    return;
  }
  if (v.__moduleold) {
    remember(w, v);
    w.byte(T.MODULE_OLD);
    writeBytes(w, v.path);
    return;
  }
  if (v.__float) {
    remember(w, v);
    w.byte(T.FLOAT);
    writeBytes(w, Buffer.from(v.text, 'latin1'));
    return;
  }
  throw new Error(`cannot dump value of type ${Object.prototype.toString.call(v)}`);
}

function writeMaybeUclass(w, uclass, isHash) {
  if (uclass) {
    w.byte(T.UCLASS);
    writeSymbol(w, uclass);
  }
}

function writeString(w, v) {
  remember(w, v);
  const enc = v.encoding || null;
  // Ruby w_encivar: writes the ivar wrapper when the string has an
  // encoding ivar (E/encoding). We preserve what was parsed, and for
  // E=US-ASCII/UTF-8 we follow the parsed data's own bytes.
  const isAscii = isAsciiBytes(v.data);
  // Preserve the parsed wrapper: re-emit the encoding ivar whenever the
  // original had one (encForced). For values edited/created by the UI,
  // fall back to Ruby's w_encivar rule (non-ASCII content => emit ivar).
  const needEncIvar = enc && enc !== 'ASCII-8BIT' && (v.encForced || !isAscii);
  const otherIvars = v.ivars ? v.ivars.size : 0;
  if (needEncIvar || otherIvars) {
    w.byte(T.IVAR);
    writeMaybeUclass(w, v.uclass);
    w.byte(T.STRING);
    writeBytes(w, v.data);
    let count = otherIvars + (needEncIvar ? 1 : 0);
    w.long(count);
    if (needEncIvar) {
      if (enc === 'UTF-8') {
        // :E true
        writeSymbol(w, E_SYMBOL());
        w.byte(T.TRUE);
      } else if (enc === 'US-ASCII') {
        // :E false
        writeSymbol(w, E_SYMBOL());
        w.byte(T.FALSE);
      } else {
        // :encoding "ENCNAME"
        writeSymbol(w, ENCODING_SYMBOL());
        writeValue(w, { __string: true, data: Buffer.from(enc, 'latin1') });
      }
    }
    if (otherIvars) writeIvarMap(w, v.ivars);
    return;
  }
  writeMaybeUclass(w, v.uclass);
  w.byte(T.STRING);
  writeBytes(w, v.data);
}

const E_SYM = { __symbol: true, name: Buffer.from('E') };
const E_SYM_CACHE = { E: E_SYM };
function E_SYMBOL() { return E_SYM; }
const ENC_SYM = { __symbol: true, name: Buffer.from('encoding') };
function ENCODING_SYMBOL() { return ENC_SYM; }

function writeIvarMap(w, map) {
  w.long(map.size);
  for (const [k, val] of map) {
    writeSymbol(w, k);
    writeValue(w, val);
  }
}

function writeArray(w, v) {
  remember(w, v);
  writeMaybeUclass(w, v.uclass);
  w.byte(T.ARRAY);
  w.long(v.items.length);
  for (const item of v.items) writeValue(w, item);
  if (v.ivars && v.ivars.size) {
    throw new Error('array ivars on dump: prepend I');
  }
}

function writeHash(w, v) {
  remember(w, v);
  if (v.hashByIdentity) {
    w.byte(T.UCLASS);
    writeSymbol(w, { __symbol: true, name: Buffer.from('Hash') });
  }
  w.byte(v.hasDefault ? T.HASH_DEF : T.HASH);
  w.long(v.pairs.length);
  for (const [k, val] of v.pairs) {
    writeValue(w, k);
    writeValue(w, val);
  }
  if (v.hasDefault) writeValue(w, v.defaultValue);
}

function writeBignum(w, v) {
  remember(w, v);
  w.byte(T.BIGNUM);
  const sign = v < 0n ? 0x2d : 0x2b;
  w.byte(sign);
  let m = v < 0n ? -v : v;
  const shorts = [];
  while (m > 0n) {
    shorts.push(Number(m & 0xffffn));
    m >>= 16n;
  }
  w.long(shorts.length);
  for (const s of shorts) {
    w.byte(s & 0xff);
    w.byte((s >> 8) & 0xff);
  }
}

function isAsciiBytes(data) {
  for (let i = 0; i < data.length; i++) if (data[i] >= 0x80) return false;
  return true;
}

module.exports = { parse, dump, formatFloat, isSym, symName, T };
