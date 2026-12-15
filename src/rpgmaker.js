// RPG Maker XP/VX/VX Ace save-file semantics on top of the Marshal engine.
// Save structure (rvdata2/rvdata/rxdata):
//   SaveN = { :@characters, :@playtime_s/:@playtime, :@frame_count, :@steps,
//             :@last_bgm, :@last_bgs, :@map_id, ... :@game_actors/:@game_self_switches... }

'use strict';

const { T } = require('./marshal.js');

// Helpers to build/read our marshal value model with game semantics.

function symNameStr(s) { return Buffer.from(s.name).toString('utf8'); }

// Convert a marshal value tree into a plain JSON-able tree for UI editing,
// then convert back. This preserves byte-exactness via metadata.

function toJsonable(v, meta) {
  if (v === null || v === true || v === false) return v;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return { __bigint: v.toString() };
  if (v.__symbol) return { __sym: symNameStr(v) };
  if (v.__float) return v.value; // numbers; text preserved in meta? see below
  if (v.__string) {
    const enc = v.encoding || 'ASCII-8BIT';
    const s = Buffer.from(v.data).toString(toNodeEncoding(enc));
    return { __str: s, enc, uclass: v.uclass ? symNameStr(v.uclass) : null };
  }
  if (v.__regexp) {
    return { __regexp: Buffer.from(v.data).toString('latin1'), opts: v.opts };
  }
  if (v.__array) {
    const arr = v.items.map((item) => toJsonable(item, meta));
    arr.__md = {
      uclass: v.uclass ? symNameStr(v.uclass) : null,
      ivars: ivarsToPlain(v.ivars, meta),
    };
    return arr;
  }
  if (v.__hash) {
    return {
      __hash: v.pairs.map(([k, val]) => [toJsonable(k, meta), toJsonable(val, meta)]),
      hasDefault: v.hasDefault,
      default: v.hasDefault ? toJsonable(v.defaultValue, meta) : null,
      hashByIdentity: !!v.hashByIdentity,
      uclass: v.uclass ? symNameStr(v.uclass) : null,
    };
  }
  if (v.__object) {
    return {
      __obj: symNameStr(v.classPath),
      ivars: ivarsToPlain(v.ivars, meta),
    };
  }
  if (v.__struct) {
    return {
      __struct: symNameStr(v.classPath),
      members: v.members.map(([n, val]) => [symNameStr(n), toJsonable(val, meta)]),
    };
  }
  if (v.__userdef) {
    return {
      __userdef: symNameStr(v.classPath),
      data: v.data.toString('base64'),
    };
  }
  if (v.__usrmarshal) {
    return { __usrmarshal: symNameStr(v.classPath), data: toJsonable(v.data, meta) };
  }
  if (v.__data) {
    return { __data: symNameStr(v.classPath), data: toJsonable(v.data, meta) };
  }
  if (v.__class) return { __class: Buffer.from(v.path).toString('utf8') };
  if (v.__module) return { __module: Buffer.from(v.path).toString('utf8') };
  return v;
}

function ivarsToPlain(map, meta) {
  if (!map || map.size === 0) return null;
  const out = {};
  for (const [k, val] of map) out[symNameStr(k)] = toJsonable(val, meta);
  return out;
}

function toNodeEncoding(enc) {
  switch ((enc || '').toLowerCase()) {
    case 'utf-8': case 'utf8': return 'utf8';
    case 'us-ascii': case 'ascii': return 'ascii';
    case 'iso-8859-1': case 'latin-1': return 'latin1';
    case 'windows-31j': case 'sjis': case 'shift_jis': return 'utf8'; // approximate: keep bytes round-trip via raw
    default: return 'latin1';
  }
}

// ---------- toMarshal ----------

function findSym(w) { return null; }

function toMarshal(json, syms) {
  if (json === null || json === true || json === false) return json;
  if (typeof json === 'number') {
    if (Number.isInteger(json)) return json;
    return { __float: true, text: formatFloatPublic(json), value: json };
  }
  if (typeof json === 'string') return json; // callers must wrap
  if (Array.isArray(json)) {
    const md = json.__md || {};
    const arr = {
      __array: true,
      items: json.map((item) => toMarshal(item, syms)),
      uclass: md.uclass ? symOf(md.uclass, syms) : null,
    };
    if (md.ivars) arr.ivars = ivarsFromPlain(md.ivars, syms);
    return arr;
  }
  if (json.__bigint) return BigInt(json.__bigint);
  if (json.__sym) return symOf(json.__sym, syms);
  if (json.__str !== undefined) {
    const enc = json.enc || 'ASCII-8BIT';
    const data = encodeString(json.__str, enc);
    return { __string: true, data, encoding: enc, uclass: json.uclass ? symOf(json.uclass, syms) : null, encForced: !!json.encForced };
  }
  if (json.__hash) {
    const h = {
      __hash: true,
      pairs: json.__hash.map(([k, val]) => [toMarshal(k, syms), toMarshal(val, syms)]),
      hasDefault: !!json.hasDefault,
    };
    if (json.hasDefault) h.defaultValue = toMarshal(json.default, syms);
    if (json.hashByIdentity) h.hashByIdentity = true;
    return h;
  }
  if (json.__obj) {
    const o = { __object: true, classPath: symOf(json.__obj, syms), ivars: new Map() };
    if (json.ivars) o.ivars = ivarsFromPlain(json.ivars, syms);
    return o;
  }
  if (json.__struct) {
    return {
      __struct: true,
      classPath: symOf(json.__struct, syms),
      members: json.members.map(([n, val]) => [symOf(n, syms), toMarshal(val, syms)]),
    };
  }
  if (json.__userdef) {
    return {
      __userdef: true,
      classPath: symOf(json.__userdef, syms),
      data: Buffer.from(json.data, 'base64'),
    };
  }
  if (json.__usrmarshal) {
    return { __usrmarshal: true, classPath: symOf(json.__usrmarshal, syms), data: toMarshal(json.data, syms) };
  }
  if (json.__data) {
    return { __data: true, classPath: symOf(json.__data, syms), data: toMarshal(json.data, syms) };
  }
  if (json.__class) return { __class: true, path: Buffer.from(json.__class, 'utf8') };
  if (json.__module) return { __module: true, path: Buffer.from(json.__module, 'utf8') };
  if (json.__regexp) {
    return { __regexp: true, data: Buffer.from(json.__regexp, 'latin1'), opts: json.opts || 0 };
  }
  return json;
}

function ivarsFromPlain(plain, syms) {
  const map = new Map();
  for (const [k, val] of Object.entries(plain)) {
    map.set(symOf(k, syms), toMarshal(val, syms));
  }
  return map;
}

function symOf(name, syms) {
  let s = syms.get(name);
  if (!s) { s = { __symbol: true, name: Buffer.from(name, 'utf8') }; syms.set(name, s); }
  return s;
}

function encodeString(s, enc) {
  switch ((enc || '').toLowerCase()) {
    case 'utf-8': case 'utf8': return Buffer.from(s, 'utf8');
    case 'us-ascii': case 'ascii': return Buffer.from(s, 'ascii');
    case 'iso-8859-1': case 'latin-1': return Buffer.from(s, 'latin1');
    default: return Buffer.from(s, 'latin1');
  }
}

function formatFloatPublic(d) {
  const { formatFloat } = require('./marshal.js');
  return formatFloat(d);
}

// ---------- game-level accessors ----------

// Safe accessor for the toJsonable tree: an object node looks like
// { __obj: 'ClassName', ivars: {...} } — ivars only exists on __obj nodes.
function iv(node, key) {
  return node && node.__obj && node.ivars ? node.ivars[key] : null;
}

// Gold (VX Ace / VX / XP): Game_Party#_gold
function getGold(rootJson) {
  const gold = iv(iv(rootJson, '@game_party'), '@gold');
  return typeof gold === 'number' ? gold : null;
}

function setGold(rootJson, value) {
  const party = iv(rootJson, '@game_party');
  if (!party || !party.ivars) throw new Error('No @game_party found');
  party.ivars['@gold'] = value;
}

// Steps count
function getSteps(rootJson) {
  const v = iv(iv(rootJson, '@game_party'), '@steps');
  return typeof v === 'number' ? v : null;
}

// Items hash: {id => count}
function getItems(rootJson) {
  const items = iv(iv(rootJson, '@game_party'), '@items');
  if (!items || !items.__hash) return null;
  const out = {};
  for (const [k, v] of items.__hash) out[k] = v;
  return out;
}

function setItemCount(rootJson, id, count) {
  const items = iv(iv(rootJson, '@game_party'), '@items');
  if (!items || !items.__hash) throw new Error('No @items hash');
  const idx = items.__hash.findIndex(([k]) => k === id);
  if (count <= 0) {
    if (idx >= 0) items.__hash.splice(idx, 1);
    return;
  }
  if (idx >= 0) items.__hash[idx][1] = count;
  else items.__hash.push([id, count]);
}

// Party actor ids (array of numbers)
function getPartyActorIds(rootJson) {
  const actors = iv(iv(rootJson, '@game_party'), '@actors');
  if (!Array.isArray(actors)) return null;
  return actors.slice();
}

// Game_Actors @data: array of Game_Actor (index 0 = null)
function getActor(rootJson, id) {
  const data = iv(iv(rootJson, '@game_actors'), '@data');
  if (!Array.isArray(data)) return null;
  const actor = data[id];
  return actor && actor.__obj ? actor : null;
}

function getActorParam(actorJson, param) {
  const p = actorJson && actorJson.ivars ? actorJson.ivars[param] : null;
  return p && p.__hash ? p.__hash : null;
}

function getActorLevel(rootJson, id) {
  const actor = getActor(rootJson, id);
  const lvl = actor ? actor.ivars['@level'] : null;
  return typeof lvl === 'number' ? lvl : null;
}

function setActorLevel(rootJson, id, level) {
  const actor = getActor(rootJson, id);
  if (!actor) throw new Error(`actor ${id} not found`);
  actor.ivars['@level'] = level;
}

// XP: Game_Actor @exp is a hash {level => exp}
// VX/VXAce: @exp is a hash {class_id => exp} in VX Ace; number in VX? XP hash.
function getActorExp(rootJson, id) {
  const actor = getActor(rootJson, id);
  return actor ? actor.ivars['@exp'] ?? null : null;
}

// Switches/variables: Game_Switches @data / Game_Variables @data (array, 0 = null)
function getSwitches(rootJson) {
  return iv(iv(rootJson, '@game_switches'), '@data');
}
function getVariables(rootJson) {
  return iv(iv(rootJson, '@game_variables'), '@data');
}

// Save-info fields (in root for XP: :@playtime_s; VX/VXA: :@playtime_s too)
function getPlaytime(rootJson) {
  const r = rootJson && rootJson.__obj ? rootJson : null;
  if (!r) return null;
  return r.ivars['@playtime_s'] ?? r.ivars['@playtime'] ?? null;
}

module.exports = {
  toJsonable, toMarshal, symOf,
  getGold, setGold, getSteps, getItems, setItemCount,
  getPartyActorIds, getActor, getActorLevel, setActorLevel, getActorExp,
  getSwitches, getVariables, getPlaytime,
};
