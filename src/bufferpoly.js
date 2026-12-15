// Minimal Buffer polyfill for the browser bundle. Only implements the APIs
// used by the save-editor engines (from, alloc, isBuffer, concat,
// toString('utf8'|'latin1'|'base64'|'hex'|'ascii'|'binary'), compare, equals, subarray).
// In Node the native Buffer is used instead.

'use strict';

function checkEncoding(enc) {
  const e = (enc || 'utf8').toLowerCase();
  if (['utf8', 'utf-8', 'latin1', 'binary', 'base64', 'hex', 'ascii', 'us-ascii'].includes(e)) return e;
  return 'utf8';
}

const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8Decode(u8) {
  if (textDecoder) return textDecoder.decode(u8);
  // fallback: naive UTF-8 decode
  let s = '';
  for (let i = 0; i < u8.length;) {
    const c = u8[i];
    if (c < 0x80) { s += String.fromCharCode(c); i++; }
    else if (c < 0xE0) { s += String.fromCharCode(((c & 0x1f) << 6) | (u8[i + 1] & 0x3f)); i += 2; }
    else if (c < 0xF0) { s += String.fromCharCode(((c & 0xf) << 12) | ((u8[i + 1] & 0x3f) << 6) | (u8[i + 2] & 0x3f)); i += 3; }
    else {
      const cp = ((c & 7) << 18) | ((u8[i + 1] & 0x3f) << 12) | ((u8[i + 2] & 0x3f) << 6) | (u8[i + 3] & 0x3f);
      s += String.fromCodePoint(cp - 0x10000 + 0x10000); // surrogate pair
      i += 4;
    }
  }
  return s;
}

function utf8Encode(str) {
  if (textEncoder) return textEncoder.encode(str);
  // naive
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.codePointAt(i);
    if (code > 0xffff) i++;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(out);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

class PolyBuffer extends Uint8Array {
  constructor(arg, encOrOffset, length) {
    if (arg instanceof ArrayBuffer) {
      super(arg, encOrOffset, length);
      return;
    }
    if (arg instanceof Uint8Array) {
      super(arg.length);
      this.set(arg);
      return;
    }
    if (Array.isArray(arg)) {
      super(arg.length);
      for (let i = 0; i < arg.length; i++) this[i] = arg[i] & 0xff;
      return;
    }
    if (typeof arg === 'number') {
      super(arg);
      return;
    }
    if (typeof arg === 'string') {
      const e = checkEncoding(encOrOffset);
      let u8;
      if (e === 'utf8' || e === 'utf-8') u8 = utf8Encode(arg);
      else if (e === 'hex') {
        const clean = arg.length % 2 ? arg + '0' : arg;
        u8 = new Uint8Array(clean.length / 2);
        for (let i = 0; i < u8.length; i++) u8[i] = parseInt(clean.substr(i * 2, 2), 16);
      } else if (e === 'base64') {
        const bin = atob(arg);
        u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      } else { // latin1/ascii/binary
        u8 = new Uint8Array(arg.length);
        for (let i = 0; i < arg.length; i++) u8[i] = arg.charCodeAt(i) & (e === 'ascii' ? 0x7f : 0xff);
      }
      super(u8.length);
      this.set(u8);
      return;
    }
    super(0);
  }
  toString(enc) {
    const e = checkEncoding(enc);
    if (e === 'utf8' || e === 'utf-8') return utf8Decode(this);
    if (e === 'hex') {
      let s = '';
      for (const b of this) s += b.toString(16).padStart(2, '0');
      return s;
    }
    if (e === 'base64') {
      let s = '';
      const n = this.length;
      for (let i = 0; i < n; i += 3) {
        const b0 = this[i];
        const b1 = i + 1 < n ? this[i + 1] : undefined;
        const b2 = i + 2 < n ? this[i + 2] : undefined;
        s += B64[b0 >> 2];
        s += B64[((b0 & 3) << 4) | (b1 === undefined ? 0 : (b1 >> 4))];
        s += b1 === undefined ? '=' : B4(b1, b2);
      }
      function B4(b1, b2) {
        const c = B64[((b1 & 15) << 2) | (b2 === undefined ? 0 : (b2 >> 6))];
        return b2 === undefined ? c + '=' : c + B64[b2 & 63];
      }
      return s;
    }
    // latin1/binary/ascii
    let s = '';
    for (let i = 0; i < this.length; i++) s += String.fromCharCode(this[i]);
    return s;
  }
  subarray(start, end) {
    // Use slice (copy) rather than a view: cross-realm subarray on a
    // subclass can misbehave, and copies are safe for our workloads.
    const u = Uint8Array.prototype.slice.call(this, start, end);
    const out = new PolyBuffer(u.length);
    out.set(u);
    return out;
  }
  static from(arg, enc) {
    return new PolyBuffer(arg, enc);
  }
  static alloc(size, fill) {
    const b = new PolyBuffer(size);
    if (fill !== undefined) b.fill(fill);
    return b;
  }
  static isBuffer(x) { return x instanceof PolyBuffer || x instanceof Uint8Array; }
  static concat(list) {
    let len = 0;
    for (const b of list) len += b.length;
    const out = new PolyBuffer(len);
    let off = 0;
    for (const b of list) { out.set(b, off); off += b.length; }
    return out;
  }
  static compare(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
  }
  equals(other) { return PolyBuffer.compare(this, other) === 0; }
  // Marshal engine uses Buffer.from([b]) chunks
  writeUInt32LE(v, o) { this[o] = v & 0xff; this[o + 1] = (v >>> 8) & 0xff; this[o + 2] = (v >>> 16) & 0xff; this[o + 3] = (v >>> 24) & 0xff; }
  writeUInt16LE(v, o) { this[o] = v & 0xff; this[o + 1] = (v >>> 8) & 0xff; }
  readUInt32LE(o) { return (this[o] | (this[o + 1] << 8) | (this[o + 2] << 16) | (this[o + 3] << 24)) >>> 0; }
  readUInt16LE(o) { return this[o] | (this[o + 1] << 8); }
  copy(target, targetStart, sourceStart, sourceEnd) {
    target.set(this.subarray(sourceStart ?? 0, sourceEnd ?? this.length), targetStart ?? 0);
  }
}

module.exports = PolyBuffer;
if (typeof globalThis !== 'undefined' && typeof globalThis.Buffer === 'undefined') {
  globalThis.Buffer = PolyBuffer;
}
