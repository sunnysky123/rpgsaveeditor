const fs = require('fs');
const path = require('path');
const E = require('./public/engines.js');

const buf = fs.readFileSync(path.join(__dirname, 'test', 'samples', 'Save1.rvdata2'));
const result = E.load(buf, 'Save1.rvdata2');
const tree = result.loaded.tree;
console.log('format:', result.format);

// ivars object accessor (kind: 'object')
const party = tree.ivars['@game_party'];
party.ivars['@gold'] = 999999;
console.log('gold after edit:', E.rpgmaker.getGold(tree));

// nested ivars accessor: actor level
const actor1 = tree.ivars['@game_actors'].ivars['@data'][1];
actor1.ivars['@level'] = 99;
console.log('actor level after edit:', E.rpgmaker.getActorLevel(tree, 1));

// hash pair in place (kind: 'pairs')
const items = party.ivars['@items'];
const pair = items.__hash.find(e => e[0] === 1);
pair[1] = 50;
console.log('item 1 count after edit:', E.rpgmaker.getItems(tree)[1]);

// array element (kind: 'array')
const vars = tree.ivars['@game_variables'].ivars['@data'];
vars[1] = 777;
console.log('variable 1 after edit:', vars[1]);

// save + reload round trip
const out = E.save(result.loaded, result.wrap);
console.log('saved bytes:', out.length);
const re = E.load(out, 'Save1.rvdata2');
console.log('re-parsed gold:', E.rpgmaker.getGold(re.loaded.tree));
console.log('re-parsed actor level:', E.rpgmaker.getActorLevel(re.loaded.tree, 1));
console.log('re-parsed item 1:', E.rpgmaker.getItems(re.loaded.tree)[1]);
console.log('re-parsed variable 1:', re.loaded.tree.ivars['@game_variables'].ivars['@data'][1]);
