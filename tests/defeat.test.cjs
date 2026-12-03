const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'game.js'), 'utf8');

function world(seed) {
  const shown = [];
  const context = vm.createContext({ sfx() {}, centerCam() {}, buildBuildMenu() {}, setStatus() {}, showDefeat() { shown.push('defeat'); } });
  vm.runInContext(source, context);
  vm.runInContext(`Math.random = mulberry32(7); newGame('${seed}');`, context);
  const run = code => vm.runInContext(code, context);
  run.shown = shown;
  return run;
}

test('the village is lost when the last soul is gone', () => {
  const run = world('defeat-extinct');
  run("while (G.villagers.length) kill(G.villagers[0], 'was lost');");
  assert.equal(run('G.lost && G.lost.how'), 'extinct');
  assert.deepEqual(run.shown, ['defeat']);
  assert.equal(run('G.fire.lit'), false);
});

test('the last few are warned before the end', () => {
  const run = world('defeat-warning');
  run("while (G.villagers.length > 3) kill(G.villagers[0], 'was lost');");
  assert.equal(run('G.lost'), undefined);
  assert.ok(run("G.log.some(e => e.msg.startsWith('Only 3 are left'))"));
});

test('a cold hearth held by the dark for half a day is overrun', () => {
  const run = world('defeat-overrun');
  run(`G.fire.lit = false; G.fire.fuel = 0; G.day = Math.floor(G.day) + 0.5;
       G.monsters = [{ type: 'hulk', hp: 99, x: HX + 0.5, y: HY + 0.5, cd: 9, hitFlash: 0, lastHarm: -9, fleeing: false }];`);
  for (let i = 0; i < 20; i++) run('G.monsters[0].x = HX + 0.5; G.monsters[0].y = HY + 0.5; G.monsters[0].fleeing = false; updateMonsters(0.03);');
  assert.equal(run('G.lost && G.lost.how'), 'overrun');
  assert.ok(run("G.log.some(e => e.msg.includes('stands in the cold ring'))"), 'the player is warned first');
});

test('a lit fire cannot be overrun, and a brief intrusion is forgiven', () => {
  const lit = world('defeat-lit');
  lit(`G.monsters = [{ type: 'hulk', hp: 99, x: HX + 0.5, y: HY + 0.5, cd: 9, hitFlash: 0, lastHarm: -9, fleeing: false }];`);
  for (let i = 0; i < 30; i++) lit('if (G.monsters[0]) { G.monsters[0].x = HX + 0.5; G.monsters[0].y = HY + 0.5; } updateMonsters(0.03);');
  assert.equal(lit('G.lost'), undefined);
  const brief = world('defeat-brief');
  brief(`G.fire.lit = false; G.fire.fuel = 0;
         G.monsters = [{ type: 'hulk', hp: 99, x: HX + 0.5, y: HY + 0.5, cd: 9, hitFlash: 0, lastHarm: -9, fleeing: false }];`);
  for (let i = 0; i < 5; i++) brief('G.monsters[0].x = HX + 0.5; G.monsters[0].y = HY + 0.5; updateMonsters(0.03);');
  brief('G.monsters = []; updateMonsters(0.5);');
  assert.equal(brief('G.lost'), undefined);
});

test('the Eternal Flame keeps its word', () => {
  const run = world('defeat-won');
  run('G.won = true; G.fire.fuel = 1; G.res.wood = 0;');
  for (let i = 0; i < 40; i++) run('updateFire(0.1);');
  assert.equal(run('G.fire.lit'), true);
});

test('a lost village stands still and cannot be rekindled', () => {
  const run = world('defeat-still');
  run("while (G.villagers.length) kill(G.villagers[0], 'was lost');");
  const day = run('G.day');
  run('G.res.wood = 500; tick(0.5); stoke(); rekindle();');
  assert.equal(run('G.day'), day);
  assert.equal(run('G.fire.lit'), false);
});
