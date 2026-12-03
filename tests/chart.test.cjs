const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'game.js'), 'utf8');

function world(seed) {
  const context = vm.createContext({ sfx() {}, centerCam() {}, buildBuildMenu() {}, setStatus() {}, showChoice() {}, showDefeat() {} });
  vm.runInContext(source, context);
  vm.runInContext(`Math.random = mulberry32(5); newGame('${seed}');`, context);
  return code => vm.runInContext(code, context);
}

test('a new village has charted the ground its fire lights, and nothing far away', () => {
  const run = world('chart-new');
  assert.equal(run('CHART[idx(HX, HY)]'), 1);
  assert.equal(run('CHART[idx(HX + 4, HY)]'), 1);
  assert.equal(run('CHART[idx(2, 2)]'), 0, 'the far corner is still blank');
});

test('a brazier pushes the chart outward, and it remembers after the light is gone', () => {
  const run = world('chart-brazier');
  run(`G.builds.push({ id: 900, type: 'torch', x: HX + 14, y: HY, built: true, hp: 6, lvl: 1, fuel: 25 }); rebuildOcc();`);
  assert.equal(run('CHART[idx(HX + 15, HY)]'), 0);
  run('chartReveal();');
  assert.equal(run('CHART[idx(HX + 15, HY)]'), 1);
  run('G.builds.find(b => b.id === 900).fuel = 0; chartReveal();');
  assert.equal(run('CHART[idx(HX + 15, HY)]'), 1, 'what was seen stays seen');
});

test('the chart survives a save and a load', () => {
  const run = world('chart-save');
  run('chartMark(10, 10, 3); const saved = serialize(); CHART = new Uint8Array(W * H);');
  assert.equal(run('typeof JSON.parse(saved).G.chart'), 'string');
  assert.equal(run('deserialize(saved)'), true);
  assert.equal(run('CHART[idx(10, 10)]'), 1);
  assert.equal(run('"chart" in G'), false, 'while playing, the chart lives in CHART');
});

test('an older save without a chart starts from what is visible now', () => {
  const run = world('chart-old');
  run('const old = JSON.parse(serialize()); delete old.G.chart; CHART = new Uint8Array(W * H);');
  assert.equal(run('deserialize(JSON.stringify(old))'), true);
  assert.equal(run('CHART[idx(HX, HY)]'), 1);
});

test('charting a tenth of the wood is marked in the chronicle', () => {
  const run = world('chart-milestone');
  run('for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) CHART[idx(x, y)] = 1; chartReveal();');
  assert.ok(run('G.charted') >= 0.1);
  assert.ok(run("G.log.some(e => e.msg.includes('a tenth of the wood'))"));
  assert.ok(run("G.lore.includes('chart')"));
});
