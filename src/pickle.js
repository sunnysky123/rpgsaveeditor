// Python pickle parser/serializer (protocols 0-5) for Ren'Py saves.
// Strategy: parse into a structure-preserving tree; on re-dump, emit
// equivalent pickles. Simple leaf values (ints, floats, strings, bools)
// can be edited in place. We do NOT re-serialize to byte-identical output
// (pickle has many redundant encodings); we re-dump canonically, which
// Ren'Py (Python pickle.load) accepts fine.

'use strict';

// protocol 2+ opcodes we support
const OP = {
  PROTO: 0x80, // 0x80 <proto>
  FRAME: 0x95, // 0x95 <8-byte size LE>
  STOP: 0x2e, // '.'
  MARK: 0x28, // '('
  POP: 0x30, // '0'
  POP_MARK: 0x31, // '1'
  DUP: 0x32, // '2'
  FLOAT: 0x46, // 'F'
  INT: 0x4b, // 'I'
  BININT: 0x4a, // 'J'
  BININT1: 0x4b2, // unused; actual 'K' = 0x4b
  LONG: 0x4c, // 'L'
  BININT2: 0x4d, // 'M'
  NONE: 0x4e, // 'N'
  PERSID: 0x50, // 'P'
  BINPERSID: 0x51, // 'Q'
  REDUCE: 0x52, // 'R'
  STRING: 0x53, // 'S'
  BINSTRING: 0x54, // 'T'
  SHORT_BINSTRING: 0x55, // 'U'
  UNICODE: 0x56, // 'V'
  BINUNICODE: 0x58, // 'X'
  APPEND: 0x61, // 'a'
  APPENDS: 0x65, // 'e'
  BINPUT: 0x71, // 'q'
  EMPTY_LIST: 0x5d, // ']'
  EMPTY_TUPLE: 0x29, // ')'
  EMPTY_DICT: 0x7d, // '}'
  EMPTY_SET: 0x8f, // '\x8f'
  FROZENSET: 0x8e, // '\x8e'
  GLOBAL: 0x63, // 'c'
  STACK_GLOBAL: 0x93, // '\x93'
  ADDITEMS: 0x90, // '\x90'
  LIST: 0x6c, // 'l'
  TUPLE: 0x74, // 't'
  TUPLE1: 0x85, // '\x85'
  TUPLE2: 0x86, // '\x86'
  TUPLE3: 0x87, // '\x87'
  SETITEMS: 0x8f0, // unused; '\x8f' conflicts EMPTY_SET
  DICT: 0x64, // 'd'
  SETITEM: 0x73, // 's'
  SETITEMS: 0x75, // 'u'
  BINFLOAT: 0x47, // 'G'
  TUPLE3OP: 0x87,
  NEWTRUE: 0x88, // '\x88'
  NEWFALSE: 0x89, // '\x89'
  LONG1: 0x8a, // '\x8a'
  LONG4: 0x8b, // '\x8b'
  BINBYTES: 0x42, // 'B'
  SHORT_BINBYTES: 0x43, // 'C'
  BINUNICODE8: 0x8d,
  BINBYTES8: 0x8e2,
  SHORT_BINUNICODE: 0x8c, // '\x8c'
  MEMOIZE: 0x94, // '\x94'
  NEXT_BUFFER: 0x96,
  READONLY_BUFFER: 0x97,
};

const chr = (b) => String.fromCharCode(b);

class PickleReader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
    this.stack = [];
    this.marks = [];
    this.memo = {};
  }
  u8() {
    if (this.pos >= this.buf.length) throw new Error('pickle data too short');
    return this.buf[this.pos++];
  }
  take(n) {
    const end = this.pos + n;
    if (end > this.buf.length) throw new Error('pickle data too short');
    const v = this.buf.subarray(this.pos, end);
    this.pos = end;
    return v;
  }
  line() {
    const start = this.pos;
    while (this.pos < this.buf.length && this.buf[this.pos] !== 0x0a) this.pos++;
    const s = this.buf.subarray(start, this.pos).toString('utf8');
    this.pos++; // skip \n
    return s;
  }
  u32le() {
    const b = this.take(4);
    return b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24);
  }
  u64le() {
    const b = this.take(8);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
    return v;
  }
  push(v) { this.stack.push(v); }
  pop() { return this.stack.pop(); }
  mark() { this.marks.push(this.stack.length); }
  popMark() {
    const m = this.marks.pop();
    const items = this.stack.splice(m);
    return items;
  }
}

// Parse to a nested tree of { t: 'list'|'dict'|'tuple'|'int'|... }
function parse(buf) {
  const r = new PickleReader(buf);
  const result = readOps(r);
  return result;
}

function readOps(r) {
  for (;;) {
    const op = r.u8();
    switch (op) {
      case 0x80: { // PROTO
        const proto = r.u8();
        r.proto = proto;
        continue;
      }
      case 0x95: { // FRAME
        const sz = r.u64le();
        continue; // framing only affects streaming; content follows
      }
      case 0x2e: { // STOP
        if (r.stack.length !== 1) throw new Error(`pickle stack depth ${r.stack.length} at STOP`);
        return r.stack[0];
      }
      case 0x28: r.mark(); continue; // MARK
      case 0x4e: r.push(null); continue; // NONE
      case 0x88: r.push(true); continue; // NEWTRUE
      case 0x89: r.push(false); continue; // NEWFALSE
      case 0x4b: { // BININT1
        r.push(r.u8());
        continue;
      }
      case 0x4a: { // BININT (4-byte signed)
        const v = r.u32le() | 0;
        r.push(v);
        continue;
      }
      case 0x4d: { // BININT2
        const v = r.u8() | (r.u8() << 8);
        r.push(v);
        continue;
      }
      case 0x8a: { // LONG1
        const n = r.u8();
        const b = r.take(n);
        r.push(decodeLong(b));
        continue;
      }
      case 0x8b: { // LONG4
        const n = r.u32le();
        const b = r.take(n);
        r.push(decodeLong(b));
        continue;
      }
      case 0x47: { // BINFLOAT (8-byte big-endian)
        const b = r.take(8);
        const v = bufToFloatBE(b);
        r.push({ __pfloat: v });
        continue;
      }
      case 0x46: { // FLOAT (text)
        const s = r.line();
        r.push({ __pfloat: parseFloat(s) });
        continue;
      }
      case 0x49: { // INT (text; may be bool encodings "01"/"00")
        const s = r.line();
        if (s === '01') r.push(true);
        else if (s === '00') r.push(false);
        else r.push(parseInt(s, 10));
        continue;
      }
      case 0x4c: { // LONG (text)
        let s = r.line();
        s = s.replace(/L$/, '');
        r.push(parseBigIntText(s));
        continue;
      }
      case 0x58: { // BINUNICODE
        const n = r.u32le();
        r.push(r.take(n).toString('utf8'));
        continue;
      }
      case 0x8c: { // SHORT_BINUNICODE
        const n = r.u8();
        r.push(r.take(n).toString('utf8'));
        continue;
      }
      case 0x8d: { // BINUNICODE8
        const n = Number(r.u64le());
        r.push(r.take(n).toString('utf8'));
        continue;
      }
      case 0x54: { // BINSTRING (py2 str)
        const n = r.u32le();
        r.push({ __py2str: r.take(n).toString('latin1') });
        continue;
      }
      case 0x55: { // SHORT_BINSTRING
        const n = r.u8();
        r.push({ __py2str: r.take(n).toString('latin1') });
        continue;
      }
      case 0x56: { // UNICODE (text utf-8 escaped)
        const s = r.line();
        r.push(unescape(s)); // legacy py2 unicode literal
        continue;
      }
      case 0x42: { // BINBYTES
        const n = r.u32le();
        r.push({ __bytes: r.take(n).toString('base64') });
        continue;
      }
      case 0x43: { // SHORT_BINBYTES
        const n = r.u8();
        r.push({ __bytes: r.take(n).toString('base64') });
        continue;
      }
      case 0x8e: { // BINBYTES8
        const n = Number(r.u64le());
        r.push({ __bytes: r.take(n).toString('base64') });
        continue;
      }
      case 0x5d: r.push({ t: 'list', items: [] }); continue; // EMPTY_LIST
      case 0x29: r.push({ t: 'tuple', items: [] }); continue; // EMPTY_TUPLE
      case 0x7d: r.push({ t: 'dict', entries: [] }); continue; // EMPTY_DICT
      case 0x8f: r.push({ t: 'set', items: [] }); continue; // EMPTY_SET
      case 0x71: { // BINPUT
        const idx = r.u8();
        r.memo[idx] = r.stack[r.stack.length - 1];
        continue;
      }
      case 0x72: { // LONG_BINPUT
        const idx = r.u32le();
        r.memo[idx] = r.stack[r.stack.length - 1];
        continue;
      }
      case 0x94: { // MEMOIZE
        r.memo[Object.keys(r.memo).length] = r.stack[r.stack.length - 1];
        continue;
      }
      case 0x68: { // BINGET
        const idx = r.u8();
        r.push(r.memo[idx]);
        continue;
      }
      case 0x6a: { // LONG_BINGET
        const idx = r.u32le();
        r.push(r.memo[idx]);
        continue;
      }
      case 0x61: { // APPEND
        const v = r.pop();
        const lst = r.pop();
        lst.items.push(v);
        continue;
      }
      case 0x65: { // APPENDS
        const items = r.popMark();
        const lst = r.stack[r.stack.length - 1];
        for (const item of items) lst.items.push(item);
        continue;
      }
      case 0x6c: { // LIST
        r.push({ t: 'list', items: r.popMark() });
        continue;
      }
      case 0x74: { // TUPLE (from mark)
        r.push({ t: 'tuple', items: r.popMark() });
        continue;
      }
      case 0x85: { // TUPLE1
        const a = r.pop();
        r.push({ t: 'tuple', items: [a] });
        continue;
      }
      case 0x86: { // TUPLE2
        const b = r.pop(), a = r.pop();
        r.push({ t: 'tuple', items: [a, b] });
        continue;
      }
      case 0x87: { // TUPLE3
        const c = r.pop(), b = r.pop(), a = r.pop();
        r.push({ t: 'tuple', items: [a, b, c] });
        continue;
      }
      case 0x64: { // DICT
        const items = r.popMark();
        const entries = [];
        for (let i = 0; i + 1 < items.length; i += 2) entries.push([items[i], items[i + 1]]);
        r.push({ t: 'dict', entries });
        continue;
      }
      case 0x73: { // SETITEM
        const v = r.pop(), k = r.pop();
        const d = r.stack[r.stack.length - 1];
        d.entries.push([k, v]);
        continue;
      }
      case 0x75: { // SETITEMS
        const items = r.popMark();
        const d = r.stack[r.stack.length - 1];
        for (let i = 0; i + 1 < items.length; i += 2) d.entries.push([items[i], items[i + 1]]);
        continue;
      }
      case 0x90: { // ADDITEMS
        const items = r.popMark();
        const s = r.stack[r.stack.length - 1];
        for (const item of items) s.items.push(item);
        continue;
      }
      case 0x63: { // GLOBAL (text): "module\nname\n"
        const mod = r.line();
        const name = r.line();
        r.push({ t: 'global', module: mod, name });
        continue;
      }
      case 0x93: { // STACK_GLOBAL: stack has [name, module] (unicode)
        const name = r.pop();
        const mod = r.pop();
        r.push({ t: 'global', module: mod, name });
        continue;
      }
      case 0x52: { // REDUCE: stack [callable, args-tuple] -> object
        const args = r.pop();
        const callable = r.pop();
        r.push({ t: 'obj', callable, args: args && args.t === 'tuple' ? args.items : args });
        continue;
      }
      case 0x6f: { // NEWOBJ (proto 2+)
        const args = r.pop();
        const cls = r.pop();
        r.push({ t: 'newobj', cls, args: args && args.t === 'tuple' ? args.items : args });
        continue;
      }
      case 0x62: { // BUILD (proto 1+): state dict on stack applies to obj below
        const state = r.pop();
        const obj = r.stack[r.stack.length - 1];
        if (!obj.state) obj.state = state;
        else if (obj.state && obj.state.t === 'dict' && state && state.t === 'dict') {
          for (const e of state.entries) obj.state.entries.push(e);
        } else {
          obj.state = state; // overwrite (slot/tuple-state)
        }
        continue;
      }
      case 0x7c: { // INST (proto 0/1): "module\nname\n" then args from mark
        const mod = r.line();
        const name = r.line();
        const args = r.popMark();
        r.push({ t: 'obj', callable: { t: 'global', module: mod, name }, args });
        continue;
      }
      case 0x6f2: throw new Error('unsupported opcode 0x6f2');
      case 0x50: { // PERSID
        const id = r.line();
        r.push({ t: 'persid', id });
        continue;
      }
      case 0x51: { // BINPERSID
        const id = r.pop();
        r.push({ t: 'persid', id });
        continue;
      }
      case 0x92: { // NEWOBJ_EX (proto 4)
        const kwargs = r.pop();
        const args = r.pop();
        const cls = r.pop();
        r.push({ t: 'newobjex', cls, args: args?.items, kwargs: kwargs?.entries });
        continue;
      }
      case 0x81: { // NEWTRUE? no: EXT1
        continue;
      }
      case 0x82: continue; // EXT2
      case 0x83: continue; // EXT4
      default:
        throw new Error(`unsupported pickle opcode 0x${op.toString(16)} at ${r.pos - 1}`);
    }
  }
}

function decodeLong(bytes) {
  // Python pickle LONG1/LONG4: little-endian two's complement
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
  if (bytes.length > 0 && bytes[bytes.length - 1] & 0x80) {
    v -= 1n << BigInt(bytes.length * 8);
  }
  return v;
}

function parseBigIntText(s) {
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  let v = 0n;
  for (const ch of body) {
    if (ch < '0' || ch > '9') break;
    v = v * 10n + BigInt(ch);
  }
  return neg ? -v : v;
}

function bufToFloatBE(b) {
  // DataView big-endian double
  const dv = new DataView(new ArrayBuffer(8));
  for (let i = 0; i < 8; i++) dv.setUint8(i, b[i]);
  return dv.getFloat64(0);
}

// ---------- dump ----------

function dump(value, protocol = 2) {
  const parts = [];
  const w = (b) => parts.push(Buffer.from([b]));
  const wb = (bytes) => parts.push(bytes);
  w(0x80);
  w(protocol);
  emitValue(value, {
    w, wb, memo: new Map(), memoIdx: 0,
  });
  w(0x2e); // STOP
  return Buffer.concat(parts);
}

function emitValue(v, ctx) {
  const { w, wb } = ctx;
  if (v === null) { w(0x4e); return; }
  if (v === true) { w(0x88); return; }
  if (v === false) { w(0x89); return; }
  if (typeof v === 'number') {
    if (Number.isInteger(v)) {
      if (v >= 0 && v <= 0xff) { w(0x4b); w(v); return; }
      if (v >= 0 && v <= 0xffff) { w(0x4d); w(v & 0xff); w((v >> 8) & 0xff); return; }
      w(0x4a);
      for (let i = 0; i < 4; i++) w((v >> (8 * i)) & 0xff);
      return;
    }
    emitFloat(v, ctx);
    return;
  }
  if (typeof v === 'bigint') {
    // LONG1
    const bytes = encodeLong(v);
    w(0x8a);
    w(bytes.length);
    wb(bytes);
    return;
  }
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    if (b.length < 256) { w(0x8c); w(b.length); wb(b); }
    else { w(0x58); for (let i = 0; i < 4; i++) w((b.length >> (8 * i)) & 0xff); wb(b); }
    return;
  }
  if (v.__pfloat !== undefined) { emitFloat(v.__pfloat, ctx); return; }
  if (v.__py2str !== undefined) {
    const b = Buffer.from(v.__py2str, 'latin1');
    w(0x55); w(b.length); wb(b);
    return;
  }
  if (v.__bytes !== undefined) {
    const b = Buffer.from(v.__bytes, 'base64');
    w(0x43); w(b.length); wb(b);
    return;
  }
  if (v.t === 'list' || Array.isArray(v)) {
    const items = Array.isArray(v) ? v : v.items;
    w(0x5d); // EMPTY_LIST
    memoize(v, ctx);
    w(0x28); // MARK
    for (const item of items) emitValue(item, ctx);
    w(0x65); // APPENDS
    return;
  }
  if (v.t === 'tuple') {
    if (v.items.length === 0) { w(0x29); return; }
    if (v.items.length === 1) { emitValue(v.items[0], ctx); w(0x85); memoize(v, ctx); return; }
    if (v.items.length === 2) { emitValue(v.items[0], ctx); emitValue(v.items[1], ctx); w(0x86); memoize(v, ctx); return; }
    if (v.items.length === 3) { emitValue(v.items[0], ctx); emitValue(v.items[1], ctx); emitValue(v.items[2], ctx); w(0x87); memoize(v, ctx); return; }
    w(0x28);
    for (const item of v.items) emitValue(item, ctx);
    w(0x74);
    memoize(v, ctx);
    return;
  }
  if (v.t === 'dict') {
    w(0x7d); // EMPTY_DICT
    memoize(v, ctx);
    w(0x28); // MARK
    for (const [k, val] of v.entries) { emitValue(k, ctx); emitValue(val, ctx); }
    w(0x75); // SETITEMS
    return;
  }
  if (v.t === 'set') {
    w(0x8f);
    memoize(v, ctx);
    w(0x28);
    for (const item of v.items) emitValue(item, ctx);
    w(0x90);
    return;
  }
  if (v.t === 'global') {
    w(0x63);
    wb(Buffer.from(v.module + '\n', 'latin1'));
    wb(Buffer.from(v.name + '\n', 'latin1'));
    return;
  }
  if (v.t === 'obj' || v.t === 'newobj') {
    emitValue(v.callable ?? v.cls, ctx);
    emitTuple(v.args, ctx);
    w(0x52); // REDUCE
    memoize(v, ctx);
    if (v.state !== undefined) { emitValue(v.state, ctx); w(0x62); }
    return;
  }
  if (v.t === 'newobjex') {
    emitValue(v.cls, ctx);
    emitTuple(v.args, ctx);
    emitDictEntries(v.kwargs, ctx);
    w(0x92);
    memoize(v, ctx);
    return;
  }
  if (v.t === 'persid') {
    emitValue(v.id, ctx);
    w(0x51);
    return;
  }
  throw new Error(`cannot emit ${JSON.stringify(v).slice(0, 80)}`);
}

function emitTuple(items, ctx) {
  if (!Array.isArray(items)) { emitValue(items, ctx); return; }
  if (items.length === 0) { ctx.w(0x29); return; }
  ctx.w(0x28);
  for (const item of items) emitValue(item, ctx);
  ctx.w(0x74);
}

function emitDictEntries(entries, ctx) {
  ctx.w(0x7d);
  ctx.w(0x28);
  for (const [k, v] of entries) { emitValue(k, ctx); emitValue(v, ctx); }
  ctx.w(0x75);
}

function emitFloat(v, ctx) {
  ctx.w(0x47);
  const buf = Buffer.alloc(8);
  const dv = new DataView(buf.buffer);
  dv.setFloat64(0, v, false); // big-endian
  ctx.wb(buf);
}

function memoize(v, ctx) {
  if (!ctx.memo.has(v)) ctx.memo.set(v, ctx.memoIdx++);
}

function encodeLong(v) {
  const neg = v < 0n;
  let m = neg ? -v : v;
  const bytes = [];
  while (m > 0n) { bytes.push(Number(m & 0xffn)); m >>= 8n; }
  if (bytes.length === 0) bytes.push(0);
  if (bytes[bytes.length - 1] & 0x80) {
    bytes.push(neg ? 0xff : 0x00);
  } else if (neg) {
    bytes.push(0xff);
  }
  return Buffer.from(bytes);
}

// ---------- Ren'Py helpers ----------

// Ren'Py save log is (roots, log) where roots is a dict of store variables.
function getRootDict(tree) {
  if (tree && tree.t === 'tuple' && tree.items.length >= 1 && tree.items[0]?.t === 'dict') {
    return tree.items[0];
  }
  return null;
}

module.exports = { parse, dump, getRootDict, decodeLong, encodeLong };
