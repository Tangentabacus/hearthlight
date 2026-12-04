#!/usr/bin/env node
/* Builds the public stats page from field reports.
   Usage: node tools/build-stats.cjs reports.json out-dir
   reports.json: [{ issue, at, data }] — `data` is the JSON a player's game put in a field-report issue.
   Everything in a report is untrusted (anyone can open an issue): numbers are clamped, words are
   reduced to a safe alphabet, and every string is HTML-escaped before it reaches the page. */
'use strict';
const fs = require('fs');
const path = require('path');

const num = (x, max = 1e7) => (Number.isFinite(+x) ? Math.max(0, Math.min(max, +x)) : 0);
const word = (s, n = 40) => String(s == null ? '' : s).replace(/[^a-z0-9_:'. -]/gi, '').slice(0, n);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const median = a => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const tally = (into, k, n = 1) => { if (k) into[k] = (into[k] || 0) + n; };

/* one clean report out of whatever arrived */
function clean(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const obj = o => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});
  const villages = (Array.isArray(d.villages) ? d.villages : []).slice(0, 12).map(v => ({
    biome: word(v.biome, 16), min: num(v.min, 1e5), days: num(v.days, 1e5), lvl: num(v.lvl, 30), pop: num(v.pop, 500),
    end: ['extinct', 'overrun', 'victory'].includes(v.end) ? v.end : null, year: num(v.year, 1000), notice: num(v.notice, 4),
    ex: (Array.isArray(v.ex) ? v.ex : []).slice(0, 3).map(n => num(n, 1e4)), raids: num(v.raids, 1e4), deaths: num(v.deaths, 1e5),
    built: Object.fromEntries(Object.entries(obj(v.built)).slice(0, 40).map(([k, n]) => [word(k, 16), num(n, 1e4)])),
    gifts: (Array.isArray(v.gifts) ? v.gifts : []).slice(0, 20).map(g => word(g, 16)), form: v.form ? word(v.form, 10) : null,
  }));
  const stop = obj(d.stop);
  return {
    id: word(d.id, 16), game: word(d.game, 20), sent: word(d.sent, 10),
    sessions: num(d.sessions, 1e5), days: num(d.days, 1e4), playMin: num(d.playMin, 1e6), openMin: num(d.openMin, 1e6), medSessionMin: num(d.medSessionMin, 1e4),
    speed: Object.fromEntries(['0', '1', '3', '8'].map(k => [k, num(obj(d.speed)[k], 1e6)])),
    firsts: Object.fromEntries(Object.entries(obj(d.firsts)).slice(0, 60).map(([k, n]) => [word(k, 24), num(n, 1e6)])),
    counts: Object.fromEntries(Object.entries(obj(d.counts)).slice(0, 80).map(([k, n]) => [word(k, 48), num(n, 1e6)])),
    stop: { year: num(stop.year, 1000), day: num(stop.day, 1e5), lvl: num(stop.lvl, 30), pop: num(stop.pop, 500), notice: num(stop.notice, 4), lost: ['extinct', 'overrun'].includes(stop.lost) ? stop.lost : null, min: num(stop.min, 1e6) },
    errors: { n: num(obj(d.errors).n, 1e6), last: word(obj(d.errors).last, 140) },
    villages,
  };
}

function aggregate(reports) {
  // a journal is cumulative: keep each player's latest report
  const byPlayer = new Map();
  for (const r of reports) {
    const c = clean(r.data);
    if (!c.id) continue;
    const prev = byPlayer.get(c.id);
    if (!prev || (r.issue || 0) > prev.issue) byPlayer.set(c.id, { issue: r.issue || 0, at: word(r.at, 10), c });
  }
  const players = [...byPlayer.values()].map(p => p.c);
  const villages = players.flatMap(p => p.villages);
  const S = {
    reports: reports.length, players: players.length,
    hours: players.reduce((s, p) => s + p.playMin, 0) / 60,
    medPlayMin: median(players.map(p => p.playMin)), medSessionMin: median(players.map(p => p.medSessionMin).filter(Boolean)),
    medSessions: median(players.map(p => p.sessions)), medDays: median(players.map(p => p.days)),
    returning: players.filter(p => p.days >= 2).length,
    villages: villages.length,
    bestLevel: {}, ends: {}, endYears: [], endMinutes: [], stopLevel: {}, stopYear: {}, built: {}, gifts: {}, forms: {},
    firsts: {}, expeditions: [0, 0, 0], exDist: {}, raids: 0, deaths: {}, notice: {}, speed: { 0: 0, 1: 0, 3: 0, 8: 0 },
    errors: 0, errorMsgs: {}, versions: {},
  };
  for (const p of players) {
    tally(S.bestLevel, String(p.villages.reduce((m, v) => Math.max(m, v.lvl), 1)));
    tally(S.stopLevel, String(p.stop.lvl || 1));
    tally(S.stopYear, String(p.stop.year || 1));
    for (const [k, v] of Object.entries(p.speed)) S.speed[k] += v;
    for (const [k, v] of Object.entries(p.firsts)) (S.firsts[k] = S.firsts[k] || []).push(v);
    for (const [k, v] of Object.entries(p.counts)) {
      if (k.startsWith('death:')) tally(S.deaths, k.slice(6), v);
      else if (k.startsWith('ex')) tally(S.exDist, k, v);
    }
    S.errors += p.errors.n; if (p.errors.last) tally(S.errorMsgs, p.errors.last);
    tally(S.versions, p.game || '?');
  }
  for (const v of villages) {
    tally(S.ends, v.end || 'still burning');
    if (v.end && v.end !== 'victory') { S.endYears.push(v.year); S.endMinutes.push(v.min); }
    for (const [k, n] of Object.entries(v.built)) tally(S.built, k, n);
    for (const g of v.gifts) tally(S.gifts, g);
    if (v.form) tally(S.forms, v.form);
    for (let i = 0; i < 3; i++) S.expeditions[i] += v.ex[i] || 0;
    S.raids += v.raids;
    tally(S.notice, ['Unnoticed', 'Glimpsed', 'Watched', 'Marked', 'Hunted'][v.notice] || 'Unnoticed');
  }
  return S;
}

/* ---------- the page ---------- */
function bars(obj, opts = {}) {
  const rows = Object.entries(obj).sort(opts.byKey ? (a, b) => (+a[0] || 0) - (+b[0] || 0) || a[0].localeCompare(b[0]) : (a, b) => b[1] - a[1]).slice(0, opts.top || 20);
  if (!rows.length) return '<p class="none">No reports yet.</p>';
  const max = Math.max(...rows.map(r => r[1]));
  return '<div class="bars">' + rows.map(([k, v]) => `<div class="bar"><span class="k">${esc(opts.label ? opts.label(k) : k)}</span><span class="track"><span class="fill" style="width:${(v / max * 100).toFixed(1)}%"></span></span><span class="v">${esc(Math.round(v * 10) / 10)}</span></div>`).join('') + '</div>';
}
function page(S, generated) {
  const tile = (n, label) => `<div class="tile"><div class="n">${esc(n)}</div><div class="l">${esc(label)}</div></div>`;
  const firstsMed = Object.fromEntries(Object.entries(S.firsts).filter(([, a]) => a.length).map(([k, a]) => [k, median(a)]));
  const milestoneName = k => ({ build: 'first building', raid: 'first raid', death: 'first death', expedition: 'first expedition',
    end_extinct: 'first village gone cold', end_overrun: 'first village overrun', end_victory: 'first Eternal Flame' }[k] ||
    (k.startsWith('hearth') ? `Hearth level ${k.slice(6)}` : k.startsWith('notice') ? `${['Unnoticed', 'Glimpsed', 'Watched', 'Marked', 'Hunted'][+k.slice(6)] || k}` : k));
  const speedTotal = Object.values(S.speed).reduce((a, b) => a + b, 0) || 1;
  const speedPct = Object.fromEntries(Object.entries(S.speed).map(([k, v]) => [{ 0: 'paused or in a menu', 1: '1×', 3: '3×', 8: '8×' }[k], v / speedTotal * 100]));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hearthlight — what the keepers have learned</title>
<style>
  :root{--bg:#0b0e13; --panel:#141922; --line:#273042; --text:#d8d2c4; --dim:#8b93a3; --ember:#f0a843;}
  *{box-sizing:border-box} body{margin:0; background:var(--bg); color:var(--text); font:14px/1.5 system-ui, sans-serif;}
  main{max-width:980px; margin:0 auto; padding:28px 18px 60px;}
  h1{font-family:Georgia, serif; color:var(--ember); letter-spacing:2px; margin:0 0 4px; font-size:26px;}
  h2{font-family:Georgia, serif; color:#d8b878; font-size:17px; margin:28px 0 10px; border-bottom:1px solid var(--line); padding-bottom:4px;}
  .sub{color:var(--dim); margin:0 0 18px;} .sub a{color:var(--ember);}
  .tiles{display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px;}
  .tile{background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px;}
  .tile .n{font-size:24px; color:var(--ember); font-weight:600;} .tile .l{color:var(--dim); font-size:12px;}
  .cols{display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:18px;}
  .bars{display:flex; flex-direction:column; gap:4px;}
  .bar{display:grid; grid-template-columns:150px 1fr 56px; gap:8px; align-items:center; font-size:13px;}
  .bar .k{color:var(--text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;}
  .bar .track{background:#1b2230; border-radius:4px; height:12px; overflow:hidden;}
  .bar .fill{display:block; height:100%; background:linear-gradient(90deg, #b8702a, #f0a843);}
  .bar .v{color:var(--dim); text-align:right;}
  .none, .note{color:var(--dim); font-style:italic;}
</style></head><body><main>
<h1>What the keepers have learned</h1>
<p class="sub">Built from anonymous field reports sent from inside <a href="../">Hearthlight</a>. Each player counts once, by their latest report. Updated ${esc(generated)}.</p>
<div class="tiles">
${tile(S.players, 'players who sent a report')}${tile(S.hours.toFixed(1), 'hours played, all told')}${tile(S.medPlayMin, 'median minutes per player')}
${tile(S.medSessionMin, 'median session, minutes')}${tile(S.medSessions, 'median sessions per player')}${tile(S.returning, 'came back on another day')}
</div>
<div class="cols">
  <section><h2>How far they get</h2><p class="note">Best Hearth level each player reached.</p>${bars(S.bestLevel, { byKey: true, label: k => 'Hearth ' + k })}</section>
  <section><h2>Where play last stopped</h2><p class="note">The Hearth level when each player last closed the game — where people put it down.</p>${bars(S.stopLevel, { byKey: true, label: k => 'Hearth ' + k })}</section>
  <section><h2>How villages end</h2>${bars(S.ends)}<p class="note">Lost villages ended in year ${esc(median(S.endYears) || '—')} and after ${esc(Math.round(median(S.endMinutes)) || '—')} minutes of play, at the median.</p></section>
  <section><h2>Time to each milestone</h2><p class="note">Median minutes of play before it first happened.</p>${bars(firstsMed, { label: milestoneName, top: 24 })}</section>
  <section><h2>What gets built</h2>${bars(S.built, { top: 18 })}</section>
  <section><h2>How the dark takes people</h2>${bars(S.deaths, { top: 12 })}</section>
  <section><h2>Expeditions</h2>${bars({ sent: S.expeditions[0], 'came home': S.expeditions[1], 'lost to the last soul': S.expeditions[2] })}${bars(S.exDist, { label: k => ({ exNear: 'near', exMid: 'middle distance', exFar: 'far' }[k] || k) })}</section>
  <section><h2>How noticed villages became</h2>${bars(S.notice)}<p class="note">${esc(S.raids)} raids faced, all told.</p></section>
  <section><h2>Gifts chosen</h2>${bars(S.gifts, { top: 16 })}</section>
  <section><h2>What the fire became</h2>${bars(S.forms)}</section>
  <section><h2>Time at each speed</h2>${bars(speedPct, { label: k => k })}</section>
  <section><h2>Errors players hit</h2><p class="note">${esc(S.errors)} in total.</p>${bars(S.errorMsgs, { top: 8 })}</section>
</div>
<p class="sub" style="margin-top:30px">${esc(S.reports)} reports from ${esc(S.players)} players · versions: ${esc(Object.keys(S.versions).join(', ') || '—')}</p>
</main></body></html>
`;
}

/* write the page and its data. A night with nothing new keeps the old date, so the files come out
   byte-for-byte the same and the workflow has nothing to commit. Returns whether the stats changed. */
function build(reports, outDir, today) {
  const S = aggregate(Array.isArray(reports) ? reports : []);
  fs.mkdirSync(outDir, { recursive: true });
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(path.join(outDir, 'data.json'), 'utf8')); } catch (e) { prev = null; }
  const same = !!prev && (({ generated, ...rest }) => JSON.stringify(rest))(prev) === JSON.stringify(S);
  const generated = same && typeof prev.generated === 'string' ? prev.generated : today;
  fs.writeFileSync(path.join(outDir, 'index.html'), page(S, generated));
  fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify({ generated, ...S }, null, 1));
  return { S, changed: !same };
}
if (require.main === module) {
  const [input, outDir] = process.argv.slice(2);
  let reports = [];
  try { reports = JSON.parse(fs.readFileSync(input, 'utf8')); } catch (e) { reports = []; }
  const { S, changed } = build(reports, outDir, new Date().toISOString().slice(0, 10));
  console.log(`stats: ${S.players} players, ${S.reports} reports${changed ? '' : ' (nothing new)'}`);
}
module.exports = { clean, aggregate, page, build };
