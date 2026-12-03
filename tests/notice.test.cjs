const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'game.js'), 'utf8');

function world(seed) {
  const context = vm.createContext({ sfx() {}, centerCam() {}, buildBuildMenu() {}, setStatus() {}, showChoice() {}, showDefeat() {} });
  vm.runInContext(source, context);
  vm.runInContext(`Math.random = mulberry32(11); newGame('${seed}');`, context);
  return code => vm.runInContext(code, context);
}
const brazier = (id, x, extra = '') => `G.builds.push({ id: ${id}, type: 'torch', x: ${x}, y: HY, built: true, hp: 6, lvl: 1, fuel: 25 ${extra} });`;

test('glare rises with light, people and lit braziers', () => {
  const run = world('glare');
  const base = run('glare()');
  run('G.hearth.level = 6; G.fire.fuel = 100;');
  const brighter = run('glare()');
  assert.ok(brighter > base, 'a wider fire is seen further');
  run('for (let i = 0; i < 10; i++) spawnVillager();');
  const crowded = run('glare()');
  assert.ok(crowded > brighter, 'more mouths, more noise');
  run(brazier(900, 'HX + 6') + 'rebuildOcc();');
  assert.ok(run('glare()') > crowded, 'a lit brazier is a beacon');
  run('G.builds.find(b => b.id === 900).fuel = 0;');
  assert.equal(run('glare()'), crowded, 'a cold brazier draws no eye');
});

test('notice climbs toward the glare over days, and forgets more slowly', () => {
  const run = world('memory');
  run('G.hearth.level = 8; G.fire.fuel = 100; for (let i = 0; i < 14; i++) spawnVillager(); G.notice = 0;');
  const g = run('glare()');
  run('updateNotice();');
  const day1 = run('G.notice');
  assert.ok(day1 > 0 && day1 < g * 0.3, 'one day is not enough to be fully seen');
  for (let i = 0; i < 60; i++) run('updateNotice();');
  const high = run('G.notice');
  assert.ok(high > g * 0.9, 'two months of glare are written down');
  run('G.villagers.splice(3); G.hearth.level = 1; G.fire.fuel = 20;');
  run('updateNotice();');
  const fell = high - run('G.notice');
  assert.ok(fell > 0 && fell < (day1 - 0) * 0.9, 'files close slower than they open');
});

test('the kind of thing sent follows the tier, not the calendar', () => {
  const run = world('types');
  const kinds = n => run(`(() => { G.notice = ${n}; G.day = 400; const k = new Set(); for (let i = 0; i < 400; i++) k.add(monsterTypeForYear()); return [...k].sort().join(); })()`);
  assert.equal(kinds(5), 'skitter', 'an unnoticed village gets only the curious, however old');
  assert.equal(kinds(40), 'breaker,skitter');
  assert.equal(kinds(80), 'breaker,hulk,skitter');
});

test('raids come oftener and larger the more the village is noticed', () => {
  const run = world('raids');
  run('Math.random = () => 0.5;');
  const quiet = run('G.notice = 5; [raidSize(), raidInterval()]');
  const hunted = run('G.notice = 85; [raidSize(), raidInterval()]');
  assert.ok(hunted[0] > quiet[0] + 4, `more come (${quiet[0]} → ${hunted[0]})`);
  assert.ok(hunted[1] < quiet[1] - 5, `they come sooner (${quiet[1].toFixed(1)} → ${hunted[1].toFixed(1)} days)`);
});

test('hooded flames and low smoke hide the village better', () => {
  const run = world('hide');
  run('G.hearth.level = 5; for (let i = 0; i < 6; i++) spawnVillager();' + brazier(901, 'HX + 5') + brazier(902, 'HX - 5') + 'rebuildOcc();');
  const plain = run('glare()');
  run("G.perks.push('hooded');");
  const hooded = run('glare()');
  run("G.perks.push('lowsmoke');");
  const both = run('glare()');
  assert.ok(hooded < plain && both < hooded);
});

test('the big ones are missed when they do not report back; the small ones never are', () => {
  const run = world('kills');
  run(`G.notice = 10; const m = { type: 'breaker', hp: 1, x: HX, y: HY, cd: 0, hitFlash: 0, lastHarm: -9 }; G.monsters.push(m); killMonster(m, 'falls');`);
  assert.equal(run('G.notice'), 10, 'defending the village must not be punished');
  run(`const h = { type: 'hulk', hp: 1, x: HX, y: HY, cd: 0, hitFlash: 0, lastHarm: -9 }; G.monsters.push(h); killMonster(h, 'falls');`);
  assert.ok(run('G.notice') > 10);
});
