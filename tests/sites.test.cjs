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
const travel = (run, days) => run(`for (let i = 0; i < ${Math.round(days * 50)}; i++) { G.day += 0.02; updateExpeditions(0.02); }`);
// send a quiet party straight to the first site of a kind, and wait for them to come home
const visit = (run, kind) => {
  run(`Math.random = () => 0.99; var site = G.sites.find(s => s.k === '${kind}'); launchExpedition(suggestParty(), site.x, site.y, 'stocked');`);
  travel(run, 14);
  assert.equal(run('G.expeditions.length'), 0, 'the party came home');
};
const seedWith = kind => ['a', 'b', 'c', 'oak', 'x1', 'river9', 'd', 'e', 'f'].find(seed => world(seed)(`G.sites.some(s => s.k === '${kind}')`));

test('every wood hides two iron seams and a handful of other sites, out past the light', () => {
  for (const seed of ['a', 'b', 'oak', 'x1']) {
    const run = world(seed);
    assert.equal(run("G.sites.filter(s => s.k === 'iron').length"), 2, `${seed}: two seams`);
    assert.ok(run('G.sites.length') >= 5, `${seed}: and more besides`);
    assert.ok(run('G.sites.every(s => Math.hypot(s.x - HX, s.y - HY) >= 18)'), 'none of them inside the first light');
    assert.ok(run("G.sites.filter(s => s.k === 'iron').every(s => G.tiles[idx(s.x, s.y)].t === 'ironseam')"), 'seams are real rock');
    assert.equal(run('G.sites.some(s => s.seen || s.done)'), false, 'nothing is known yet');
  }
  assert.equal(world('a', 1)('JSON.stringify(G.sites)'), world('a', 77)('JSON.stringify(G.sites)'), 'the seed decides, not the dice');
});

test('a site that comes onto the chart is pointed out, once', () => {
  const run = world('a');
  run('var s0 = G.sites[0]; chartMark(s0.x + 0.5, s0.y + 0.5, 1); noticeSites(); noticeSites();');
  assert.equal(run('G.sites[0].seen'), true);
  assert.equal(run("G.log.filter(e => e.msg.includes('marks it on the chart')).length"), 1);
  assert.ok(run("G.lore.includes('sites')"));
});

test('searching a fallen watcher brings home iron, and is heard', () => {
  const run = world(seedWith('wreck'));
  const notice = run('G.notice || 0');
  visit(run, 'wreck');
  assert.ok(run('G.res.iron') >= 9, 'iron plates came home');
  assert.equal(run('site.done'), true);
  assert.ok(run("G.lore.includes('site_wreck')"));
  assert.ok(run('G.notice') > notice, 'prying it open rang out');
  assert.ok(run('G.seen.iron') && run("G.lore.includes('iron')"));
});

test('a site is only searched if someone comes home to tell it', () => {
  const run = world(seedWith('camp'));
  run(`Math.random = () => 0.99; var site = G.sites.find(s => s.k === 'camp'); launchExpedition(suggestParty(), site.x, site.y, 'stocked');`);
  run('while (G.expeditions[0].phase === "out") { G.day += 0.02; updateExpeditions(0.02); } G.expeditions[0].members = [];');
  travel(run, 0.1);
  assert.equal(run('site.done'), false, 'the camp waits for the next party');
});

test('the hermit puts every site on the chart', () => {
  const run = world(seedWith('hermit'));
  visit(run, 'hermit');
  assert.ok(run('G.sites.every(s => siteKnown(s))'), 'every site is known');
  assert.ok(run('G.sites.every(s => s.seen)'), 'and pointed out');
});

test('the warm spring heals the party that bathes in it', () => {
  const run = world(seedWith('spring'));
  run(`Math.random = () => 0.99; var site = G.sites.find(s => s.k === 'spring'); var e = launchExpedition(suggestParty(), site.x, site.y, 'stocked'); e.members[0].wounds = 1; var hurt = e.members[0];`);
  run('while (G.expeditions[0].phase === "out") { G.day += 0.02; updateExpeditions(0.02); }');
  assert.equal(run('hurt.wounds'), 0);
  travel(run, 14);
  assert.ok(!(run('hurt.injured') > run('G.day')), 'home whole');
});

test('a seam iron runs out, and leaves grey rock', () => {
  const run = world(seedWith('wreck'));
  run(`Math.random = () => 0.99; var seam = G.sites.find(s => s.k === 'iron'); G.tiles[idx(seam.x, seam.y)].amt = 5;`);
  run('launchExpedition(suggestParty(), seam.x, seam.y, "stocked");');
  travel(run, 14);
  assert.equal(run('G.res.iron'), 5);
  assert.equal(run('G.tiles[idx(seam.x, seam.y)].t'), 'stone');
  assert.ok(run("G.lore.includes('site_iron')"));
});

test('a quarry in the light works a red seam for iron', () => {
  const run = world('quarry-iron');
  run(`G.tiles[idx(HX + 3, HY)] = { t: 'ironseam', amt: 36 };
    const b = { id: 900, type: 'quarry', x: HX + 3, y: HY + 2, built: true, lvl: 1, hp: B_HP }; G.builds.push(b); rebuildOcc();
    const v = G.villagers[0]; v.state = 'work'; v.job = 900; produce(1);`);
  assert.ok(run('G.res.iron') > 0, 'iron from the seam');
  assert.equal(run('G.res.stone'), 0, 'not stone, while the seam lasts');
});

test('a worked forge keeps every edge keen, and burns iron to do it', () => {
  const run = world('forge');
  run(`G.res.iron = 10; const before = prodMult('woodcutter');
    const b = { id: 901, type: 'forge', x: HX + 3, y: HY + 2, built: true, lvl: 1, hp: B_HP }; G.builds.push(b); rebuildOcc();
    const v = G.villagers[0]; v.state = 'work'; v.job = 901; produce(1); var ratio = prodMult('woodcutter') / before;`);
  assert.equal(run('forged()'), true);
  assert.ok(run('G.res.iron') < 10, 'iron was burned');
  assert.ok(Math.abs(run('ratio') - 1.12) < 1e-9, 'tools gather 12% more');
  assert.ok(run("G.lore.includes('forge')"));
  run('v.state = "idle"; G.day += 4;');
  assert.equal(run('forged()'), false, 'a cold forge and the edges go dull');
  run('G.res.iron = 0;');
  assert.equal(run('workplaceViable(b)'), false, 'no smith works without iron');
});

test('the trader deals in iron', () => {
  const run = world('trade-iron');
  run(`G.trader.state = 'here'; G.trader.market = {}; rollDeals(); G.res.coin = 100; doTrade('iron', 'buy');`);
  assert.equal(run('G.res.iron'), 5);
  assert.ok(run('G.res.coin') < 100);
});

test('an older save gains its sites, and no iron, on load', () => {
  const run = world('old-save');
  run(`const raw = JSON.parse(serialize()); delete raw.G.sites; delete raw.G.res.iron; delete raw.G.seen.iron; var ok = deserialize(JSON.stringify(raw));`);
  assert.equal(run('ok'), true);
  assert.ok(run('G.sites.length') >= 5);
  assert.equal(run('G.res.iron'), 0);
  assert.equal(run('G.seen.iron'), false);
});
