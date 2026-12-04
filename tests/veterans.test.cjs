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

test('practice makes a master, quickly at first and slowly near the top', () => {
  const run = world('practice');
  run(`var v = G.villagers[0]; v.apt.woodcutter = 1; v.trait = null;`);
  run(`for (let i = 0; i < 40; i++) practice(v, 'woodcutter', 1);`);
  const after40 = run('v.apt.woodcutter');
  assert.ok(after40 > 1.2 && after40 < MASTER_OR(run), `seasoned after forty working days, not yet a master (${after40})`);
  run(`for (let i = 0; i < 200; i++) practice(v, 'woodcutter', 1);`);
  assert.ok(run('v.apt.woodcutter') >= run('MASTER'), 'a master in time');
  assert.ok(run('v.apt.woodcutter') <= run('SKILL_CAP'), 'never past the cap');
  assert.ok(run("G.log.some(e => e.msg.includes('master woodcutter'))"), 'and the village notices');
  assert.ok(run('v.renown') >= 3, 'mastery earns renown');
  assert.ok(run("G.lore.includes('veterans')"));
});
function MASTER_OR(run) { return run('MASTER'); }

test('a quick study learns half again as fast', () => {
  const run = world('quick');
  run(`var a = G.villagers[0], b = G.villagers[1]; a.trait = 'quick'; b.trait = null; a.apt.farm = b.apt.farm = 1;
    for (let i = 0; i < 5; i++) { practice(a, 'farm', 1); practice(b, 'farm', 1); }`);
  assert.ok(run('a.apt.farm - 1') > run('(b.apt.farm - 1) * 1.4'));
});

test('working at a post is practice', () => {
  const run = world('work-practice');
  run(`const b = G.builds.find(b => b.type === 'woodcutter') || (() => { const spot = OFFS.map(([dx, dy]) => [HX + dx, HY + dy]).find(([x, y]) => placeInfo('woodcutter', x, y).ok); tryPlace('woodcutter', spot[0], spot[1]); return G.builds[G.builds.length - 1]; })();
    b.built = true; b.hp = B_HP; var v = G.villagers[0]; v.apt.woodcutter = 1; v.state = 'work'; v.job = b.id; produce(1);`);
  assert.ok(run('v.apt.woodcutter') > 1);
});

test('grown founders mostly carry a trait; children do not until they come of age', () => {
  let withTrait = 0, total = 0;
  for (const seed of ['t1', 't2', 't3', 't4', 't5']) {
    const run = world(seed, seed.charCodeAt(1));
    withTrait += run("G.villagers.filter(v => v.trait).length"); total += run('G.villagers.length');
  }
  assert.ok(withTrait / total > 0.4 && withTrait / total < 0.9, `${withTrait} of ${total}`);
  const run = world('kid');
  run(`var c = spawnVillager({ age: 0.5 }); `);
  assert.equal(run('c.trait'), null);
});

test('a wound survived leaves a scar, and scars make a harder fighter', () => {
  const run = world('scars');
  run(`var v = G.villagers[0]; v.trait = null; v.apt.watch = 1; var f0 = fighting(v); scar(v, 'claws in the dark');`);
  assert.equal(run('v.scars.length'), 1);
  run(`scar(v, 'twice the same day');`);
  assert.equal(run('v.scars.length'), 1, 'one scar a day, however bad the day');
  run(`G.day += 1; scar(v, 'another night');`);
  assert.ok(run('fighting(v)') > run('f0'));
  assert.ok(run("G.lore.includes('scars')"));
});

test('a kill is credited, and a hulk makes a name', () => {
  const run = world('kills');
  run(`var v = G.villagers[0]; v.renown = 0; credit(v, { type: 'hulk' }); credit(v, { type: 'hulk' }); credit(v, { type: 'hulk' });`);
  assert.equal(run('v.kills'), 3);
  assert.equal(run('renownTitle(v)'), 'renowned');
  assert.ok(run("G.lore.includes('renown')"));
});

test('the renowned lift the village, stand for leader, and are remembered', () => {
  const run = world('renown');
  run('updateHappiness(); var h0 = G.happy; G.villagers.forEach(v => { if (v.trait === "cheerful") v.trait = null; }); updateHappiness(); h0 = G.happy;');
  run('var hero = G.villagers[2]; hero.renown = 14; updateHappiness();');
  assert.equal(run('G.happy'), run('h0') + 1);
  // an election: the best-known stands first
  run(`for (let i = 0; i < 6; i++) spawnVillager(); var shown = null; showChoice = (t, d, opts) => { shown = opts; }; holdElection();`);
  assert.ok(run(`shown[0].n.startsWith(hero.name)`), 'the hero stands first');
  run(`kill(hero, 'fell defending the ring');`);
  assert.equal(run('G.remembered.length'), 1);
  assert.ok(run('G.mourning') >= run('G.day + 7'), 'a longer grief');
  // the unremarkable are mourned, not remembered
  run(`kill(G.villagers.find(v => !v.renown), 'died of a fever');`);
  assert.equal(run('G.remembered.length'), 1);
});

test('an older save gains traits once, and loads cleanly', () => {
  const run = world('old-vets');
  run(`const raw = JSON.parse(serialize()); delete raw.G.remembered; raw.G.villagers.forEach(v => { delete v.tr; v.trait = null; delete v.renown; }); var ok = deserialize(JSON.stringify(raw));`);
  assert.equal(run('ok'), true);
  assert.ok(run('G.villagers.every(v => v.tr === 1 && v.renown === 0)'));
  assert.deepEqual(run('G.remembered.length'), 0);
});
