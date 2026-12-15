// Browser-like sandbox test of the full bundle (no Node globals inside).
const vm = require('vm');
const fs = require('fs');
const assert = require('assert');
const code = fs.readFileSync('public/engines.js', 'utf8');

function makeSandbox() {
  const sandbox = { console, TextEncoder, TextDecoder, atob, btoa, Uint8Array, Map, Math, JSON, Object, Array, Number, String, BigInt, Error, TypeError };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox;
}

const sb = makeSandbox();
const E = sb.RpgSaveEngines;
const B = sb.Buffer;

// marshal round trip
const sym = (n) => ({ __symbol: true, name: B.from(n) });
const party = { __object: true, classPath: sym('Game_Party'), ivars: new Map([[sym('@gold'), 500]]) };
const root = { __object: true, classPath: sym('Object'), ivars: new Map([[sym('@game_party'), party]]) };
const buf = E.marshal.dump(root);
assert.strictEqual(E.detect(buf, 'Save1.rvdata2').format, 'rpgmaker-marshall');
const { loaded } = E.load(buf, 'Save1.rvdata2');
E.rpgmaker.setGold(loaded.tree, 9999);
const out = E.save(loaded);
const { loaded: l2 } = E.load(out, 'Save1.rvdata2');
assert.strictEqual(E.rpgmaker.getGold(l2.tree), 9999);
console.log('OK marshal rvdata2 (browser env)');

// MZ via zlibjs (in-browser path)
const zlibjs = require('../src/zlibjs.js');
const mz = B.from(zlibjs.deflateSync(B.from(JSON.stringify({ gold: 1, items: { '3': 4 } }))));
const { loaded: mzl } = E.load(mz, 'file1.rmmzsave');
mzl.tree.gold = 42;
const mzOut = E.save(mzl);
const back = JSON.parse(B.from(zlibjs.inflateSync(mzOut)).toString());
assert.strictEqual(back.gold, 42);
console.log('OK rmmzsave (browser env)');

// MV
const mv = B.from(E.lzstring.compressToBase64(JSON.stringify({ gold: 7 })));
const { loaded: mvl } = E.load(mv, 'file1.rpgsave');
mvl.tree.gold = 8;
const mvOut = E.save(mvl);
assert.strictEqual(JSON.parse(E.lzstring.decompressFromBase64(mvOut.toString())).gold, 8);
console.log('OK rpgsave (browser env)');

// Ren'Py zip
const zipLib = require('../src/zip.js');
const roots = { t: 'dict', entries: [['gold', 500]] };
const logTree = { t: 'tuple', items: [roots, { t: 'dict', entries: [] }] };
const logData = E.pickle.dump(logTree, 2);
const zipBuf = B.from(zipLib.build([
  { name: 'json', data: B.from('{}') },
  { name: 'log', data: B.from(logData) },
]));
const { loaded: rp } = E.load(zipBuf, '1-1.save');
const rootDict = E.pickle.getRootDict(rp.tree);
rootDict.entries[0][1] = 100000;
const rpOut = E.save(rp);
const z2 = zipLib.read(rpOut);
const log2 = z2.find((e) => e.name === 'log');
const rp2 = E.pickle.parse(log2.data);
assert.strictEqual(E.pickle.getRootDict(rp2).entries[0][1], 100000);
console.log("OK renpy save (browser env)");

console.log('ALL BUNDLE BROWSER-ENV TESTS PASS');
