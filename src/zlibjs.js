// Pure-JS zlib stream inflate + stored-block deflate (zlib wrapper).
// Used in the browser bundle so MZ saves work without pako. Decompression
// is a full DEFLATE (RFC 1951) inflate inside a zlib (RFC 1950) container;
// compression emits stored blocks, which every inflater accepts.

'use strict';

// ---- inflate ----

function inflateRaw(data) {
  let pos = 0;
  const out = [];
  let outBuf = new Uint8Array(1 << 16);
  let outLen = 0;

  function ensureOut(n) {
    if (outLen + n <= outBuf.length) return;
    let newLen = outBuf.length * 2;
    while (newLen < outLen + n) newLen *= 2;
    const nb = new Uint8Array(newLen);
    nb.set(outBuf.subarray(0, outLen));
    outBuf = nb;
  }

  const bitReader = () => {
    let bitbuf = 0;
    let bitcnt = 0;
    return {
      bits(n) {
        while (bitcnt < n) {
          if (pos >= data.length) throw new Error('deflate stream truncated');
          bitbuf |= data[pos++] << bitcnt;
          bitcnt += 8;
        }
        const v = bitbuf & ((1 << n) - 1);
        bitbuf >>= n;
        bitcnt -= n;
        return v;
      },
      alignByte() {
        bitbuf = 0;
        bitcnt = 0;
      },
      byte() {
        if (bitcnt >= 8) { const v = bitbuf & 0xff; bitbuf >>= 8; bitcnt -= 8; return v; }
        if (pos >= data.length) throw new Error('deflate stream truncated');
        return data[pos++];
      },
      get bitcount() { return bitcnt; },
    };
  };
  const br = bitReader();

  const lenBase = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const lenExtra = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const distBase = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const distExtra = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  function buildHuffman(lengths) {
    // returns decode table {counts, symbols}
    const maxLen = 15;
    const counts = new Array(maxLen + 1).fill(0);
    for (const l of lengths) counts[l]++;
    counts[0] = 0;
    const offs = new Array(maxLen + 2).fill(0);
    for (let i = 1; i <= maxLen; i++) offs[i + 1] = offs[i] + counts[i];
    const symbols = new Array(lengths.length);
    for (let sym = 0; sym < lengths.length; sym++) {
      if (lengths[sym] !== 0) symbols[offs[lengths[sym]]++] = sym;
    }
    return { counts, symbols, maxLen: lengths.length };
  }

  function decodeSym(h) {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= br.bits(1);
      const count = h.counts[len];
      if (code - first < count) return h.symbols[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('invalid huffman code');
  }

  function emit(b) {
    ensureOut(1);
    outBuf[outLen++] = b;
  }

  function emitBack(dist, len) {
    if (dist > outLen) throw new Error('invalid backreference distance');
    ensureOut(len);
    let from = outLen - dist;
    for (let i = 0; i < len; i++) {
      outBuf[outLen] = outBuf[from++];
      outLen++;
    }
  }

  // fixed huffman tables
  const fixedLitLengths = new Array(288);
  for (let i = 0; i < 144; i++) fixedLitLengths[i] = 8;
  for (let i = 144; i < 256; i++) fixedLitLengths[i] = 9;
  for (let i = 256; i < 280; i++) fixedLitLengths[i] = 7;
  for (let i = 280; i < 288; i++) fixedLitLengths[i] = 8;
  const fixedDistLengths = new Array(30).fill(5);
  const fixedLit = buildHuffman(fixedLitLengths);
  const fixedDist = buildHuffman(fixedDistLengths);

  for (;;) {
    const final = br.bits(1);
    const type = br.bits(2);
    if (type === 0) {
      // stored block
      br.alignByte();
      const len = br.byte() | (br.byte() << 8);
      const nlen = br.byte() | (br.byte() << 8);
      if ((len ^ 0xffff) !== nlen) throw new Error('stored block length mismatch');
      ensureOut(len);
      for (let i = 0; i < len; i++) emit(br.byte());
    } else if (type === 1 || type === 2) {
      let lit, dist;
      if (type === 1) {
        lit = fixedLit;
        dist = fixedDist;
      } else {
        const hlit = br.bits(5) + 257;
        const hdist = br.bits(5) + 1;
        const hclen = br.bits(4) + 4;
        const clenOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
        const clen = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) clen[clenOrder[i]] = br.bits(3);
        const clenH = buildHuffman(clen);
        const lengths = [];
        while (lengths.length < hlit + hdist) {
          const sym = decodeSym(clenH);
          if (sym < 16) lengths.push(sym);
          else if (sym === 16) {
            const prev = lengths[lengths.length - 1];
            const rep = 3 + br.bits(2);
            for (let i = 0; i < rep; i++) lengths.push(prev);
          } else if (sym === 17) {
            const rep = 3 + br.bits(3);
            for (let i = 0; i < rep; i++) lengths.push(0);
          } else {
            const rep = 11 + br.bits(7);
            for (let i = 0; i < rep; i++) lengths.push(0);
          }
        }
        lit = buildHuffman(lengths.slice(0, hlit));
        dist = buildHuffman(lengths.slice(hlit, hlit + hdist));
      }
      for (;;) {
        const sym = decodeSym(lit);
        if (sym < 256) emit(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          const len = lenBase[li] + br.bits(lenExtra[li]);
          const dsym = decodeSym(dist);
          const d = distBase[dsym] + br.bits(distExtra[dsym]);
          emitBack(d, len);
        }
      }
    } else {
      throw new Error('invalid deflate block type');
    }
    if (final) break;
  }
  return outBuf.subarray(0, outLen);
}

// zlib container (RFC 1950): 2-byte header + deflate + 4-byte adler32
function inflateSync(buf) {
  const u8 = toU8(buf);
  if (u8.length < 6) throw new Error('zlib stream too short');
  const cmf = u8[0];
  const flg = u8[1];
  if ((cmf & 0x0f) !== 8) throw new Error('zlib: not deflate');
  if (((cmf << 8) | flg) % 31 !== 0) throw new Error('zlib: bad header check');
  if (flg & 0x20) throw new Error('zlib: preset dictionary unsupported');
  const raw = u8.subarray(2, u8.length - 4);
  const out = inflateRaw(raw);
  // verify adler32
  const expect = (u8[u8.length - 4] * 0x1000000 + u8[u8.length - 3] * 0x10000 + u8[u8.length - 2] * 0x100 + u8[u8.length - 1]) >>> 0;
  const got = adler32(out);
  if (expect !== got) throw new Error('zlib: adler32 mismatch');
  return out;
}

function deflateSyncStored(buf) {
  const u8 = toU8(buf);
  const parts = [];
  // zlib header
  parts.push(new Uint8Array([0x78, 0x01]));
  // stored deflate blocks (max 65535 per block)
  let off = 0;
  if (u8.length === 0) {
    parts.push(new Uint8Array([0x01, 0x00, 0x00, 0xff, 0xff]));
  }
  while (off < u8.length) {
    const n = Math.min(65535, u8.length - off);
    const final = off + n >= u8.length ? 1 : 0;
    const header = new Uint8Array(5);
    header[0] = final;
    header[1] = n & 0xff;
    header[2] = (n >> 8) & 0xff;
    header[3] = (~n) & 0xff;
    header[4] = ((~n) >> 8) & 0xff;
    parts.push(header, u8.subarray(off, off + n));
    off += n;
  }
  const adler = adler32(u8);
  parts.push(new Uint8Array([(adler >>> 24) & 0xff, (adler >>> 16) & 0xff, (adler >>> 8) & 0xff, adler & 0xff]));
  return concatU8(parts);
}

function deflateRawSyncStored(buf) {
  const u8 = toU8(buf);
  const parts = [];
  let off = 0;
  if (u8.length === 0) parts.push(new Uint8Array([0x01, 0x00, 0x00, 0xff, 0xff]));
  while (off < u8.length) {
    const n = Math.min(65535, u8.length - off);
    const final = off + n >= u8.length ? 1 : 0;
    const header = new Uint8Array([final, n & 0xff, (n >> 8) & 0xff, (~n) & 0xff, ((~n) >> 8) & 0xff]);
    parts.push(header, u8.subarray(off, off + n));
    off += n;
  }
  return concatU8(parts);
}

function inflateRawSync(buf) {
  return inflateRaw(toU8(buf));
}

function gunzipSync(buf) {
  const u8 = toU8(buf);
  if (u8[0] !== 0x1f || u8[1] !== 0x8b) throw new Error('not gzip');
  const flg = u8[3];
  let p = 10;
  if (flg & 4) { // FEXTRA
    const xlen = u8[p] | (u8[p + 1] << 8);
    p += 2 + xlen;
  }
  if (flg & 8) { // FNAME
    while (u8[p] !== 0) p++;
    p++;
  }
  if (flg & 16) { // FCOMMENT
    while (u8[p] !== 0) p++;
    p++;
  }
  if (flg & 2) p += 2; // FHCRC
  // deflate data until 8-byte trailer (crc32 + isize); we don't know exact
  // end, but raw inflate stops at final block.
  const out = inflateRaw(u8.subarray(p, u8.length - 8));
  return out;
}

function gzipSync(buf) {
  const u8 = toU8(buf);
  const header = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
  const body = deflateRawSyncStored(u8);
  const crc = crc32(u8);
  const size = u8.length;
  // gzip trailer: crc32 + isize, both LITTLE-endian
  const trailer = new Uint8Array([crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, (crc >>> 24) & 0xff,
    size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff]);
  return concatU8([header, body, trailer]);
}

function adler32(u8) {
  let a = 1, b = 0;
  for (let i = 0; i < u8.length; i++) {
    a = (a + u8[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function crc32(u8) {
  let c = ~0;
  for (let i = 0; i < u8.length; i++) {
    c ^= u8[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function toU8(buf) {
  if (buf instanceof Uint8Array) return buf;
  if (Buffer.isBuffer(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return new Uint8Array(buf);
}

function concatU8(parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

module.exports = {
  inflateSync, deflateSync: deflateSyncStored,
  inflateRawSync, deflateRawSync: deflateRawSyncStored,
  gunzipSync, gzipSync, adler32, crc32, inflateRaw,
};
