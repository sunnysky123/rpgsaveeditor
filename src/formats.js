// Format detection + conversion pipeline for all supported save types.
// Zero dependencies: node:zlib for MZ deflate, pure JS for the rest.

'use strict';

const zlib = require('node:zlib');

// Normalize zlib output to a Buffer that supports toString(enc) in both
// Node (native Buffer) and the browser (PolyBuffer). zlibjs returns plain
// Uint8Array whose toString() is not a text decode, so always wrap.
function asBuffer(u8) { return Buffer.from(u8); }
const marshal = require('./marshal.js');
const rpgmaker = require('./rpgmaker.js');
const lzstring = require('./lzstring.js');
const pickle = require('./pickle.js');

const EXT_HINTS = {
  rvdata2: 'rpgmaker-marshall',
  rvdata: 'rpgmaker-marshall',
  rxdata: 'rpgmaker-marshall',
  rpgsave: 'rpgmaker-mv',
  rmmzsave: 'rpgmaker-mz',
  save: 'renpy',
  rpy: 'renpy', // persistent.rpy? actually persistent data
  json: 'json',
  gz: 'gzip',
  zlib: 'zlib',
};

function ext(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function looksLikeBase64Text(text) {
  return /^[A-Za-z0-9+/=\s]+$/.test(text.slice(0, 4096));
}

// Detect the format of a save file. Returns { format, meta } or throws.
function detect(buf, filename) {
  const e = ext(filename);
  const hint = EXT_HINTS[e];

  // 1. ZIP-based (Ren'Py .save, or .rmmzsave if zipped by some games?)
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    return { format: 'renpy', meta: {} };
  }

  // 2. Ruby Marshal magic
  if (buf.length >= 2 && buf[0] === 4 && buf[1] === 8) {
    try {
      marshal.parse(buf);
      return { format: 'rpgmaker-marshall', meta: { ext: e } };
    } catch {
      // fall through: not valid marshal
    }
  }

  // 3. gzip
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      const inner = asBuffer(zlib.gunzipSync(buf));
      const sub = detect(inner, filename + '.inner');
      return { format: 'gzip', meta: { inner: sub } };
    } catch {
      /* not gzip */
    }
  }

  // 4. raw zlib stream (RPG Maker MZ pako.deflate default = zlib format)
  if (buf.length > 2) {
    try {
      const inner = asBuffer(zlib.inflateSync(buf));
      // MZ save: JSON inside zlib
      const text = inner.toString('utf8').trimStart();
      if (text.startsWith('{') || text.startsWith('[') || text === 'null') {
        return { format: 'rpgmaker-mz', meta: {} };
      }
      // Ren'Py pickle inside zlib (some games wrap)
      if (inner[0] === 0x80) {
        return { format: 'zlib-pickle', meta: {} };
      }
      if (buf.length && inner[0] === 4 && inner[1] === 8) {
        return { format: 'zlib-marshal', meta: {} };
      }
      const sub = detect(inner, filename + '.inner');
      if (sub) return { format: 'zlib-' + sub.format, meta: { inner: sub } };
    } catch {
      /* not zlib */
    }
  }

  // 5. Text-based
  const text = buf.toString('utf8');
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed === 'null') {
    try {
      JSON.parse(trimmed);
      return { format: 'json', meta: {} };
    } catch { /* fall through */ }
  }

  // 6. RPG Maker MV: LZString base64 (text that is valid base64 alphabet)
  if (looksLikeBase64Text(text)) {
    const out = lzstring.decompressFromBase64(text.replace(/\s+/g, ''));
    if (out && out.trimStart().startsWith('{')) {
      try {
        JSON.parse(out.trim());
        return { format: 'rpgmaker-mv', meta: {} };
      } catch { /* not json inside */ }
    }
  }

  // 7. Raw pickle (Ren'Py persistent or stripped saves)
  if (buf.length > 2 && buf[0] === 0x80) {
    try {
      pickle.parse(buf);
      return { format: 'pickle', meta: {} };
    } catch { /* fall through */ }
  }

  if (hint) throw new Error(`文件扩展名 .${e} 提示 ${hint}，但内容无法识别`);
  throw new Error('无法识别存档格式');
}

// ---------- per-format load/save ----------

// Load: returns { format, tree, raw } where tree is a plain editable structure.

function loadRpgmakerMarshall(buf) {
  const root = marshal.parse(buf);
  const syms = collectSyms(root);
  const tree = rpgmaker.toJsonable(root, null);
  return { kind: 'marshal-tree', tree, syms };
}

function collectSyms(root) {
  const syms = new Map();
  walkSyms(root, syms);
  return syms;
}

function walkSyms(v, syms) {
  if (!v || typeof v !== 'object') return;
  if (v.__symbol) {
    const name = Buffer.from(v.name).toString('utf8');
    if (!syms.has(name)) syms.set(name, v);
  }
  if (v.ivars instanceof Map) for (const [k, val] of v.ivars) { walkSyms(k, syms); walkSyms(val, syms); }
  if (v.__object) { walkSyms(v.classPath, syms); }
  if (v.__array) v.items.forEach((i) => walkSyms(i, syms));
  if (v.__hash) v.pairs.forEach(([k, val]) => { walkSyms(k, syms); walkSyms(val, syms); });
  if (v.__struct) { walkSyms(v.classPath, syms); v.members.forEach(([n, val]) => { walkSyms(n, syms); walkSyms(val, syms); }); }
  if (v.__userdef || v.__data) { walkSyms(v.classPath, syms); }
  if (v.__usrmarshal) { walkSyms(v.classPath, syms); walkSyms(v.data, syms); }
}

function saveRpgmakerMarshall(loaded) {
  // Reuse collected symbols so classPath/ivar symbols map to same objects
  const root = rpgmaker.toMarshal(loaded.tree, loaded.syms);
  return marshal.dump(root);
}

function loadRpgmakerMV(buf) {
  const text = buf.toString('utf8').replace(/\s+/g, '');
  const json = lzstring.decompressFromBase64(text);
  if (json == null) throw new Error('MV 存档解压失败');
  const tree = JSON.parse(json);
  return { kind: 'json', tree };
}

function saveRpgmakerMV(loaded) {
  const json = JSON.stringify(loaded.tree);
  return Buffer.from(lzstring.compressToBase64(json), 'utf8');
}

function loadRpgmakerMZ(buf) {
  const inner = asBuffer(zlib.inflateSync(buf));
  const tree = JSON.parse(inner.toString('utf8'));
  return { kind: 'json', tree };
}

function saveRpgmakerMZ(loaded) {
  const json = JSON.stringify(loaded.tree);
  // pako.deflate level 1 (StorageManager.jsonToZip)
  return zlib.deflateSync(Buffer.from(json, 'utf8'), { level: 1 });
}

function loadJSON(buf) {
  return { kind: 'json', tree: JSON.parse(buf.toString('utf8')) };
}
function saveJSON(loaded) {
  return Buffer.from(JSON.stringify(loaded.tree), 'utf8');
}

// Ren'Py: ZIP with 'log' (pickle of (roots, log)), 'json', 'extra_info',
// 'renpy_version', 'screenshot.png', 'signatures'.
function loadRenpy(buf) {
  const Zip = require('./zip.js');
  const zip = Zip.read(buf);
  const logEntry = zip.find((en) => en.name === 'log');
  if (!logEntry) throw new Error('Ren\'Py 存档缺少 log 条目');
  const logData = logEntry.data;
  const tree = pickle.parse(logData);
  const meta = {
    otherEntries: zip.filter((en) => en.name !== 'log').map((en) => en.name),
    keepRaw: zip,
  };
  return { kind: 'renpy', tree, meta };
}

function saveRenpy(loaded) {
  const Zip = require('./zip.js');
  const logData = pickle.dump(loaded.tree, 2);
  const zip = loaded.meta.keepRaw;
  // The log data changed, so existing signatures no longer verify. Keep them
  // (Ren'Py asks the player to confirm once) unless the user opted to strip.
  let entries = [];
  for (const e of zip) {
    if (e.name === 'log') entries.push({ name: 'log', data: logData });
    else if (e.name === 'signatures' && loaded.meta.stripSignatures) continue;
    else entries.push({ name: e.name, data: e.data });
  }
  return Zip.build(entries);
}

function loadPickle(buf) {
  return { kind: 'pickle', tree: pickle.parse(buf) };
}
function savePickle(loaded) {
  return pickle.dump(loaded.tree, 2);
}

// ---------- public API ----------

function load(buf, filename) {
  const det = detect(buf, filename);
  switch (det.format) {
    case 'rpgmaker-marshall': {
      const l = loadRpgmakerMarshall(buf);
      l.saveAs = 'marshal';
      return { format: 'RPG Maker XP/VX/VX Ace (Marshal)', editor: 'tree', loaded: l, det };
    }
    case 'rpgmaker-mv': {
      const l = loadRpgmakerMV(buf);
      l.saveAs = 'mv';
      return { format: 'RPG Maker MV (LZString)', editor: 'json', loaded: l, det };
    }
    case 'rpgmaker-mz': {
      const l = loadRpgmakerMZ(buf);
      l.saveAs = 'mz';
      return { format: 'RPG Maker MZ (zlib JSON)', editor: 'json', loaded: l, det };
    }
    case 'json': {
      const l = loadJSON(buf);
      l.saveAs = 'json';
      return { format: 'JSON 文本', editor: 'json', loaded: l, det };
    }
    case 'renpy': {
      const l = loadRenpy(buf);
      l.saveAs = 'renpy';
      return { format: "Ren'Py (ZIP+pickle)", editor: 'renpy', loaded: l, det };
    }
    case 'pickle': {
      const l = loadPickle(buf);
      l.saveAs = 'pickle';
      return { format: 'Python pickle', editor: 'pickle', loaded: l, det };
    }
    case 'gzip': {
      const inner = asBuffer(zlib.gunzipSync(buf));
      const l = load(inner, filename + '.inner');
      return { format: `gzip → ${l.format}`, editor: l.editor, loaded: l.loaded, det, wrap: 'gzip' };
    }
    default:
      throw new Error(`暂不支持的格式 ${det.format}`);
  }
}

function save(loaded, wrap) {
  let out;
  switch (loaded.saveAs || loaded.kind) {
    case 'marshal': out = saveRpgmakerMarshall(loaded); break;
    case 'mv': out = saveRpgmakerMV(loaded); break;
    case 'mz': out = saveRpgmakerMZ(loaded); break;
    case 'marshal-tree': out = saveRpgmakerMarshall(loaded); break;
    case 'json': out = saveJSON(loaded); break;
    case 'renpy': out = saveRenpy(loaded); break;
    case 'pickle': out = savePickle(loaded); break;
    default: throw new Error(`unknown loaded kind ${loaded.saveAs || loaded.kind}`);
  }
  if (wrap === 'gzip') out = asBuffer(zlib.gzipSync(out));
  return out;
}

module.exports = {
  detect, load, save,
  // exposed for tests
  loadRpgmakerMarshall, saveRpgmakerMarshall,
  loadRpgmakerMV, saveRpgmakerMV,
  loadRpgmakerMZ, saveRpgmakerMZ,
  loadRenpy, saveRenpy, loadPickle, savePickle,
};
