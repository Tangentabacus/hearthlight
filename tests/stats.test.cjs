const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { clean, aggregate, page } = require('../tools/build-stats.cjs');

const report = (id, extra = {}) => ({
  v: 1, id, game: 'v2026.12.03.9', sent: '2026-12-03', sessions: 3, days: 2, playMin: 50, openMin: 60, medSessionMin: 14,
  speed: { 0: 5, 1: 30, 3: 15, 8: 0 }, firsts: { hearth2: 9, raid: 22 }, counts: { 'death:died in the cold dark': 2, exNear: 1 },
  stop: { year: 1, day: 30, lvl: 3, pop: 8, notice: 1, lost: null, min: 50 }, errors: { n: 0, last: '' },
  villages: [{ biome: 'heartwood', min: 50, days: 30, lvl: 3, pop: 9, end: 'overrun', year: 1, notice: 2, ex: [1, 1, 0], raids: 2, deaths: 2, built: { cabin: 2, farm: 1 }, gifts: ['keenaxes'], form: null }],
  ...extra,
});

test('a hostile report cannot inject anything into the page', () => {
  const evil = report('p<script>x', {
    game: '<img src=x onerror=alert(1)>', counts: { 'death:<script>alert(1)</script>': 3 },
    errors: { n: 1e99, last: '"><script>steal()</script>' },
    villages: [{ biome: '<b>', built: { '<script>': 5, cabin: 'NaN' }, gifts: ['</style>'], lvl: 9999, end: 'pwned' }],
  });
  const html = page(aggregate([{ issue: 1, at: '2026-12-03', data: evil }]), '2026-12-03');
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /onerror=/i);
  assert.doesNotMatch(html, /<img|<b>|<\/style><\/style>/i);
  const c = clean(evil);
  assert.equal(c.villages[0].lvl, 30, 'numbers are clamped');
  assert.equal(c.villages[0].end, null, 'unknown endings are dropped');
  assert.equal(c.errors.n, 1e6);
});

test('each player counts once, by their latest report', () => {
  const S = aggregate([
    { issue: 1, data: report('pA', { playMin: 10 }) },
    { issue: 5, data: report('pA', { playMin: 90 }) },
    { issue: 3, data: report('pB', { playMin: 30 }) },
    { issue: 4, data: { nonsense: true } },
  ]);
  assert.equal(S.players, 2);
  assert.equal(S.reports, 4);
  assert.equal(S.hours, 2, '90 + 30 minutes');
  assert.equal(S.medPlayMin, 60);
});

test('the tallies add up', () => {
  const S = aggregate([{ issue: 1, data: report('pA') }, { issue: 2, data: report('pB', { villages: [] }) }]);
  assert.deepEqual(S.ends, { overrun: 1 });
  assert.equal(S.built.cabin, 2);
  assert.equal(S.deaths['died in the cold dark'], 4);
  assert.deepEqual(S.expeditions, [1, 1, 0]);
  assert.equal(S.bestLevel['3'], 1);
  assert.equal(S.bestLevel['1'], 1, 'a player with no village record counts at level 1');
});

test('the simulation announces what happened, and stays silent without a journal', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'game.js'), 'utf8');
  const seen = [];
  const ctx = vm.createContext({ sfx() {}, centerCam() {}, buildBuildMenu() {}, setStatus() {}, showChoice() {}, showDefeat() {}, showGiftModal() {},
    journalTrack(ev, d) { seen.push(ev + (d.level ? d.level : d.type ? ':' + d.type : d.how ? ':' + d.how : '')); } });
  vm.runInContext(src, ctx);
  vm.runInContext(`Math.random = mulberry32(3); newGame('track'); G.res.wood = 200; G.res.ember = 50;
    const spot = OFFS.map(([dx, dy]) => [HX + dx, HY + dy]).find(([x, y]) => placeInfo('cabin', x, y).ok);
    tryPlace('cabin', spot[0], spot[1]); feedHearth(); while (G.villagers.length) kill(G.villagers[0], 'was lost');`, ctx);
  for (const ev of ['village', 'lore', 'build:cabin', 'hearth2', 'death', 'end:extinct']) assert.ok(seen.includes(ev), `announced ${ev}`);
  const quiet = vm.createContext({ sfx() {}, centerCam() {}, buildBuildMenu() {}, setStatus() {}, showChoice() {}, showDefeat() {} });
  vm.runInContext(src, quiet);
  assert.doesNotThrow(() => vm.runInContext(`newGame('quiet'); track('build', { type: 'x' });`, quiet));
});

test('a night with no new reports changes nothing on disk', () => {
  const { build } = require('../tools/build-stats.cjs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-stats-'));
  const reports = [{ issue: 1, data: report('pA') }];
  assert.equal(build(reports, dir, '2026-12-03').changed, true, 'the first build writes');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), data = fs.readFileSync(path.join(dir, 'data.json'), 'utf8');
  assert.equal(build(reports, dir, '2026-12-04').changed, false);
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), html, 'same page, same date');
  assert.equal(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'), data);
  assert.equal(build([...reports, { issue: 2, data: report('pB') }], dir, '2026-12-05').changed, true, 'a new report moves the date');
  assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /2026-12-05/);
  fs.rmSync(dir, { recursive: true, force: true });
});
