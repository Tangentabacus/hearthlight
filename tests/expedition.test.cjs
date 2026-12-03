const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'game.js'), 'utf8');

function world(seed, rnd = 9) {
  const context = vm.createContext({ sfx() {}, centerCam() {}, buildBuildMenu() {}, setStatus() {}, showChoice() {}, showDefeat() {}, showGiftModal() {} });
  vm.runInContext(source, context);
  vm.runInContext(`Math.random = mulberry32(${rnd}); newGame('${seed}'); G.res.food = 300; G.res.wood = 300;`, context);
  return code => vm.runInContext(code, context);
}
// walk an expedition forward in time without the rest of the world getting in the way
const travel = (run, days) => run(`for (let i = 0; i < ${Math.round(days * 50)}; i++) { G.day += 0.02; updateExpeditions(0.02); }`);

test('a party leaves the village and pays for its road up front', () => {
  const run = world('exped-leave');
  const before = run('[G.villagers.length, G.res.food, G.res.wood]');
  run('const ids = suggestParty(); var e = launchExpedition(ids, HX + 20, HY, "provisioned");');
  assert.ok(run('e'), 'the expedition set out');
  assert.equal(run('G.villagers.length'), before[0] - 3, 'three walked out of the village');
  assert.ok(run('G.res.food') < before[1] && run('G.res.wood') < before[2], 'they carried food and torches');
  assert.equal(run('souls()'), before[0], 'but they still count as the village\'s own');
});

test('the party charts the ground it walks through', () => {
  const run = world('exped-chart');
  run('Math.random = () => 0.99;');                                   // a quiet road
  assert.equal(run('CHART[idx(HX + 18, HY)]'), 0);
  run('launchExpedition(suggestParty(), HX + 24, HY, "stocked");');
  travel(run, 2.5);
  assert.equal(run('CHART[idx(HX + 18, HY)]'), 1);
});

test('a quiet road there and back brings everyone home with what they found', () => {
  const run = world('exped-home');
  run(`Math.random = () => 0.99; G.tiles[idx(HX + 20, HY + 1)] = { t: 'ruin', amt: 5 };`);
  const embers = run('G.res.ember'), people = run('G.villagers.length');
  run('launchExpedition(suggestParty(), HX + 20, HY, "stocked");');
  travel(run, 8);
  assert.equal(run('G.expeditions.length'), 0, 'they came home');
  assert.equal(run('G.villagers.length') >= people, true, 'all of them, and perhaps a stranger');
  assert.ok(run('G.res.ember') > embers, 'with embers from the ruin');
  assert.ok(run("G.log.some(e => e.msg.includes('are home from the east'))"));
});

test('a party that is lost to the last soul loses what it carried', () => {
  const run = world('exped-lost');
  run('launchExpedition(suggestParty(), HX + 30, HY, "lean"); const e = G.expeditions[0]; e.members = [];');
  travel(run, 0.1);
  assert.equal(run('G.expeditions.length'), 0);
  assert.ok(run("G.log.some(e => e.msg.includes('did not come back'))"));
});

test('a village with everyone away is not extinct', () => {
  const run = world('exped-away');
  run('G.villagers.splice(3); const ids = G.villagers.map(v => v.id); launchExpedition(ids, HX + 10, HY, "stocked");');
  assert.equal(run('G.villagers.length'), 0);
  run('lastFewCheck(); tick(0.01);');
  assert.equal(run('G.lost'), undefined, 'they are only away');
});

test('an expedition cannot leave without enough people or supplies', () => {
  const run = world('exped-limits');
  assert.equal(run('launchExpedition([G.villagers[0].id], HX + 10, HY, "lean")'), null, 'two at least');
  run('G.res.food = 1;');
  assert.equal(run('launchExpedition(suggestParty(), HX + 30, HY, "stocked")'), null, 'not on an empty larder');
});

test('an expedition survives a save and a load mid-road', () => {
  const run = world('exped-save');
  run('launchExpedition(suggestParty(), HX + 25, HY, "provisioned"); const saved = serialize();');
  assert.equal(run('deserialize(saved)'), true);
  assert.equal(run('G.expeditions.length'), 1);
  assert.equal(run('G.expeditions[0].members.length'), 3);
  assert.doesNotThrow(() => travel(run, 0.5));
});
