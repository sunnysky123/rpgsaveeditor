'use strict';

const marshal = require('../src/marshal.js');
const rpgmaker = require('../src/rpgmaker.js');
const formats = require('../src/formats.js');
const zipLib = require('../src/zip.js');
const lzstring = require('../src/lzstring.js');
const pickle = require('../src/pickle.js');
const zlib = require('node:zlib');
const assert = require('node:assert');
const { test } = require('node:test');

function sym(name) { return { __symbol: true, name: Buffer.from(name) }; }
function str(data) { return { __string: true, data: Buffer.from(data) }; }

// Build a synthetic VX Ace-style save: root object with game objects.
function buildVXAceSave({ gold, items, level, switchOn }) {
  const party = {
    __object: true,
    classPath: sym('Game_Party'),
    ivars: new Map([
      [sym('@gold'), gold],
      [sym('@steps'), 123],
      [sym('@actors'), { __array: true, items: [1, 2] }],
      [sym('@items'), {
        __hash: true,
        pairs: [[1, items.potion], [3, items.elixir]],
      }],
    ]),
  };
  const actor1 = {
    __object: true,
    classPath: sym('Game_Actor'),
    ivars: new Map([
      [sym('@actor_id'), 1],
      [sym('@level'), level],
      [sym('@exp'), { __hash: true, pairs: [[1, 0]] }],
      [sym('@hp'), 999], [sym('@mp'), 999],
    ]),
  };
  const root = {
    __object: true,
    classPath: sym('Object'), // actual root class in rvdata2 saves
    ivars: new Map([
      [sym('@game_party'), party],
      [sym('@game_actors'), {
        __object: true,
        classPath: sym('Game_Actors'),
        ivars: new Map([[sym('@data'), { __array: true, items: [null, actor1] }]]),
      }],
      [sym('@game_switches'), {
        __object: true,
        classPath: sym('Game_Switches'),
        ivars: new Map([[sym('@data'), { __array: true, items: [null, switchOn, false] }]]),
      }],
      [sym('@game_variables'), {
        __object: true,
        classPath: sym('Game_Variables'),
        ivars: new Map([[sym('@data'), { __array: true, items: [null, 42] }]]),
      }],
    ]),
  };
  return marshal.dump(root);
}

test('detect + round-trip a synthetic VXAce save (rvdata2)', () => {
  const buf = buildVXAceSave({ gold: 500, items: { potion: 3, elixir: 1 }, level: 12, switchOn: true });
  const det = formats.detect(buf, 'Save1.rvdata2');
  assert.strictEqual(det.format, 'rpgmaker-marshall');

  const { loaded } = formats.load(buf, 'Save1.rvdata2');
  const tree = loaded.tree;
  // game-level accessors
  assert.strictEqual(rpgmaker.getGold(tree), 500);
  const items = rpgmaker.getItems(tree);
  assert.strictEqual(items['1'], 3);
  assert.strictEqual(rpgmaker.getActorLevel(tree, 1), 12);
  assert.strictEqual(rpgmaker.getSwitches(tree)[1], true);
  assert.strictEqual(rpgmaker.getVariables(tree)[1], 42);

  // edit
  rpgmaker.setGold(tree, 999999);
  rpgmaker.setItemCount(tree, 1, 99);
  rpgmaker.setActorLevel(tree, 1, 99);

  const out = formats.save(loaded);
  // verify edits persisted
  const { loaded: l2 } = formats.load(out, 'Save1.rvdata2');
  assert.strictEqual(rpgmaker.getGold(l2.tree), 999999);
  assert.strictEqual(rpgmaker.getItems(l2.tree)['1'], 99);
  assert.strictEqual(rpgmaker.getActorLevel(l2.tree, 1), 99);
});

test('marshal unchanged save re-serializes byte-identically', () => {
  const buf = buildVXAceSave({ gold: 777, items: { potion: 2, elixir: 0 }, level: 5, switchOn: false });
  const { loaded } = formats.load(buf, 'Save1.rvdata2');
  const out = formats.save(loaded);
  assert.deepStrictEqual(out, buf, 'no-change round-trip must be byte-identical');
});

test('detect + round-trip RPG Maker MV save (rpgsave)', () => {
  const saveJson = JSON.stringify({
    '@': 'Game_SelfSwitches',
    gold: 123,
    actors: { '1': { level: 30, exp: 555, hp: 700 } },
    items: { '4': 7 },
  });
  const buf = Buffer.from(lzstring.compressToBase64(saveJson), 'utf8');
  const det = formats.detect(buf, 'file1.rpgsave');
  assert.strictEqual(det.format, 'rpgmaker-mv');
  const { loaded } = formats.load(buf, 'file1.rpgsave');
  assert.strictEqual(loaded.tree.gold, 123);
  loaded.tree.gold = 999;
  const out = formats.save(loaded);
  const { loaded: l2 } = formats.load(out, 'file1.rpgsave');
  assert.strictEqual(l2.tree.gold, 999);
});

test('detect + round-trip RPG Maker MZ save (rmmzsave)', () => {
  const saveJson = JSON.stringify({ gold: 5, '@': 'Game_System', items: { '1': 2 } });
  const buf = zlib.deflateSync(Buffer.from(saveJson, 'utf8'), { level: 1 });
  const det = formats.detect(buf, 'file1.rmmzsave');
  assert.strictEqual(det.format, 'rpgmaker-mz');
  const { loaded } = formats.load(buf, 'file1.rmmzsave');
  assert.strictEqual(loaded.tree.gold, 5);
  loaded.tree.gold = 4242;
  const out = formats.save(loaded);
  const { loaded: l2 } = formats.load(out, 'file1.rmmzsave');
  assert.strictEqual(l2.tree.gold, 4242);
});

test('detect + round-trip JSON save', () => {
  const buf = Buffer.from(JSON.stringify({ gold: 1, flags: [true, false] }), 'utf8');
  const det = formats.detect(buf, 'data.json');
  assert.strictEqual(det.format, 'json');
  const { loaded } = formats.load(buf, 'data.json');
  loaded.tree.gold = 100;
  const out = formats.save(loaded);
  assert.strictEqual(JSON.parse(out.toString('utf8')).gold, 100);
});

test('detect + round-trip Ren\'Py save (zip)', () => {
  const roots = {
    t: 'dict',
    entries: [
      ['gold', 500],
      ['name', 'Hero'],
      ['inventory', { t: 'list', items: ['apple', 'sword'] }],
    ],
  };
  const logTree = { t: 'tuple', items: [roots, { t: 'dict', entries: [] }] };
  const logData = pickle.dump(logTree, 2);
  const zipBuf = zipLib.build([
    { name: 'screenshot.png', data: Buffer.from('fakepng', 'latin1') },
    { name: 'extra_info', data: Buffer.from('chapter 1', 'utf8') },
    { name: 'json', data: Buffer.from('{"_save_name": ""}', 'utf8') },
    { name: 'renpy_version', data: Buffer.from('8.3.7', 'utf8') },
    { name: 'log', data: logData },
    { name: 'signatures', data: Buffer.from('sig-data', 'latin1') },
  ]);
  const det = formats.detect(zipBuf, '1-1-LT1.save');
  assert.strictEqual(det.format, 'renpy');

  const { loaded } = formats.load(zipBuf, '1-1-LT1.save');
  const root = pickle.getRootDict(loaded.tree);
  assert.strictEqual(root.entries[0][0], 'gold');
  assert.strictEqual(root.entries[0][1], 500);

  // edit gold
  root.entries[0][1] = 100000;
  const out = formats.save(loaded);
  // re-read
  const { loaded: l2 } = formats.load(out, 'x.save');
  const root2 = pickle.getRootDict(l2.tree);
  assert.strictEqual(root2.entries[0][1], 100000);
  // other entries preserved
  const z2 = zipLib.read(out);
  assert.ok(z2.find((e) => e.name === 'screenshot.png'));
  assert.ok(z2.find((e) => e.name === 'signatures'));
  assert.strictEqual(z2.find((e) => e.name === 'renpy_version').data.toString('utf8'), '8.3.7');
});

test('detect gzip-wrapped save', () => {
  const inner = Buffer.from(JSON.stringify({ gold: 9 }), 'utf8');
  const buf = zlib.gzipSync(inner);
  const { format, wrap, loaded } = formats.load(buf, 'x.gz');
  assert.ok(format.includes('gzip'));
  // save back with the gzip wrapper
  const out = formats.save(loaded, wrap);
  const round = zlib.gunzipSync(out);
  assert.strictEqual(JSON.parse(round.toString('utf8')).gold, 9);
});

test('unknown format throws', () => {
  assert.throws(() => formats.detect(Buffer.from([1, 2, 3, 4, 5]), 'x.bin'));
});
