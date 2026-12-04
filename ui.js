'use strict';
/* ============================================================
   HEARTHLIGHT — rendering, input, sound, HUD, boot
   ============================================================ */

const $ = id => document.getElementById(id);
const canvas = $('game');
const ctx = canvas.getContext('2d');
// Keep darkness separate so braziers can clear it without erasing the world beneath.
const darknessCanvas = document.createElement('canvas');
const darknessCtx = darknessCanvas.getContext('2d');
/* older Safari and Edge lack roundRect — without this, one draw call
   kills the frame loop and the whole world freezes mid-flame */
if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    r = Math.min(typeof r === 'number' ? r : 4, w / 2, h / 2);
    this.moveTo(x + r, y);
    this.arcTo(x + w, y, x + w, y + h, r);
    this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r);
    this.arcTo(x, y, x + w, y, r);
    this.closePath();
    return this;
  };
}
let cam = { x: 0, y: 0, z: 2.6 };
let zoomTarget = 2.6, zoomAnchor = null;
let mouse = { x: 0, y: 0, down: false, dragged: false, sx: 0, sy: 0 };
let dpr = 1;
let lightAnim = BASE_LIGHT;
/* each brazier's light breathes in and out like the Hearth's: id → drawn radius */
const torchAnim = new Map();
const torchTarget = t => (t.fuel || 0) > 0 && !t.ruined ? TORCH_R : 0;
function updateTorchAnim(dt) {
  const alive = new Set();
  for (const t of TORCHES) {
    alive.add(t.id);
    torchAnim.set(t.id, lerp(torchAnim.get(t.id) || 0, torchTarget(t), Math.min(1, dt * 1.6)));
  }
  for (const id of torchAnim.keys()) if (!alive.has(id)) torchAnim.delete(id);
}
function snapTorchAnim() {
  torchAnim.clear();
  for (const t of TORCHES) torchAnim.set(t.id, torchTarget(t));
}
let pulse = null;
let chronTab = 'chron';
let settings = { sound: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem(SAVE_PREFIX + 'settings') || '{}')); } catch (e) {}
function saveSettings() { try { localStorage.setItem(SAVE_PREFIX + 'settings', JSON.stringify(settings)); } catch (e) {} }

/* ---------- the play journal, and field reports ----------
   An anonymous tally kept in this browser: how often and how long the game is played, how far each
   village gets and how it ends, what gets built, sent and survived, when each milestone first came,
   and where play last stopped. No names, no seeds, no times finer than a date. Nothing leaves the
   browser unless the player sends it — as a public GitHub issue they read before submitting. A
   nightly GitHub Action turns those issues into the public stats page (see tools/build-stats.cjs). */
const JOURNAL_KEY = SAVE_PREFIX + 'journal';
const today = () => new Date().toISOString().slice(0, 10);
let J = null;
function journalLoad() {
  try { J = JSON.parse(localStorage.getItem(JOURNAL_KEY) || 'null'); } catch (e) { J = null; }
  if (!J || J.v !== 1) J = { v: 1, id: 'p' + Math.random().toString(36).slice(2, 10), since: today(), sessions: 0, playSec: 0, openSec: 0, lens: [], days: [], speed: { 0: 0, 1: 0, 3: 0, 8: 0 }, villages: [], firsts: {}, counts: {}, stop: null, errors: { n: 0, last: '' }, reports: 0 };
}
function journalSave() { if (J && settings.reports !== false) try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(J)); } catch (e) {} }
let sessionSec = 0;
function journalSessionStart() {
  if (settings.reports === false) return;
  J.sessions++;
  if (!J.days.includes(today())) { J.days.push(today()); if (J.days.length > 120) J.days.shift(); }
  journalSave();
}
/* the village being played now, keyed by an anonymous id the save carries */
function villageRec() {
  if (!G) return null;
  if (!G.vid) G.vid = Math.random().toString(36).slice(2, 10);
  let r = J.villages.find(v => v.vid === G.vid);
  if (!r) {
    r = { vid: G.vid, biome: G.biome, on: today(), min: 0, days: 0, lvl: 1, pop: pop(), end: null, year: 1, notice: 0, ex: [0, 0, 0], raids: 0, deaths: 0, built: {}, gifts: [], form: null };
    J.villages.push(r);
    if (J.villages.length > 12) J.villages.shift();
  }
  return r;
}
const first = key => { if (J.firsts[key] == null) J.firsts[key] = Math.round(J.playSec / 60); };
const bump = (o, k, n) => { o[k] = (o[k] || 0) + (n || 1); };
function journalTrack(ev, d) {
  if (!J || settings.reports === false) return;
  const r = G ? villageRec() : null;
  switch (ev) {
    case 'village': bump(J.counts, 'villages'); break;
    case 'load': bump(J.counts, 'loads'); break;
    case 'hearth': if (r) r.lvl = Math.max(r.lvl, d.level); first('hearth' + d.level); break;
    case 'build': if (r) bump(r.built, String(d.type).slice(0, 16)); first('build'); break;
    case 'upgrade': bump(J.counts, 'upgrades'); break;
    case 'lore': bump(J.counts, 'lore'); break;
    case 'gift': if (r && r.gifts.length < 20) r.gifts.push(String(d.id).slice(0, 16)); break;
    case 'form': if (r) r.form = d.id; break;
    case 'expedition': if (r) r.ex[0]++; first('expedition'); bump(J.counts, d.dist > 30 ? 'exFar' : d.dist > 18 ? 'exMid' : 'exNear'); break;
    case 'expedition_home': if (r) r.ex[1]++; break;
    case 'expedition_lost': if (r) r.ex[2]++; break;
    case 'raid': if (r) r.raids++; first('raid'); if (d.warned) bump(J.counts, 'raidsWarned'); break;
    case 'raid_end': if (d.deaths) bump(J.counts, 'raidDeaths', d.deaths); break;
    case 'notice': if (r) r.notice = Math.max(r.notice, d.tier); first('notice' + d.tier); break;
    case 'death': if (r) r.deaths++; first('death'); bump(J.counts, 'death:' + String(d.reason).slice(0, 40)); break;
    case 'end': if (r) { r.end = d.how; r.year = yearNum(); } first('end_' + d.how); break;
    case 'chart': bump(J.counts, 'chart'); break;
    case 'site': bump(J.counts, 'site:' + String(d.k).slice(0, 12)); first('site'); break;
    case 'master': bump(J.counts, 'masters'); first('master'); break;
    case 'error': J.errors.n++; J.errors.last = String(d.msg || '').slice(0, 140); break;
  }
  journalSave();
}
/* every frame: time open, time actually playing, at which speed; the village's progress */
let journalSaveT = 0;
function journalTick(dt) {
  if (!J || settings.reports === false || document.hidden) return;
  J.openSec += dt; sessionSec += dt;
  if (G) {
    J.speed[frozen ? 0 : G.speed] = (J.speed[frozen ? 0 : G.speed] || 0) + dt;
    if (!frozen && !G.lost) {
      J.playSec += dt;
      const r = villageRec();
      r.min += dt / 60; r.days = Math.floor(G.day); r.year = yearNum(); r.pop = Math.max(r.pop, pop()); r.lvl = Math.max(r.lvl, G.hearth.level);
      r.notice = Math.max(r.notice, noticeTier());
    }
  }
  journalSaveT += dt;
  if (journalSaveT > 20) { journalSaveT = 0; journalSnapshot(); journalSave(); }
}
/* where play stood the last time it stopped — the most honest answer to "where do people quit?" */
function journalSnapshot() {
  if (!G || !J) return;
  J.stop = { day: Math.floor(G.day), year: yearNum(), lvl: G.hearth.level, pop: pop(), notice: noticeTier(), lost: G.lost ? G.lost.how : null, min: Math.round(J.playSec / 60) };
}
function journalStop() {
  if (!J || settings.reports === false) return;
  journalSnapshot();
  if (sessionSec > 5) { J.lens.push(Math.round(sessionSec)); if (J.lens.length > 40) J.lens.shift(); }
  sessionSec = 0;
  journalSave();
}
/* the report: a short human summary, then the same facts as data */
function fieldReport() {
  journalSnapshot();
  const med = a => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
  const data = {
    v: 1, game: ($('gameversion').textContent.match(/v[\d.]+/) || ['?'])[0], id: J.id, since: J.since, sent: today(),
    sessions: J.sessions, days: J.days.length, playMin: Math.round(J.playSec / 60), openMin: Math.round(J.openSec / 60), medSessionMin: Math.round(med(J.lens) / 6) / 10,
    speed: Object.fromEntries(Object.entries(J.speed).map(([k, v]) => [k, Math.round(v / 60)])),
    firsts: J.firsts, counts: J.counts, stop: J.stop, errors: J.errors,
    villages: J.villages.slice(-6).map(v => ({ biome: v.biome, on: v.on, min: Math.round(v.min), days: v.days, lvl: v.lvl, pop: v.pop, end: v.end, year: v.year, notice: v.notice, ex: v.ex, raids: v.raids, deaths: v.deaths, built: v.built, gifts: v.gifts, form: v.form })),
  };
  const best = J.villages.reduce((m, v) => Math.max(m, v.lvl), 1);
  const ends = J.villages.filter(v => v.end).map(v => v.end);
  const title = `Field report · ${data.sessions} session${data.sessions === 1 ? '' : 's'} · ${(data.playMin / 60).toFixed(1)}h played · best Hearth ${best}`;
  const body = [
    '_Sent from inside Hearthlight. Anonymous: a random id, dates without times, no names or seeds. Read it over, then press Submit._',
    '',
    `- **Played:** ${data.sessions} sessions over ${data.days} day(s), ${data.playMin} min of play (median session ${data.medSessionMin} min)`,
    `- **Villages:** ${J.villages.length} started, best Hearth level ${best}${ends.length ? `, ended by ${ends.join(', ')}` : ''}`,
    `- **Last stopped at:** ${data.stop ? `year ${data.stop.year}, day ${data.stop.day}, Hearth ${data.stop.lvl}, ${data.stop.pop} people` : '—'}`,
    `- **Errors seen:** ${data.errors.n}`,
    '',
    '```json',
    JSON.stringify(data),
    '```',
  ].join('\n');
  return { title, body, data };
}
function reportRepo() {
  const h = location.hostname, seg = location.pathname.split('/').filter(Boolean)[0];
  return h.endsWith('.github.io') && seg ? `${h.split('.')[0]}/${seg}` : 'Tangentabacus/hearthlight';
}
function sendFieldReport() {
  if (!J || settings.reports === false) return;
  const { title, body } = fieldReport();
  const url = `https://github.com/${reportRepo()}/issues/new?template=field-report.md&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  J.reports++; journalSave();
  window.open(url, '_blank', 'noopener');
}
function showJournal() {
  const { body } = fieldReport();
  showChoice('📜 What a field report contains', '', [{ n: 'Close', d: 'Nothing is sent unless you press Send.', fn() {} }]);
  const pre = document.createElement('pre');
  pre.className = 'jpre';
  pre.textContent = body;
  $('choicetext').textContent = '';
  $('choicetext').appendChild(pre);
}
function refreshJournalRow() {
  const on = settings.reports !== false;
  $('jtoggle').textContent = on ? 'On' : 'Off';
  $('jsummary').textContent = on && J ? `${J.sessions} session${J.sessions === 1 ? '' : 's'} · ${(J.playSec / 3600).toFixed(1)}h played · ${J.reports ? `${J.reports} sent` : 'none sent yet'}` : 'Off — nothing is recorded';
  $('jsend').disabled = !on; $('jview').disabled = !on;
}
journalLoad();
window.addEventListener('error', e => journalTrack('error', { msg: (e.message || '') + (e.filename ? ' @' + e.filename.split('/').pop() + ':' + e.lineno : '') }));
window.addEventListener('pagehide', journalStop);
document.addEventListener('visibilitychange', () => { if (document.hidden) journalStop(); });


/* ---------- sound: one-shots + a living ambient bed ---------- */
let AC = null, amb = null;
function ac() {
  if (!AC) try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
  return AC;
}
function tone(freq, dur, type, vol, when) {
  const a = ac(); if (!a) return;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type || 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(vol || 0.08, a.currentTime + (when || 0));
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + (when || 0) + dur);
  o.connect(g); g.connect(a.destination);
  o.start(a.currentTime + (when || 0)); o.stop(a.currentTime + (when || 0) + dur + 0.05);
}
function noiseBurst(dur, vol, freq, q) {
  const a = ac(); if (!a) return;
  const len = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = a.createBufferSource(); src.buffer = buf;
  const f = a.createBiquadFilter(); f.type = q ? 'bandpass' : 'lowpass'; f.frequency.value = freq || 600;
  if (q) f.Q.value = q;
  const g = a.createGain(); g.gain.value = vol || 0.1;
  src.connect(f); f.connect(g); g.connect(a.destination);
  src.start();
}
function sfx(name) {
  if (!settings.sound || !AC || AC.state !== 'running') return;
  try {
    if (name === 'click') tone(700, 0.06, 'square', 0.025);
    else if (name === 'thud') { tone(110, 0.18, 'triangle', 0.1); noiseBurst(0.12, 0.05, 300); }
    else if (name === 'whoosh') noiseBurst(0.35, 0.09, 900);
    else if (name === 'chime') { tone(1320, 0.5, 'sine', 0.06); tone(1760, 0.7, 'sine', 0.045, 0.12); }
    else if (name === 'growl') { tone(70, 0.5, 'sawtooth', 0.05); tone(55, 0.6, 'sawtooth', 0.04, 0.1); }
    else if (name === 'bell') { tone(660, 1.2, 'sine', 0.07); tone(440, 1.5, 'sine', 0.045, 0.05); }
    else if (name === 'win') [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.5, 'sine', 0.06, i * 0.15));
    else if (name === 'chop') { tone(180, 0.07, 'triangle', 0.05); noiseBurst(0.05, 0.035, 1400, 2); }
    else if (name === 'splash') noiseBurst(0.2, 0.04, 1800, 1.5);
    else if (name === 'dig') noiseBurst(0.12, 0.04, 500);
  } catch (e) {}
}
function ambientInit() {
  const a = ac();
  if (amb || !a) return;
  const loop = (freq, q) => {
    const len = Math.floor(a.sampleRate * 2);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = a.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = a.createGain(); g.gain.value = 0;
    src.connect(f); f.connect(g); g.connect(a.destination);
    src.start();
    return { g, f };
  };
  amb = { fire: loop(420, 0.7), wind: loop(220, 0.35), water: loop(1100, 1.4), chirpAt: 0, popAt: 0 };
}
function ambientUpdate(dt, now) {
  if (!settings.sound || !AC || AC.state !== 'running') { if (amb) for (const k of ['fire', 'wind', 'water']) amb[k].g.gain.value = 0; return; }
  ambientInit();
  if (!amb || !G) return;
  // where is the player's eye?
  const r = canvas.getBoundingClientRect();
  const cx2 = (r.width / 2 - cam.x) / cam.z / TILE, cy2 = (r.height / 2 - cam.y) / cam.z / TILE;
  const dHearth = Math.hypot(cx2 - HX, cy2 - HY);
  const closeness = clamp(1 - dHearth / (effLight() + 6), 0, 1) * clamp(cam.z / 1.6, 0.3, 1);
  const power = G.fire.lit ? G.fire.fuel / FUEL_MAX : 0;
  const na = nightAlpha();
  // the fire's voice
  const fireV = 0.028 * power * closeness;
  amb.fire.g.gain.value += (fireV - amb.fire.g.gain.value) * Math.min(1, dt * 3);
  if (power > 0.4 && closeness > 0.3 && now > amb.popAt) {
    amb.popAt = now + 400 + Math.random() * 1800;
    noiseBurst(0.04, 0.05 * power * closeness, 2400, 3);            // a crackle-pop
  }
  // the land's voice
  const overWater = (() => {
    const tx = clamp(Math.floor(cx2), 0, W - 1), ty = clamp(Math.floor(cy2), 0, H - 1);
    return G.tiles[idx(tx, ty)].t === 'water';
  })();
  const windB = G.biome === 'alpine' ? 0.03 : G.biome === 'meadow' ? 0.022 : 0.012;
  amb.wind.g.gain.value += ((windB + na * 0.008) - amb.wind.g.gain.value) * Math.min(1, dt * 2);
  amb.wind.f.frequency.value = 180 + Math.sin(now / 4000) * 80;
  const waterB = (overWater ? 0.03 : 0) + (['coast', 'lakeland', 'riverlands'].includes(G.biome) ? 0.008 : 0);
  amb.water.g.gain.value += (waterB - amb.water.g.gain.value) * Math.min(1, dt * 2);
  // birds by day in the woods; crickets by night
  if (now > amb.chirpAt) {
    amb.chirpAt = now + 1500 + Math.random() * 5000;
    if (na < 0.3 && ['heartwood', 'riverlands', 'lakeland'].includes(G.biome) && Math.random() < 0.6) {
      const f0 = 2200 + Math.random() * 1400;
      tone(f0, 0.08, 'sine', 0.012); tone(f0 * 1.2, 0.07, 'sine', 0.01, 0.09);
    } else if (na > 0.7 && season() !== 3 && Math.random() < 0.7) {
      for (let i = 0; i < 3; i++) tone(3800, 0.03, 'sine', 0.006, i * 0.07);     // crickets
    }
  }
  // the sounds of work, drifting over the village
  if (!frozen && closeness > 0.35 && Math.random() < dt * 0.8) {
    const w = G.villagers.filter(v => v.state === 'work' && v.job != null);
    if (w.length) {
      const t = byId(choice(w).job)?.type;
      if (t === 'woodcutter' || t === 'quarry') sfx('chop');
      else if (t === 'fisher' && Math.random() < 0.3) sfx('splash');
      else if (t === 'delver' && Math.random() < 0.4) sfx('dig');
    }
  }
}
window.addEventListener('pointerdown', () => { const a = ac(); if (a && a.state === 'suspended') a.resume(); }, { capture: true });

/* ---------- modal & panel helpers ---------- */
let modalOpenCount = () => !!document.querySelector('.modal-overlay:not(.hidden)');
function showModal(id) { $(id).classList.remove('hidden'); modalOpen = true; }
function hideModal(id) { $(id).classList.add('hidden'); modalOpen = modalOpenCount(); }
let statusTimer = 0;
function setStatus(s) { $('statusbar').textContent = s || ''; statusTimer = 4; }

function showGiftModal() {
  discover('first-gift');
  G.giftPending = true;          // survives a reload: an owed gift is never lost
  const pool = PERKS.filter(p => !G.perks.includes(p.id));
  const picks = [];
  while (picks.length < 3 && pool.length)
    picks.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  while (picks.length < 3) picks.push({ id: '_p' + Math.random(), name: 'Spark of Plenty', desc: 'At once: +30 food and +30 wood.', instant: true });
  const wrap = $('giftcards');
  wrap.innerHTML = '';
  for (const p of picks) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<div class="cn">${p.name}</div><div class="cd">${p.desc}</div>`;
    el.onclick = () => {
      if (p.instant) { addRes('food', 30); addRes('wood', 30); }
      else G.perks.push(p.id);
      journalTrack('gift', { id: p.instant ? 'plenty' : p.id });
      G.giftPending = false;
      log(`Gift chosen: ${p.name}.`);
      hideModal('giftmodal');
      sfx('chime');
      uiDirty = true;
    };
    wrap.appendChild(el);
  }
  showModal('giftmodal');
}
/* only one choice can be on the table at a time — the rest wait their turn
   (an election and a visitor on the same morning must not erase each other) */
let choiceQueue = [];
function showChoice(title, text, options) {
  if (!$('choicemodal').classList.contains('hidden')) { choiceQueue.push([title, text, options]); return; }
  $('choicetitle').textContent = title;
  $('choicetext').textContent = text;
  const wrap = $('choicecards');
  wrap.innerHTML = '';
  for (const o of options) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<div class="cn">${o.n}</div><div class="cd">${o.d || ''}</div>`;
    el.onclick = () => {
      hideModal('choicemodal'); o.fn(); uiDirty = true;
      if (choiceQueue.length && $('choicemodal').classList.contains('hidden')) showChoice(...choiceQueue.shift());
    };
    wrap.appendChild(el);
  }
  showModal('choicemodal');
}
function showVictory() {
  const deaths = G.log.filter(e => e.cls === 'death').length;
  showChoice('🌅 THE ETERNAL FLAME',
    `Year ${yearNum()}. ${pop()} souls. ${G.relics.length} relics recovered, ${(G.frags || []).length} of ${FRAGMENTS.length} pages of the world before, ${G.lore.length} truths learned, ${deaths} losses endured.${(G.frags || []).includes('f5') ? ' The keepers would have known this fire. In a way, they lit it.' : ''} The fire your six travellers lit will never go out. The chronicle is complete — and the village goes on.`,
    [{ n: 'Keep playing', d: 'There is always another spring.', fn() {} },
     ...(settings.reports !== false ? [{ n: 'Send a field report', d: 'Tell the keepers how this village went. Anonymous; you read it before it is sent.', fn() { sendFieldReport(); } }] : [])]);
}

/* ---------- the chart: a hide map in charcoal and ochre ----------
   Drawn in the same pixel language as the world: five pixels to a tile, little inked glyphs for
   trees and stones and ruins, a sepia line where the known ends. Blank parchment beyond it. */
const CHART_S = 4, CHART_M = 10, CHART_N = 96 * CHART_S + CHART_M * 2;
const chartBase = document.createElement('canvas');
function paintChartPixels() {
  const N = CHART_N, S = CHART_S, M = CHART_M;
  chartBase.width = chartBase.height = N;
  const g = chartBase.getContext('2d'), img = g.createImageData(N, N), d = img.data;
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= N || y >= N) return; const i = (y * N + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; };
  // parchment, mottled, and scorched darker toward its edges
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const edge = Math.min(x, y, N - 1 - x, N - 1 - y);
    const burn = edge < 3 ? 0.55 : edge < 9 ? 0.8 + edge * 0.02 : 1;
    const v = vnoise(x * 0.06, y * 0.06) * 0.6 + vnoise(x * 0.4, y * 0.4) * 0.4;
    const k = (0.9 + v * 0.14 + (bayer(x, y) - 0.5) * 0.04) * burn;
    put(x, y, [214 * k, 198 * k, 156 * k]);
  }
  const P = {
    meadow: [[196, 188, 140], [184, 176, 128]], forest: [182, 172, 126], canopy: [[86, 104, 62], [70, 88, 52]], trunk: [92, 72, 48],
    ancient: [64, 118, 106], water: [[150, 168, 166], [132, 152, 152]], wave: [108, 130, 134], stone: [[172, 164, 144], [118, 112, 98]],
    road: [128, 118, 100], ruin: [86, 70, 54], mark: [128, 48, 36], berry: [164, 58, 58], edge: [108, 84, 56],
    trail: [146, 114, 76], build: [66, 50, 34], rust: [150, 70, 40], roof: [120, 70, 50], ember: [226, 150, 60], fire: [[236, 110, 40], [250, 200, 90]],
  };
  const known = (x, y) => x >= 0 && y >= 0 && x < W && y < H && CHART[y * W + x];
  for (let ty = 0; ty < H; ty++) for (let tx = 0; tx < W; tx++) {
    if (!CHART[ty * W + tx]) continue;
    const t = tile(tx, ty), h = tHash(tx, ty), ox = M + tx * S, oy = M + ty * S;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const X = ox + i, Y = oy + j, alt = pxh(X, Y) < 0.18 ? 1 : 0;
      let c;
      switch (t.t) {
        case 'water': c = P.water[(Y + (h & 3)) % 4 === 0 ? 1 : 0]; if ((X * 2 + Y * 3 + h) % 9 === 0) c = P.wave; break;
        case 'tree': case 'ancient': c = P.forest; break;
        case 'stone': case 'ironseam': c = P.stone[alt]; break;
        case 'road': c = P.road; break;
        default: c = P.meadow[alt];
      }
      put(X, Y, c);
    }
    const cx = ox + 2, cy = oy + 2;
    if (t.t === 'tree' || t.t === 'ancient') {                  // a little inked tree
      const can = t.t === 'ancient' ? P.ancient : P.canopy[h % 2];
      put(cx, cy - 1, can); put(cx - 1, cy, can); put(cx, cy, can); put(cx + 1, cy, can); put(cx, cy + 1, P.trunk);
      if (t.t === 'ancient') put(cx, cy - 2, can);
    } else if (t.t === 'stone') { put(cx - 1, cy, P.stone[1]); put(cx + 1, cy + 1, P.stone[1]); put(cx, cy - 1, P.stone[1]); }
    else if (t.t === 'ironseam') { put(cx - 1, cy, P.rust); put(cx, cy, P.rust); put(cx + 1, cy - 1, P.rust); put(cx, cy + 1, P.stone[1]); }
    else if (t.t === 'berry') { put(cx, cy, P.berry); put(cx + 1, cy + 1, P.berry); }
    else if (t.t === 'ruin') { put(cx - 1, cy - 1, P.ruin); put(cx, cy - 1, P.ruin); put(cx + 1, cy - 1, P.ruin); put(cx - 1, cy, P.ruin); put(cx + 1, cy, P.ruin); put(cx - 1, cy + 1, P.ruin); put(cx + 1, cy + 1, P.ruin); }
    else if (LANDMARK_TILES.has(t.t)) { for (const [dx, dy] of [[0, -2], [-1, -1], [1, -1], [-2, 0], [2, 0], [0, 0], [-1, 1], [1, 1], [0, 2]]) put(cx + dx, cy + dy, P.mark); }
    // the road the village has worn
    if (G.wear[ty * W + tx] >= 7 && !LANDMARK_TILES.has(t.t)) { put(cx, cy, P.trail); if ((tx + ty) % 2) put(cx + 1, cy, P.trail); }
    // the edge of what is known, inked where it meets the blank
    for (const [dx, dy, ex, ey, len, vert] of [[0, -1, 0, 0, S, 0], [0, 1, 0, S - 1, S, 0], [-1, 0, 0, 0, S, 1], [1, 0, S - 1, 0, S, 1]]) {
      if (known(tx + dx, ty + dy)) continue;
      for (let k = 0; k < len; k++) if (pxh(ox + k, oy + k + dx) < 0.85) put(ox + ex + (vert ? 0 : k), oy + ey + (vert ? k : 0), P.edge);
    }
  }
  // what the village has built
  for (const b of G.builds) {
    if (b.ruined || !CHART[b.y * W + b.x]) continue;
    const cx = M + b.x * S + 2, cy = M + b.y * S + 2;
    if (b.type === 'torch') { put(cx, cy, (b.fuel || 0) > 0 ? P.ember : P.build); put(cx, cy - 1, (b.fuel || 0) > 0 ? P.ember : P.build); continue; }
    if (b.type === 'farm') { for (let k = -2; k <= 2; k++) { put(cx + k, cy - 1, P.trail); put(cx + k, cy + 1, P.trail); } continue; }
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) put(cx + i, cy + j, j === -1 ? P.roof : P.build);
  }
  // sites: a ring of ink around a question, or a filled mark once searched
  for (const st of G.sites || []) {
    if (!siteKnown(st)) continue;
    const cx = M + st.x * S + 2, cy = M + st.y * S + 2;
    if (st.done) { for (const [dx, dy] of [[0, -1], [-1, 0], [0, 0], [1, 0], [0, 1]]) put(cx + dx, cy + dy, P.mark); }
    else for (let a = 0; a < Math.PI * 2; a += 0.4) put(Math.round(cx + Math.cos(a) * 4), Math.round(cy + Math.sin(a) * 4), P.mark);
  }
  // the hearth, and how far its light reaches now
  const hx = M + HX * S + 2, hy = M + HY * S + 2;
  if (G.fire.lit) {
    const R = effLight() * S;
    for (let a = 0; a < Math.PI * 2; a += 0.5 / R) if (Math.floor(a * R / 3) % 2 === 0) put(Math.round(hx + Math.cos(a) * R), Math.round(hy + Math.sin(a) * R), P.ember);
    for (const [dx, dy, c] of [[0, -2, 1], [-1, -1, 0], [0, -1, 1], [1, -1, 0], [-1, 0, 0], [0, 0, 1], [1, 0, 0], [0, 1, 0]]) put(hx + dx, hy + dy, P.fire[c]);
  } else for (const [dx, dy] of [[-1, 0], [0, 0], [1, 0], [0, 1]]) put(hx + dx, hy + dy, P.build);
  // parties in the dark: the road in sepia dashes, the goal an inked X, the party a little flame
  for (const e of G.expeditions || []) {
    const ex = M + e.tx * S + 2, ey = M + e.ty * S + 2, len = Math.hypot(ex - hx, ey - hy);
    for (let t = 0; t < len; t += 1) if (Math.floor(t / 3) % 2 === 0) put(Math.round(hx + (ex - hx) * t / len), Math.round(hy + (ey - hy) * t / len), P.edge);
    for (let k = -2; k <= 2; k++) { put(ex + k, ey + k, P.mark); put(ex + k, ey - k, P.mark); }
    const px = Math.round(M + e.x * S), py = Math.round(M + e.y * S);
    for (const [dx, dy, c] of [[0, -1, 1], [-1, 0, 0], [0, 0, 1], [1, 0, 0], [0, 1, 0]]) put(px + dx, py + dy, P.fire[c]);
  }
  // a warned raid: red marks on the edge it will come from
  if (G.raid && G.raid.warned && !G.raid.spawned) {
    const r = (effLight() + 3) * S;
    for (let k = -3; k <= 3; k++) {
      const a = G.raid.ang + k * 0.06, x = Math.round(hx + Math.cos(a) * r), y = Math.round(hy + Math.sin(a) * r);
      put(x, y, [170, 40, 30]); put(x + 1, y, [170, 40, 30]); put(x, y + 1, [170, 40, 30]);
    }
  }
  g.putImageData(img, 0, 0);
}
function drawChart() {
  paintChartPixels();
  const cv = $('chartcanvas');
  // as large as the dialog allows; drawn at a whole number of pixels per chart pixel, then fitted
  const fit = Math.max(240, Math.min(cv.parentElement.clientWidth - 4, window.innerHeight - 235));
  const k = Math.max(1, Math.round(fit * dpr / CHART_N));
  cv.width = cv.height = CHART_N * k;
  cv.style.width = cv.style.height = fit + 'px';
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(chartBase, 0, 0, CHART_N * k, CHART_N * k);
  // labels: the places the village has named, in a careful hand
  const at = (tx, ty) => [(CHART_M + tx * CHART_S + 2.5) * k, (CHART_M + ty * CHART_S + 2.5) * k];
  g.font = `italic ${Math.max(10, Math.round(3.2 * k))}px Georgia, 'Times New Roman', serif`;
  g.textAlign = 'center'; g.textBaseline = 'top';
  const label = (text, tx, ty, dy) => {
    const [x, y] = at(tx, ty);
    g.lineWidth = Math.max(2, k * 0.8); g.strokeStyle = 'rgba(214,198,156,0.85)'; g.strokeText(text, x, y + dy * k);
    g.fillStyle = '#4a3420'; g.fillText(text, x, y + dy * k);
  };
  label('the Hearth', HX, HY, 4);
  for (const [tt, loreId] of LANDMARKS) {
    if (!G.lore.includes(loreId)) continue;
    for (let i = 0; i < G.tiles.length; i++) if (G.tiles[i].t === tt && CHART[i]) { label(LORE[loreId].t.replace(/^The /, 'the '), i % W, Math.floor(i / W), 4); break; }
  }
  for (const st of G.sites || []) {
    if (!siteKnown(st)) continue;
    if (st.done) { label(SITES[st.k].name.replace(/^The /, 'the '), st.x, st.y, 3); continue; }
    const [x, y] = at(st.x, st.y);
    g.save(); g.font = `bold ${Math.max(12, Math.round(5 * k))}px Georgia, serif`; g.textBaseline = 'middle';
    g.lineWidth = Math.max(2, k * 0.8); g.strokeStyle = 'rgba(214,198,156,0.9)'; g.strokeText('?', x, y);
    g.fillStyle = '#80301e'; g.fillText('?', x, y); g.restore();
  }
  // a compass rose in the corner, inked
  const cx = (CHART_N - CHART_M - 10) * k, cy = (CHART_M + 12) * k, r = 7 * k;
  g.strokeStyle = '#5a4028'; g.fillStyle = '#5a4028'; g.lineWidth = Math.max(1, k * 0.5);
  g.beginPath(); g.moveTo(cx, cy - r); g.lineTo(cx + r * 0.25, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r * 0.25, cy); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(cx - r, cy); g.lineTo(cx + r, cy); g.stroke();
  g.font = `${Math.max(9, Math.round(3 * k))}px Georgia, serif`; g.textBaseline = 'bottom';
  g.fillText('N', cx, cy - r - k);
  const pct = Math.round((G.charted || 0) * 100);
  const open = (G.sites || []).filter(st => siteKnown(st) && !st.done).length;
  $('charttitle').textContent = `The Chart of ${BIOMES[G.biome] ? BIOMES[G.biome].name.replace(/^the /, 'the ') : 'the Wood'}`;
  $('chartnote').textContent = `${pct}% of the wood charted.${open ? ` ${open} question mark${open > 1 ? 's' : ''} — places no one has searched yet.` : ' The blank is only blank because no one has been there yet.'} — Click anywhere charted to look there.`;
}
function openChart() {
  if (!G || modalOpen) return;
  journalTrack('chart', {});
  chartPicking = false; $('chartcanvas').classList.remove('picking'); $('sendexbtn').textContent = '🧭 Send an expedition';
  chartReveal();
  discover('chart', [HX, HY]);
  showModal('chartmodal');
  drawChart();
  sfx('click');
}

/* the epitaph: what the village was, told plainly, once it is gone */
function showDefeat() {
  const L = G.lost;
  if (!L) return;
  const d = Math.floor(L.day), years = Math.floor(d / DAYS_PER_YEAR), seasons = Math.floor((d % DAYS_PER_YEAR) / DAYS_PER_SEASON);
  const lasted = years ? `${years} year${years > 1 ? 's' : ''}${seasons ? ` and ${seasons} season${seasons > 1 ? 's' : ''}` : ''}` : `${seasons || 1} season${seasons > 1 ? 's' : ''}`;
  const lost = G.deathCount || 0, pages = (G.frags || []).length;
  const end = L.how === 'overrun'
    ? 'The fire went out, and the things in the dark came and stood in its ring, and did not leave.'
    : 'One by one they were taken, or went, until no one was left to feed the fire.';
  showChoice(L.how === 'overrun' ? '🌑 THE DARK TAKES THE RING' : '🕯️ THE HEARTH GOES COLD',
    `${end} The fire lit by six runaways burned for ${lasted}.${(G.remembered || []).length ? ` Cut into its hearthstones: ${G.remembered.slice(-4).map(r => r.name).join(', ')}.` : ''} At its brightest it warmed ${G.peakPop || pop()} souls, and the Hearth grew to level ${G.hearth.level}. It lost ${lost} of its own to the dark and the cold. Its people found ${pages} of ${FRAGMENTS.length} pages of the world before${G.relics.length ? `, and ${G.relics.length} relic${G.relics.length > 1 ? 's' : ''}` : ''}. Somewhere a file stays open.`,
    [
      { n: 'Begin again', d: 'A new fire, in a new wood.', fn() { resetViewState(); newGame(randomSeed()); zoomTarget = cam.z; $('chronpanel').classList.add('hidden'); saveTo('auto'); } },
      { n: 'Look upon what remains', d: 'Stay a while. The chronicle is still yours to read; ⚙ starts a new village.', fn() {} },
      ...(settings.reports !== false ? [{ n: 'Send a field report', d: 'Tell the keepers how this village went — anonymous, and you read it before it is sent.', fn() { sendFieldReport(); setTimeout(showDefeat, 50); } }] : []),
    ]);
}

/* ---------- HUD ---------- */
const RES_ICON = { wood: '🪵', stone: '🪨', ember: '✨', coin: '🪙', food: '🌾', iron: '🔩' };
function buildBuildMenu() {
  const menu = $('buildmenu');
  menu.innerHTML = '';
  for (const [type, def] of Object.entries(BUILDS)) {
    const el = document.createElement('button');
    el.className = 'bbtn';
    el.dataset.type = type;
    el.onclick = () => {
      if (def.unlock > G.hearth.level) return;
      buildMode = buildMode === type ? null : type;
      selected = null; uiMode = null;
      $('buildpop').classList.add('hidden');
      sfx('click');
      uiDirty = true;
    };
    el.onmouseenter = () => setStatus(`${def.name} — ${def.desc}`);
    menu.appendChild(el);
  }
}

function refreshUI() {
  if (!G) return;
  const cp = caps();
  const capTxt = k => (G.res[k] > cp[k] * 0.8 || G.builds.some(b => b.type === 'storehouse' && b.built))
    ? ` <span class="cap">/${cp[k]}</span>` : '';
  let rows =
    `<div>🌾 ${Math.floor(G.res.food)}${capTxt('food')}</div>` +
    `<div>🪵 ${Math.floor(G.res.wood)}${capTxt('wood')}</div>`;
  if (G.seen.stone) rows += `<div>🪨 ${Math.floor(G.res.stone)}${capTxt('stone')}</div>`;
  if (G.seen.iron) rows += `<div title="Iron${forged() ? ' — the forge keeps every edge keen' : ''}">🔩 ${Math.floor(G.res.iron)}${capTxt('iron')}${forged() ? ' ⚒️' : ''}</div>`;
  if (G.seen.ember) rows += `<div>✨ ${Math.floor(G.res.ember)}</div>`;
  if (G.seen.coin) rows += `<div>🪙 ${Math.floor(G.res.coin)}</div>`;
  $('storeshud').innerHTML = rows;

  const totalSlots = G.builds.reduce((s, b) => {
    if (!b.built || b.halt || !workplaceViable(b)) return s;
    let n = slotsOf(b);
    if (b.maxCrew != null) n = Math.min(n, b.maxCrew);
    return s + n;
  }, 0);
  const working = G.villagers.filter(v => v.job != null && byId(v.job) && byId(v.job).built).length;
  const militia = G.villagers.filter(isMilitia).length;
  const kids = G.villagers.filter(v => v.age < ADULT_AGE).length;
  const beds = housingCap();
  const bedClr = pop() > beds ? 'var(--bad)' : pop() > beds - 3 ? 'var(--ember)' : 'inherit';
  let vrows = `<div>👥 ${pop()} <span style="color:${bedClr}">· 🛏️ ${beds}</span></div>`;
  if (totalSlots > 0) vrows += `<div>🛠️ ${working}<span class="cap">/${totalSlots}</span></div>`;
  if (kids) vrows += `<div>👶 ${kids}</div>`;
  if (militia) vrows += `<div>🛡️ ${militia}</div>`;
  if ((G.expeditions || []).length) vrows += `<div class="exrow" data-chart="1" title="Out in the dark — open the chart">🧭 ${awayCount()} out</div>`;
  // how much the Registry has written about us — shown once it has started writing
  if (G.lore.includes('notice')) {
    const t = noticeTier(), tr = G.noticeTrend || 0;
    vrows += `<div class="noticerow n${t}" title="Being noticed: how much the watchers have written about the village. Light, braziers, people, roofs and smoke draw the eye; it forgets slowly.">👁 ${NOTICE_TIERS[t].name}${tr > 1.5 ? ' ↑' : tr < -1.5 ? ' ↓' : ''}</div>`;
  }
  if (G.raid && G.raid.spawned) {
    const left = G.monsters.filter(m => m.raid === G.raid.id).length;
    vrows += `<div class="raidrow" data-raid="1" title="Show me">⚔️ raid · ${left} left</div>`;
  } else if (G.raid && G.raid.warned) {
    const when = G.day < Math.floor(G.raid.at) ? 'tomorrow' : 'tonight';
    vrows += `<div class="raidrow" data-raid="1" title="Show me">⚠️ ${raidDir()} · ${when}${G.raid.warned > 1 ? ` · ${G.raid.size}` : ''}</div>`;
  }
  $('villagehud').innerHTML = vrows;

  // hearth: a yellow button and the fire itself — no meters, no prices
  const sb = $('stokebtn');
  if (G.lost) {
    sb.textContent = 'The fire is gone';
    sb.disabled = true;
    sb.title = 'There is no one left to tend it.';
  } else if (!G.fire.lit) {
    sb.textContent = '🔥 Rekindle the fire';
    sb.disabled = G.res.wood < 15;
    sb.title = sb.disabled ? 'There is not enough wood left to catch.' : 'Coax it back to life.';
  } else {
    sb.textContent = 'Tend the fire';
    sb.disabled = G.res.wood < STOKE_WOOD || G.fire.fuel > FUEL_MAX - 3;
    sb.title = G.res.wood < STOKE_WOOD ? `Tending needs ${STOKE_WOOD} wood.` : `Add ${STOKE_WOOD} wood — a small daily kindness to the fire.`;
  }
  const fb = $('feedbtn');
  if (G.seen.ember && G.fire.lit && !(G.siege && !G.siege.done)) {
    fb.classList.remove('hidden');
    const fc = hearthCost();
    const extra = formExtra(G.hearth.level + 1);
    const extraTxt = extra ? ' + ' + Object.entries(extra).map(([k, v]) => `${v}${RES_ICON[k]}`).join(' ') : '';
    fb.textContent = `Offer embers ✨ ${Math.floor(G.res.ember)}/${fc}${extraTxt}`;
    fb.disabled = G.res.ember < fc || (extra && !canAfford(extra));
  } else fb.classList.add('hidden');

  // the chronicle scroll wears the village's mood
  const cb = $('chronbtn');
  cb.classList.remove('m0', 'm1', 'm2');
  cb.classList.add('m' + (G.moodTier == null ? 2 : G.moodTier));
  cb.classList.toggle('unread', (G.logSeq || 0) > (G.logRead || 0));

  $('ledgertab').classList.toggle('hidden', !G.leader);
  if (!$('chronpanel').classList.contains('hidden')) refreshChron();

  // build menu
  for (const el of $('buildmenu').children) {
    const type = el.dataset.type, def = BUILDS[type];
    const locked = def.unlock > G.hearth.level;
    el.style.display = locked ? 'none' : '';
    if (locked) continue;
    const cost = costOf(type);
    const costStr = Object.entries(cost).map(([k, v]) => `${RES_ICON[k]}${v}`).join(' ');
    el.className = 'bbtn' + (!canAfford(cost) ? ' unafford' : '') + (buildMode === type ? ' placing' : '');
    el.innerHTML = `<div class="bn">${def.emoji} ${def.name}</div><div class="bc">${costStr}</div>`;
  }
  canvas.classList.toggle('placing', !!buildMode || uiMode === 'focus');

  refreshBubble();

  for (const [id, val] of Object.entries(SPEEDS)) $(id).classList.toggle('active', G.speed === val);
}

/* the chronicle panel: chronicle, lore, ledger and help share one book */
function refreshChron() {
  if (chronTab === 'ledger' && (!G || !G.leader)) chronTab = 'chron';   // no leader, no ledger — ever
  $('chrondate').textContent = G ? `${vagueDate(G.day)} ${['🌸', '☀️', '🍂', '❄️'][season()]}` : '';
  for (const t of document.querySelectorAll('#chrontabs .tab')) t.classList.toggle('active', t.dataset.tab === chronTab);
  $('loglist').classList.toggle('hidden', chronTab !== 'chron');
  $('lorelist').classList.toggle('hidden', chronTab !== 'lore');
  $('ledgerrows').classList.toggle('hidden', chronTab !== 'ledger');
  $('helptext').classList.toggle('hidden', chronTab !== 'help');
  if (chronTab === 'chron') {
    const ll = $('loglist');
    const lkey = String(G.logSeq || G.log.length);
    if (ll.dataset.cache !== lkey) {
      ll.dataset.cache = lkey;
      ll.innerHTML = G.log.slice(0, 40).map(e =>
        `<div class="entry${e.loc ? ' loc' : ''}"${e.loc ? ` data-x="${e.loc[0]}" data-y="${e.loc[1]}" title="Show me"` : ''}>` +
        `<span class="ld">${vagueDate(e.d)}</span><br><span class="lm ${e.cls || ''}">${e.msg}</span></div>`).join('');
    }
  } else if (chronTab === 'lore') {
    let html = '';
    // the hidden story: what you have, and the shape of what you have not
    const got = G.frags || [];
    if (got.length) {
      html += `<div class="lore frags"><div class="lt">📜 Fragments of the world before · ${got.length}/${FRAGMENTS.length}</div>`;
      for (const [th, T] of Object.entries(THREADS)) {
        const pages = FRAGMENTS.filter(f => f.th === th);
        const have = pages.filter(f => got.includes(f.id)).length;
        if (!have) { html += `<div class="fthread"><div class="fth dim">${T.icon} ${T.name} — <i>no pages yet</i></div></div>`; continue; }
        html += `<div class="fthread"><div class="fth">${T.icon} ${T.name} <span class="fcount">${have}/${pages.length}</span>${have === pages.length ? ` <span class="fdone">✦ ${T.boon}</span>` : ''}</div>`;
        pages.forEach((f, i) => {
          html += got.includes(f.id)
            ? `<div class="frag"><b>${ROMAN[i]}. ${f.t}</b><br>${f.x}</div>`
            : `<div class="frag missing">${ROMAN[i]}. <i>— a page still out in the dark —</i></div>`;
        });
        html += '</div>';
      }
      html += '</div>';
    }
    if (G.relics.length) {
      html += `<div class="lore"><div class="lt">🏺 Relics held</div><div class="lx">${G.relics.map(r => { const x = RELICS.find(q => q.id === r); return `<b>${x.name}</b> — ${x.desc}`; }).join('<br>')}</div></div>`;
    }
    if (G.perks.length) {
      html += `<div class="lore"><div class="lt">🔥 Gifts of the fire</div><div class="lx">${G.perks.map(p => { const x = PERKS.find(q => q.id === p); return x ? `<b>${x.name}</b> — ${x.desc}` : ''; }).join('<br>')}</div></div>`;
    }
    html += G.lore.length
      ? [...G.lore].reverse().map(id => `<div class="lore"><div class="lt">${LORE[id].t}</div><div class="lx">${LORE[id].x}</div></div>`).join('')
      : '<div class="lore"><div class="lx">Nothing yet. Live a little.</div></div>';
    $('lorelist').innerHTML = html;
  } else if (chronTab === 'ledger') {
    // the ledger speaks only of what the village has seen
    const p = G.flowPrev || {};
    const net = k => (p[k + 'In'] || 0) - (p[k + 'Out'] || 0);
    const fmt = n => `<span class="${n >= 0 ? 'pos' : 'neg'}">${n >= 0 ? '+' : ''}${n.toFixed(1)}</span>`;
    const preg = G.villagers.filter(v => v.pregnant > 0).length;
    const kids = G.villagers.filter(v => v.age < ADULT_AGE).length;
    let html =
      `<div class="lrow"><span>As of</span><span>${dateStr(G.day)}</span></div>` +
      `<div class="lrow"><span>Leader</span><span>${G.leader ? `${G.leader.name}, ${G.leader.title || ''}` : '—'}</span></div>` +
      `<div class="lrow"><span>Contentment</span><span>${G.happy}/100</span></div>` +
      `<div class="lrow"><span>Food /day</span><span>${fmt(net('food'))}</span></div>` +
      `<div class="lrow"><span>Wood /day</span><span>${fmt(net('wood'))}</span></div>` +
      `<div class="lrow"><span>Noticed</span><span>${NOTICE_TIERS[noticeTier()].name} (${Math.round(G.notice || 0)}/100)${(G.noticeTrend || 0) > 1.5 ? ' ↑' : (G.noticeTrend || 0) < -1.5 ? ' ↓' : ''}</span></div>` +
      `<div class="lrow"><span>Drawing the eye</span><span>${Object.entries(glareParts()).sort((a, b) => b[1] - a[1]).filter(e => e[1] >= 0.5).slice(0, 3).map(([k, v]) => `${{ light: 'the fire', braziers: 'braziers', people: 'people', roofs: 'roofs', smoke: 'smoke' }[k]} ${Math.round(v)}`).join(' · ') || 'nothing'}</span></div>` +
      ((G.expeditions || []).map(e => `<div class="lrow"><span>Out to the ${e.dir}</span><span>${e.members.map(v => v.name).join(', ')} · ${e.phase === 'out' ? 'outbound' : e.phase === 'search' ? 'searching' : 'coming home'} · 🌾${Math.max(0, Math.floor(e.food))} 🪵${Math.max(0, Math.floor(e.wood))}</span></div>`).join('')) +
      `<div class="lrow"><span>Daily firewood</span><span>~${(fireBurnRate() * STOKE_WOOD / STOKE_FUEL).toFixed(1)} wood/day</span></div>`;
    if (G.seen.stone) html += `<div class="lrow"><span>Stone /day</span><span>${fmt(net('stone'))}</span></div>`;
    if (G.seen.iron) html += `<div class="lrow"><span>Iron /day</span><span>${fmt(net('iron'))}${G.builds.some(b => b.type === 'forge' && b.built) ? ` · edges ${forged() ? 'keen ⚒️' : 'dull'}` : ''}</span></div>`;
    if (G.seen.ember) html += `<div class="lrow"><span>Embers /day</span><span>${fmt(net('ember'))}</span></div>`;
    if (G.seen.coin) html += `<div class="lrow"><span>Coin</span><span>${Math.floor(G.res.coin)}</span></div>`;
    html +=
      `<div class="lrow"><span>People</span><span>${adults().length} grown · ${kids} young${preg ? ` · ${preg} expecting` : ''}</span></div>` +
      (G.villagers.some(v => renownTitle(v)) ? `<div class="lrow"><span>Known names</span><span>${G.villagers.filter(v => renownTitle(v)).sort((a, b) => b.renown - a.renown).slice(0, 4).map(v => `${v.name} (${renownTitle(v)})`).join(', ')}</span></div>` : '') +
      ((G.remembered || []).length ? `<div class="lrow"><span>Remembered</span><span>${G.remembered.slice(-4).map(r => r.name).join(', ')}</span></div>` : '') +
      `<div class="lrow"><span>Housing</span><span>${pop()}/${housingCap()}${G.crowded ? ` · ${G.crowded} crowded` : ''}${G.homeless ? ` · ${G.homeless} cold` : ''}</span></div>`;
    {
      // the working of the village, post by post
      const able = G.villagers.filter(v => canWork(v));
      const working = able.filter(v => v.job != null).length;
      const totalSlots = G.builds.reduce((s, b) => {
        if (!b.built && !b.halt) return s + 2;
        if (!b.built || b.halt || !workplaceViable(b)) return s;
        let n = slotsOf(b);
        if (b.maxCrew != null) n = Math.min(n, b.maxCrew);
        return s + n;
      }, 0);
      html +=
        `<div class="lrow"><span>Open posts</span><span>${Math.max(0, totalSlots - working)}</span></div>` +
        `<div class="lrow"><span>Without work</span><span>${able.length - working}</span></div>` +
        `<div class="lrow"><span>Posts changed yesterday</span><span>${G.jobChangesPrev || 0}</span></div>`;
    }
    if (G.trader.market && G.seen.coin) {
      const m = r => market(r) > 1.15 ? 'dear' : market(r) < 0.85 ? 'cheap' : 'fair';
      html += `<div class="lrow"><span>Trader's mood</span><span>${Object.keys(TRADE_GOODS).filter(r => r === 'food' || r === 'wood' || G.seen[r]).map(r => `${RES_ICON[r]}${m(r)}`).join(' ')}</span></div>`;
    }
    if (G.relics.length) html += `<div class="lrow"><span>Relics</span><span>${G.relics.length}</span></div>`;
    $('ledgerrows').innerHTML = html;
  }
}

/* selection bubble that floats over the thing itself */
function bubbleTarget() {
  if (!selected) return null;
  if (selected.kind === 'build') { const b = byId(selected.id); return b ? [b.x + 0.5, b.y, b] : null; }
  const v = G.villagers.find(x => x.id === selected.id);
  return v ? [v.x, v.y - 0.4, v] : null;
}
function refreshBubble() {
  const bub = $('bubble');
  const t = bubbleTarget();
  if (!t) { bub.classList.add('hidden'); bub.dataset.cache = ''; return; }
  bub.classList.remove('hidden');
  let inner = '', wire = null;
  if (selected.kind === 'build') {
    const b = t[2], def = BUILDS[b.type];
    const crew = G.villagers.filter(v => v.job === b.id);
    inner = `<h3>${def.emoji} ${def.name}${b.lvl > 1 ? ' ★' : ''}${b.halt ? ' · halted' : ''}${!b.built && !b.ruined ? ' · rising' : ''}${b.ruined ? ' · rubble' : ''}</h3>` +
      `<div class="sdesc">${def.desc}</div>`;
    if (b.ruined) {
      const half = Object.entries(costOf(b.type)).map(([k, v]) => `${RES_ICON[k]}${Math.ceil(v * 0.5)}`).join(' ');
      inner += `<div class="sdesc" style="color:var(--bad)">A smoulder of beams. In a few days the forest takes it — or raise it again now, on the same bones.</div>` +
        `<div class="srow"><button class="btn" id="rebuildbtn">Raise it again (${half})</button></div>`;
      wire = () => { $('rebuildbtn').onclick = () => rebuildRuin(b); };
    } else if (!b.built) {
      inner += `<div class="srow"><span>Raised</span><b>${Math.round((b.progress || 0) / def.work * 100)}%</b></div>` +
        `<div class="sdesc">${crew.length ? crew.length + ' pair(s) of hands at work.' : 'No idle hands to build it.'}</div>` +
        `<div class="srow"><button class="btn" id="rushbtn">${b.rush ? 'Hastened ✓' : 'Hasten'}</button>` +
        `<button class="btn" id="demobtn">Strike scaffold</button></div>`;
      wire = () => {
        $('rushbtn').onclick = () => { b.rush = !b.rush; assignJobs(); uiDirty = true; };
        $('demobtn').onclick = () => demolish(b);
      };
    } else {
      const maxSlots = slotsOf(b);
      if (maxSlots) {
        const cap = b.maxCrew != null ? Math.min(b.maxCrew, maxSlots) : maxSlots;
        inner += `<div class="srow"><span>Crew</span><span>` +
          `<button class="btn crewbtn" id="crewminus">−</button>` +
          ` <b>${crew.length}/${cap}</b><span class="sdesc">${cap < maxSlots ? ` (of ${maxSlots})` : ''}</span> ` +
          `<button class="btn crewbtn" id="crewplus">+</button></span></div>`;
        inner += crew.slice(0, 5).map(v => `<div class="sdesc">· ${v.name} ${v.family}${(v.apt[b.type] || 1) > 1.12 ? ' — a deft hand' : ''}${nursing(v) ? ' — cradle-bound' : ''}</div>`).join('');
        if (!crew.length && !b.halt && workplaceViable(b)) inner += `<div class="sdesc" style="color:var(--bad)">No one works here yet.</div>`;
        if (!workplaceViable(b) && b.type !== 'farm' && b.type !== 'lamplighter') inner += `<div class="sdesc" style="color:var(--bad)">Nothing left to gather in reach.</div>`;
      }
      if (b.type === 'farm') {
        const ph = { fallow: season() === 3 ? 'frozen' : 'fallow', till: 'breaking ground', sow: 'sowing', grow: b.growth >= 1 ? 'ripe' : b.growth > 0.5 ? 'swelling' : 'green shoots', harvest: 'harvest!' }[b.phase || 'fallow'];
        inner += `<div class="srow"><span>Field</span><b>${ph}</b></div>`;
      }
      if (b.type === 'cabin') {
        const residents = G.villagers.filter(v => v.home === b.id);
        inner += `<div class="srow"><span>Beds</span><b>${residents.length}/${cabinCap(b)}</b></div>`;
        inner += residents.slice(0, 6).map(v => `<div class="sdesc">· ${v.name}${v.age < ADULT_AGE ? ' (young)' : ''}${v.pregnant > 0 ? ' (expecting)' : ''}</div>`).join('') ||
          `<div class="sdesc">Stands empty.</div>`;
      }
      if (b.type === 'torch') {
        const f2 = b.fuel || 0;
        const lbl = b.eternal ? 'remembered — it needs no wood' : f2 > 20 ? 'burning strong' : f2 > 8 ? 'burning steady' : f2 > 0 ? 'wants wood, badly' : 'cold and dark — its circle belongs to the night';
        inner += `<div class="srow"><span>The flame</span><b>${lbl}</b></div>`;
        const net = brazierNetwork();
        const coming = G.villagers.find(v => v.lampFor === b.id);
        if (b.eternal) inner += `<div class="sdesc">A keeper's hearth, relit by your light. It will burn until the world ends — but it can still be broken.</div>`;
        else if (coming) inner +=`<div class="sdesc">🪔 ${coming.name} is on the way with wood.</div>`;
        else if (net.reach.has(b.id)) inner += `<div class="sdesc">On the chain of light${G.builds.some(p => p.type === 'lamplighter' && p.built && !p.ruined) ? ' — lamplighters will keep it fed.' : '. A Lamplighter\'s Post would keep it fed.'}</div>`;
        else inner += `<div class="sdesc" style="color:var(--bad)">Cut off — the chain of light is broken before it. No one can walk here; only you can feed it.</div>`;
      }
      if (b.type === 'lamplighter') {
        const net = brazierNetwork();
        const torches = G.builds.filter(t => t.type === 'torch' && t.built && !t.ruined);
        const hungry = torches.filter(t => net.reach.has(t.id) && (t.fuel || 0) < LAMP_LOW).length;
        const cut = torches.filter(t => !net.reach.has(t.id)).length;
        inner += `<div class="srow"><span>On the chain</span><b>${net.reach.size} brazier${net.reach.size === 1 ? '' : 's'}${hungry ? ` · ${hungry} hungry` : ''}</b></div>`;
        if (cut) inner += `<div class="sdesc" style="color:var(--bad)">${cut} cut off beyond a cold link — feed the gap yourself.</div>`;
        if (!torches.length) inner += `<div class="sdesc">No braziers yet. Nothing to tend.</div>`;
      }
      if (b.type === 'garrison') {
        inner += `<div class="srow"><span>Trained as</span><b>${b.troop === 'scout' ? 'scouts — sparks in the dark' : 'archers — death at a distance'}</b></div>`;
      }
      if (b.hp != null && b.hp < B_HP) {
        inner += `<div class="srow"><span>Battered</span><b>${Math.ceil(b.hp)}/${B_HP} — hands will mend it</b></div>`;
      }
      const btns = [];
      if (b.type === 'torch' && !b.eternal) btns.push(`<button class="btn" id="feedtorchbtn" ${G.res.wood < 5 || (b.fuel || 0) > 26 ? 'disabled' : ''}>Feed it (🪵5)</button>`);
      if (b.type === 'garrison') btns.push(`<button class="btn" id="troopbtn">${b.troop === 'scout' ? '→ Bows' : '→ Scouts'}</button>`);
      if (maxSlots) btns.push(`<button class="btn" id="haltbtn">${b.halt ? 'Resume' : 'Halt'}</button>`);
      if (b.lvl === 1 && !['torch', 'palisade'].includes(b.type)) {
        const uc = upgradeCost(b);
        btns.push(`<button class="btn" id="upbtn" ${canAfford(uc) ? '' : 'disabled'}>★ ${Object.entries(uc).map(([k, v]) => `${RES_ICON[k]}${v}`).join(' ')}</button>`);
      }
      if (GATHER_KINDS[b.type] || b.type === 'hunter') btns.push(`<button class="btn" id="focusbtn">${uiMode === 'focus' ? 'Tap the map…' : 'Move work'}</button>`);
      if (!b.eternal) btns.push(`<button class="btn" id="demobtn">Dismantle</button>`);
      inner += `<div class="srow">${btns.join('')}</div>`;
      wire = () => {
        const ftb = $('feedtorchbtn'); if (ftb) ftb.onclick = () => feedBrazier(b);
        const trb = $('troopbtn'); if (trb) trb.onclick = () => { b.troop = b.troop === 'scout' ? 'archer' : 'scout'; for (const v of G.villagers) if (v.job === b.id) v.hp = null; uiDirty = true; };
        const cm = $('crewminus'), cp2 = $('crewplus');
        if (cm) cm.onclick = () => {
          const cap = b.maxCrew != null ? b.maxCrew : slotsOf(b);
          b.maxCrew = Math.max(0, cap - 1);
          for (const v of G.villagers.filter(v => v.job === b.id).slice(b.maxCrew)) { v.job = null; v.equipped = false; }
          assignJobs(); uiDirty = true;
        };
        if (cp2) cp2.onclick = () => {
          const cap = b.maxCrew != null ? b.maxCrew : slotsOf(b);
          b.maxCrew = Math.min(slotsOf(b), cap + 1);
          if (b.maxCrew >= slotsOf(b)) b.maxCrew = null;
          assignJobs(); uiDirty = true;
        };
        const hb = $('haltbtn'); if (hb) hb.onclick = () => { b.halt = !b.halt; assignJobs(); uiDirty = true; };
        const ub = $('upbtn'); if (ub) ub.onclick = () => upgradeBuilding(b);
        const fcb = $('focusbtn'); if (fcb) fcb.onclick = () => { uiMode = uiMode === 'focus' ? null : 'focus'; uiDirty = true; setStatus('Tap a spot near the building to send its crew there.'); };
        const db = $('demobtn'); if (db) db.onclick = () => demolish(b);
      };
    }
  } else {
    const v = t[2];
    const stage = v.age < BABY_AGE ? 'little one' : v.age < ADULT_AGE ? 'child' : v.age >= ELDER_AGE ? 'elder' : 'adult';
    const vrole = roleOf(v);
    const job = v.injured > G.day ? 'healing' : vrole ? vrole : v.job != null ? (BUILDS[byId(v.job)?.type]?.name || '—') : (v.age < ADULT_AGE ? 'underfoot' : 'no work');
    const sp2 = v.spouse != null ? G.villagers.find(o => o.id === v.spouse) : null;
    const crafts = JOB_TYPES.filter(j => craftTitle(v, j)).sort((a, b) => v.apt[b] - v.apt[a]).map(j => craftTitle(v, j));
    const cur = v.job != null && byId(v.job) ? byId(v.job).type : null;
    const learning = cur && CRAFT[cur] && !craftTitle(v, cur) ? `learning to be a ${CRAFT[cur]} (${Math.round(clamp(((v.apt[cur] || 1) - 0.85) / (SEASONED - 0.85), 0, 1) * 100)}% to seasoned)` : null;
    const fame = renownTitle(v), deeds = [];
    if (v.kills) deeds.push(`${v.kills} brought down`);
    if (v.expeditions) deeds.push(`${v.expeditions} expedition${v.expeditions > 1 ? 's' : ''}`);
    inner = `<h3>${v.age < ADULT_AGE ? '👶' : '🧍'} ${v.name} ${v.family}${fame ? ` <span class="fame">★ ${fame}</span>` : ''}</h3>` +
      `<div class="sdesc">${stage} · ${job} · ${v.state}${v.pregnant > 0 ? ' · with child' : ''}${sp2 ? ` · bound to ${sp2.name}` : ''}</div>` +
      (v.past ? `<div class="past">${v.past}</div>` : '') +
      `<div class="thought">“${thoughtFor(v)}”</div>` +
      (vrole && vrole !== 'scout' ? `<div class="sdesc">Stands at ${'♥'.repeat(Math.max(1, Math.ceil(v.hp != null ? v.hp : 3)))}${'♡'.repeat(Math.max(0, 3 - Math.ceil(v.hp != null ? v.hp : 3)))} — mends with a bed and a meal.</div>` : '') +
      (v.trait && TRAITS[v.trait] ? `<div class="sdesc">✦ <b>${TRAITS[v.trait].n}</b> — ${TRAITS[v.trait].d}</div>` : '') +
      (crafts.length ? `<div class="sdesc">⚒ ${crafts.join(', ')}</div>` : '') +
      (learning ? `<div class="sdesc">⚒ ${learning}</div>` : '') +
      (deeds.length ? `<div class="sdesc">★ ${deeds.join(' · ')}</div>` : '') +
      ((v.scars || []).length ? `<div class="sdesc">Scars: ${v.scars.map(sc => `${sc.t} (year ${sc.y})`).join('; ')}</div>` : '');
    wire = () => {};
  }
  if (bub.dataset.cache !== inner) {
    bub.dataset.cache = inner;
    bub.innerHTML = inner;
    if (wire) wire();
  }
  // float it over the target
  const sx = t[0] * TILE * cam.z + cam.x;
  const sy = t[1] * TILE * cam.z + cam.y;
  const bw = bub.offsetWidth, bh = bub.offsetHeight;
  let left = clamp(sx - bw / 2, 8, window.innerWidth - bw - 8);
  let top = sy - bh - 16;
  const below = top < 56;
  if (below) top = sy + 24;
  bub.classList.toggle('below', below);
  bub.style.left = left + 'px';
  bub.style.top = clamp(top, 8, window.innerHeight - bh - 8) + 'px';
}
function refreshSlots() {
  $('setseed').textContent = G ? `${G.seedStr} (${BIOMES[G.biome] ? BIOMES[G.biome].name : ''})` : '—';
  $('soundtoggle').textContent = settings.sound ? 'On' : 'Off';
  refreshJournalRow();
  let html = '';
  for (const slot of ['1', '2', '3']) {
    const info = slotInfo(slot);
    html += `<div class="setrow"><span>Slot ${slot}: ${info ? `${info.seed} — ${info.date}, ${info.pop} souls` : 'empty'}</span>` +
      `<span><button class="btn" data-save="${slot}">Save</button> <button class="btn" data-load="${slot}" ${info ? '' : 'disabled'}>Load</button></span></div>`;
  }
  $('slotrows').innerHTML = html;
}

/* ---------- camera & input ---------- */
function resize() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
}
function minZoom() {
  return Math.max(0.3, Math.min(window.innerWidth, window.innerHeight) / ((lightAnim * 2 + 16) * TILE));
}
/* the zoom levels where pixel art stays honest: k device pixels per art pixel, k whole */
function zoomStops() {
  const out = [];
  for (let k = 1; k / dpr <= 4.001; k++) if (k / dpr >= minZoom() - 1e-6) out.push(k / dpr);
  return out;
}
function snapZoom(z) {
  if (z * dpr < 1) return clamp(z, minZoom(), 4);        // far out, the map view zooms freely
  const st = zoomStops();
  return st.length ? st.reduce((a, b) => Math.abs(b - z) < Math.abs(a - z) ? b : a) : z;
}
function stepZoom(z, dir) {
  const st = zoomStops();
  if (dir > 0) { const n = st.find(v => v > z + 1e-6); return n != null ? n : z * dpr < 1 ? Math.min(z * 1.25, st[0] || 4) : z; }
  for (let i = st.length - 1; i >= 0; i--) if (st[i] < z - 1e-6) return st[i];
  return clamp(z / 1.25, minZoom(), 4);                  // below the first stop: a free map zoom
}
function centerCam(zoomIn) {
  if (zoomIn) { cam.z = snapZoom(2.6); zoomTarget = cam.z; }
  cam.z = clamp(cam.z, minZoom(), 4);
  zoomTarget = clamp(zoomTarget, minZoom(), 4);
  cam.x = window.innerWidth / 2 - (HX + 0.5) * TILE * cam.z;
  cam.y = window.innerHeight / 2 - (HY + 0.5) * TILE * cam.z;
}
function focusCam(x, y) {
  zoomTarget = snapZoom(Math.max(cam.z, 1.6));
  cam.z = zoomTarget;
  cam.x = window.innerWidth / 2 - (x + 0.5) * TILE * cam.z;
  cam.y = window.innerHeight / 2 - (y + 0.5) * TILE * cam.z;
  pulse = { x, y, until: performance.now() + 1600 };
}
const toWorld = (mx, my) => [(mx - cam.x) / cam.z / TILE, (my - cam.y) / cam.z / TILE];

function handleTap(mx, my, shiftHeld) {
  if (!G || modalOpen) return;
  const [wx, wy] = toWorld(mx, my);
  const x = Math.floor(wx), y = Math.floor(wy);
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  if (uiMode === 'focus' && selected && selected.kind === 'build') {
    const b = byId(selected.id);
    if (b && Math.hypot(x - b.x, y - b.y) <= 7 && isLit(x, y)) {
      b.focus = [x, y]; b.tx = null;
      log(`${BUILDS[b.type].name}'s crew will work the ground near there now.`, '', [x, y]);
      uiMode = null; uiDirty = true;
    } else setStatus('Too far from the building, or outside the light.');
    return;
  }
  if (buildMode) {
    // one click, one building — hold shift to keep placing (desktop only)
    const before = G.builds.length;
    tryPlace(buildMode, x, y);
    if (G.builds.length > before && !shiftHeld) { buildMode = null; uiDirty = true; }
    return;
  }
  // tapping a brazier feeds it — same gesture as the hearth
  {
    const tb = buildAt(x, y);
    if (tb && tb.type === 'torch' && tb.built && !tb.ruined) {
      feedBrazier(tb);
      selected = { kind: 'build', id: tb.id };
      uiDirty = true;
      return;
    }
  }
  if (x === HX && y === HY) { stoke(); return; }
  const b = buildAt(x, y);
  const alreadyThis = b && selected && selected.kind === 'build' && selected.id === b.id;
  if (b && !alreadyThis) { selected = { kind: 'build', id: b.id }; uiMode = null; sfx('click'); uiDirty = true; return; }
  let pv = null, pd = 0.7;
  for (const v of G.villagers) {
    const d = Math.hypot(v.x - wx, v.y - wy);
    if (d < pd) { pd = d; pv = v; }
  }
  if (pv) selected = { kind: 'vill', id: pv.id };
  else selected = b ? { kind: 'build', id: b.id } : null;
  uiMode = null;
  uiDirty = true;
}

canvas.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  mouse.down = true; mouse.dragged = false;
  mouse.sx = mouse.x = e.clientX; mouse.sy = mouse.y = e.clientY;
});
window.addEventListener('mouseup', e => {
  if (e.button !== 0 || !mouse.down) return;
  mouse.down = false;
  if (mouse.dragged) return;
  handleTap(mouse.x, mouse.y, e.shiftKey);
});
canvas.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (buildMode) { buildMode = null; uiDirty = true; return; }
  if (uiMode) { uiMode = null; uiDirty = true; return; }
  if (selected) { selected = null; uiDirty = true; return; }
  $('buildpop').classList.toggle('hidden');
});
canvas.addEventListener('mousemove', e => {
  mouse.x = e.clientX; mouse.y = e.clientY;
  if (mouse.down) {
    const dx = e.clientX - mouse.sx, dy = e.clientY - mouse.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      mouse.dragged = true;
      cam.x += e.movementX; cam.y += e.movementY;
    }
  } else if (G) hoverStatus();
});
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  zoomAnchor = [e.clientX, e.clientY];
  zoomTarget = stepZoom(zoomTarget, e.deltaY < 0 ? 1 : -1);
}, { passive: false });

/* touch: drag pans, pinch zooms, tap inspects, long-press opens the build menu */
const touches = new Map();
let pinchDist = 0, longPress = null, touchMoved = false;
canvas.addEventListener('touchstart', e => {
  e.preventDefault();
  for (const t of e.changedTouches) touches.set(t.identifier, { x: t.clientX, y: t.clientY });
  if (touches.size === e.changedTouches.length) touchMoved = false;
  if (touches.size === 1) {
    const t = e.changedTouches[0];
    mouse.x = t.clientX; mouse.y = t.clientY;
    clearTimeout(longPress);
    longPress = setTimeout(() => {
      if (!touchMoved) { touchMoved = true; $('buildpop').classList.toggle('hidden'); if (navigator.vibrate) navigator.vibrate(15); }
    }, 480);
  } else if (touches.size >= 2) {
    touchMoved = true;
    clearTimeout(longPress);
    const [a, b] = [...touches.values()];
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
  }
}, { passive: false });
canvas.addEventListener('touchmove', e => {
  e.preventDefault();
  if (touches.size === 1) {
    const t = e.changedTouches[0];
    const prev = touches.get(t.identifier);
    if (!prev) return;
    const dx = t.clientX - prev.x, dy = t.clientY - prev.y;
    if (Math.abs(t.clientX - mouse.x) + Math.abs(t.clientY - mouse.y) > 9) touchMoved = true;
    if (touchMoved) { cam.x += dx; cam.y += dy; clearTimeout(longPress); }
    touches.set(t.identifier, { x: t.clientX, y: t.clientY });
  } else if (touches.size === 2) {
    touchMoved = true;
    for (const t of e.changedTouches) touches.set(t.identifier, { x: t.clientX, y: t.clientY });
    const [a, b] = [...touches.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist > 0) {
      zoomAnchor = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      zoomTarget = clamp(zoomTarget * (d / pinchDist), minZoom(), 4);
    }
    pinchDist = d;
  }
}, { passive: false });
canvas.addEventListener('touchend', e => {
  e.preventDefault();
  clearTimeout(longPress);
  for (const t of e.changedTouches) touches.delete(t.identifier);
  if (touches.size === 0 && !touchMoved && e.changedTouches.length === 1) {
    const t = e.changedTouches[0];
    handleTap(t.clientX, t.clientY);
  }
  if (touches.size < 2) pinchDist = 0;
}, { passive: false });
canvas.addEventListener('touchcancel', e => {
  e.preventDefault();
  clearTimeout(longPress);
  for (const t of e.changedTouches) touches.delete(t.identifier);
  touchMoved = true;
  if (touches.size < 2) pinchDist = 0;
}, { passive: false });

function hoverStatus() {
  const [wx, wy] = toWorld(mouse.x, mouse.y);
  const x = Math.floor(wx), y = Math.floor(wy);
  if (x < 0 || y < 0 || x >= W || y >= H || !isLit(x, y)) {
    if (buildMode) setStatus(`Placing ${BUILDS[buildMode].name} — click inside the light. Right-click to cancel.`);
    return;
  }
  for (const v of G.villagers) {
    if (Math.hypot(v.x - wx, v.y - wy) < 0.6 && !buildAt(x, y)) {
      setStatus(`${v.name} ${v.family} — ${v.state}.`);
      return;
    }
  }
  const t = tile(x, y);
  const names = {
    grass: G.wear[idx(x, y)] >= 12 ? 'A well-worn road' : G.wear[idx(x, y)] >= 4 ? 'A faint trail' : '',
    tree: t.amt < 4 ? 'Young trees' : 'Trees',
    berry: t.amt > 2 ? 'A berry thicket' : 'A picked-over thicket',
    stone: 'A stone outcrop', water: isWinter() ? 'Ice — solid enough to walk' : (t.fish && t.amt > 3 ? 'Something moves beneath the water' : 'Deep water'),
    ruin: 'Old ruins. Something faintly warm beneath.',
    ancient: 'An ancient tree. It glows from within.',
    road: 'Cracked black stone, too straight for nature. The old road.',
    pylon: 'The iron tree. It carried the other kind of light, once.',
    derrick: t.amt > 0 ? 'The black derrick. The ground beneath is warm.' : 'The black derrick, drained cold.',
    hulk: 'A husk of rusted metal with seats for six.',
    mast: G.flags.mastAwake ? 'The Listening Mast. Someone sits at its foot, listening.' : 'A steel needle, humming. Something is talking along its wires.',
    coldhearth: 'A ring of blackened stones. A fire was kept here, once. Bring it light.',
    vault: t.amt > 0 ? 'A sealed steel door with a registry crest. Warm. Delvers could open it.' : 'The vault, standing open. Every file inside it open too.',
    statue: 'A figure pointing at nothing. Its face has been carefully removed.',
  };
  let s = names[t.t] ?? '';
  const b = buildAt(x, y);
  if (b) s = `${BUILDS[b.type].name}${!b.built ? ' (rising)' : ''}`;
  if (x === HX && y === HY) s = 'The Hearth. Click to throw wood on.';
  if (buildMode) {
    const info = placeInfo(buildMode, x, y);
    s = info.ok ? ghostAdvice(buildMode, x, y) : `${info.why}.`;
  }
  if (s) setStatus(s); else $('statusbar').textContent = '';
}
/* warn when a building is going somewhere unwise (#far from beds, #thin resources) */
function ghostAdvice(type, x, y) {
  const probs = [];
  const kinds = GATHER_KINDS[type];
  if (kinds || type === 'hunter') {
    let n = 0;
    for (const [dx, dy] of OFFS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const tt = G.tiles[idx(nx, ny)];
      if (type === 'hunter') { if (tt.t === 'tree' || tt.t === 'ancient') n++; }
      else if (kinds.includes(tt.t === 'water' ? (tt.fish ? 'fish' : 'water') : tt.t) && (tt.t === 'water' || tt.amt > 0)) n++;
    }
    if (n === 0) probs.push('nothing to work here');
    else if (n < 4 && type !== 'fisher') probs.push('slim pickings here');
  }
  let nearestBed = Math.abs(x - HX) + Math.abs(y - HY);
  for (const c of G.builds) if (c.type === 'cabin' && c.built)
    nearestBed = Math.min(nearestBed, Math.abs(x - c.x) + Math.abs(y - c.y));
  if (nearestBed > 16) probs.push('a long walk from any bed');
  return probs.length ? '⚠ ' + probs.join(' · ') : 'Good ground. Click to build.';
}

window.addEventListener('keydown', e => {
  if (modalOpen) {
    if (e.key === 'Escape') {
      if (!$('giftmodal').classList.contains('hidden') || !$('choicemodal').classList.contains('hidden') || !$('intromodal').classList.contains('hidden')) return;
      hideModal('settingsmodal');
      hideModal('chartmodal');
      hideModal('expedmodal');
    }
    if ((e.key === 'm' || e.key === 'M') && !$('chartmodal').classList.contains('hidden')) hideModal('chartmodal');
    return;
  }
  if (e.key === 'm' || e.key === 'M') { openChart(); return; }
  if (!G) return;
  const pan = 40;
  if (e.key === ' ') { e.preventDefault(); G.speed = G.speed === 0 ? 1 : 0; uiDirty = true; }
  else if (e.key === '1') { G.speed = 1; uiDirty = true; }
  else if (e.key === '2') { G.speed = 3; uiDirty = true; }
  else if (e.key === '3') { G.speed = 8; uiDirty = true; }
  else if (e.key === '+' || e.key === '=') { zoomAnchor = null; zoomTarget = stepZoom(zoomTarget, 1); }
  else if (e.key === '-') { zoomAnchor = null; zoomTarget = stepZoom(zoomTarget, -1); }
  else if (e.key === 'ArrowUp' || e.key === 'w') cam.y += pan;
  else if (e.key === 'ArrowDown' || e.key === 's') cam.y -= pan;
  else if (e.key === 'ArrowLeft' || e.key === 'a') cam.x += pan;
  else if (e.key === 'ArrowRight' || e.key === 'd') cam.x -= pan;
  else if (e.key === 'Escape') {
    if (buildMode) buildMode = null;
    else if (uiMode) uiMode = null;
    else if (!$('buildpop').classList.contains('hidden')) $('buildpop').classList.add('hidden');
    else if (!$('chronpanel').classList.contains('hidden')) $('chronpanel').classList.add('hidden');
    else selected = null;
    uiDirty = true;
  }
});

/* ---------- particles ---------- */
const sparks = [], smokes = [], flakes = [], critters = [], arrows = [];
function updateCritters(dt) {
  const lodges = G.builds.filter(b => b.type === 'hunter' && b.built);
  if (lodges.length && critters.length < 5 && Math.random() < dt * 0.7) {
    const L = choice(lodges);
    const [fx, fy] = focusPos(L);
    const a = Math.random() * Math.PI * 2, d = 2 + Math.random() * 3.5;
    critters.push({ x: fx + 0.5 + Math.cos(a) * d, y: fy + 0.5 + Math.sin(a) * d, a: Math.random() * Math.PI * 2, life: 5 + Math.random() * 5, hop: Math.random() * 7 });
  }
  for (const c of critters) {
    c.life -= dt; c.hop += dt * 7;
    if (Math.sin(c.hop) > 0.2) { c.x += Math.cos(c.a) * dt * 1.6; c.y += Math.sin(c.a) * dt * 1.6; }
    else if (Math.random() < dt * 2) c.a += (Math.random() - 0.5) * 2;
    // hunters actually hunt: a working hunter nearby looses an arrow
    for (const v of G.villagers) {
      const d = Math.hypot(v.x - c.x, v.y - c.y);
      if (v.state === 'work' && v.job != null && byId(v.job)?.type === 'hunter' && d < 4.5 && d > 1 && !v.carry && Math.random() < dt * 0.8) {
        arrows.push({ x1: v.x, y1: v.y - 0.3, x2: c.x, y2: c.y, t: 0 });
        c.life = Math.min(c.life, 0.18);
        c.shot = true;
        v.carry = { x: c.x, y: c.y, got: false };     // one shot, then carry it home
        sfx('chop');
        break;
      }
      if (!c.shot && d < 2.2) { c.a = Math.atan2(c.y - v.y, c.x - v.x); c.x += Math.cos(c.a) * dt * 5; c.y += Math.sin(c.a) * dt * 5; c.life -= dt * 2; break; }
    }
  }
  for (let i = critters.length - 1; i >= 0; i--) if (critters[i].life <= 0) critters.splice(i, 1);
  for (const a of arrows) a.t += dt * 6;
  for (let i = arrows.length - 1; i >= 0; i--) if (arrows[i].t >= 1.3) arrows.splice(i, 1);
}
const chips = [];
function updateParticles(dt) {
  updateCritters(dt);
  const now = animClock;
  // stone chips fly where picks are working
  if (G && chips.length < 14 && Math.random() < dt * 3) {
    for (const b of G.builds) {
      if (b.type !== 'quarry' || !b.built || b.tx == null) continue;
      if (!G.villagers.some(v => v.job === b.id && v.state === 'work')) continue;
      chips.push({ x: b.tx % W + 0.5, y: Math.floor(b.tx / W) + 0.4, vx: (Math.random() - 0.5) * 2.4, vy: -(1 + Math.random()), life: 0.6 });
      break;
    }
  }
  for (const c of chips) { c.x += c.vx * dt; c.y += c.vy * dt; c.vy += dt * 5; c.life -= dt; }
  for (let i = chips.length - 1; i >= 0; i--) if (chips[i].life <= 0) chips.splice(i, 1);
  if (G && G.fire.lit && sparks.length < 26 && Math.random() < 0.5) {
    sparks.push({ x: HX + 0.5 + (Math.random() - 0.5) * 0.6, y: HY + 0.4, vy: -(0.8 + Math.random()), vx: (Math.random() - 0.5) * 0.4, life: 1 });
  }
  for (const s of sparks) { s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt * (0.8 + Math.random() * 0.4); }
  for (let i = sparks.length - 1; i >= 0; i--) if (sparks[i].life <= 0) sparks.splice(i, 1);
  if (G && smokes.length < 18 && Math.random() < 0.25) {
    const cabins = G.builds.filter(b => b.type === 'cabin' && b.built);
    if (cabins.length) {
      const c = choice(cabins);
      smokes.push({ x: c.x + 0.7, y: c.y + 0.1, life: 1 });
    }
  }
  for (const s of smokes) { s.y -= dt * 0.5; s.x += Math.sin(now / 600 + s.y * 4) * dt * 0.2; s.life -= dt * 0.35; }
  for (let i = smokes.length - 1; i >= 0; i--) if (smokes[i].life <= 0) smokes.splice(i, 1);
  const snowA = snowAmount();
  if (G && snowA > 0.05) {
    const target = Math.round(50 * snowA);
    while (flakes.length < target) flakes.push({ x: Math.random() * window.innerWidth, y: Math.random() * window.innerHeight, s: 0.5 + Math.random() });
    while (flakes.length > target) flakes.pop();
    for (const fl of flakes) {
      fl.y += fl.s * 28 * dt; fl.x += Math.sin(now / 900 + fl.y / 30) * 12 * dt;
      if (fl.y > window.innerHeight) { fl.y = -4; fl.x = Math.random() * window.innerWidth; }
    }
  } else flakes.length = 0;
}

/* ---------- rendering ---------- */
const BIOME_STYLE = {
  heartwood:  { grass: ['#27331f', '#2b361d', '#33321c', '#4d555f'], water: '#17354c' },
  lakeland:   { grass: ['#26351f', '#2a381e', '#32331d', '#4b545e'], water: '#15425e' },
  riverlands: { grass: ['#293620', '#2d391e', '#35341d', '#4d555f'], water: '#1a4258' },
  alpine:     { grass: ['#2c332b', '#2e3530', '#34352c', '#5a646e'], water: '#1a3a50' },
  coast:      { grass: ['#2b3520', '#30381f', '#37361e', '#505a64'], water: '#14506a' },
  meadow:     { grass: ['#2d3b1e', '#33401d', '#3b3c1c', '#4f5760'], water: '#17354c' },
};
const bstyle = () => BIOME_STYLE[G.biome] || BIOME_STYLE.heartwood;
const TILE_BG = { tree: '#222f1c', berry: '#27331f', stone: '#33363c', ruin: '#2b2a33', ancient: '#1c332c', road: '#3c3c42', pylon: '#2b3326', derrick: '#332f2a', hulk: '#2f3328',
  mast: '#2a2f30', coldhearth: '#2c2a26', vault: '#2e3034', statue: '#2c3029' };
const tHash = (x, y) => ((x * 73856093) ^ (y * 19349663)) >>> 0;

function hexLerp(a, b, t) {
  const pa = [parseInt(a.slice(1, 3), 16), parseInt(a.slice(3, 5), 16), parseInt(a.slice(5, 7), 16)];
  const pb = [parseInt(b.slice(1, 3), 16), parseInt(b.slice(3, 5), 16), parseInt(b.slice(5, 7), 16)];
  return `rgb(${Math.round(lerp(pa[0], pb[0], t))},${Math.round(lerp(pa[1], pb[1], t))},${Math.round(lerp(pa[2], pb[2], t))})`;
}
/* seasons slide into one another instead of snapping */
function grassNow() {
  const b = seasonBlend();
  const g = bstyle().grass;
  return b.t > 0 ? hexLerp(g[b.s], g[b.next], b.t) : g[b.s];
}
function snowAmount() {
  if (!G) return 0;
  const b = seasonBlend();
  if (b.s === 3) return b.t > 0 ? 1 - b.t * 0.8 : Math.min(1, ((G.day % DAYS_PER_YEAR) % DAYS_PER_SEASON) / 2 + 0.2);
  if (b.s === 2 && b.t > 0) return b.t * 0.5;       // first flurries of late autumn
  if (b.s === 0) return Math.max(0, 0.5 - ((G.day % DAYS_PER_YEAR) % DAYS_PER_SEASON) / 4);  // thaw
  return 0;
}
function nightAlpha() {
  const f = G.day % 1;
  // 1 at midnight, 0 at noon (it used to be the other way round: lit windows at midday, crickets at noon)
  return clamp((Math.cos(f * Math.PI * 2) + 1) / 2 * 1.4 - 0.2, 0, 1);
}

/* Shared light falloff. Every flame — the Hearth or a brazier — clears the same soft hole in one
   dark veil and pools the same warmth over it; lookouts' sight clears part of the veil with no
   warmth, and a brazier being placed shows a faint promise of its circle. Sources are in screen
   space: { x, y, r, power, vision?, ghost? }. By night the circle dims a little toward its rim,
   but its working middle always stays clear. Self-contained, so tests can drive it directly. */
function drawLightSources(cw, ch, sources, night) {
  if (darknessCanvas.width !== canvas.width || darknessCanvas.height !== canvas.height) {
    darknessCanvas.width = canvas.width; darknessCanvas.height = canvas.height;
  }
  darknessCtx.setTransform(1, 0, 0, 1, 0, 0);
  darknessCtx.clearRect(0, 0, darknessCanvas.width, darknessCanvas.height);
  darknessCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  darknessCtx.globalCompositeOperation = 'source-over';
  // the night is bluer than the day's dark, and the fire's warmth reads against it
  darknessCtx.fillStyle = `rgba(${Math.round(7 - 3 * night)},${Math.round(9 - 2 * night)},${Math.round(13 + 6 * night)},0.96)`;
  darknessCtx.fillRect(0, 0, cw, ch);
  darknessCtx.globalCompositeOperation = 'destination-out';
  // erasing alpha a from the 0.96 veil leaves 0.96·(1−a): solve for the shade we want left
  const cut = left => Math.max(0, 1 - left / 0.96);
  for (const s of sources) {
    const k = s.ghost ? 0.45 : s.vision ? 0.42 : 1;     // a preview is only a promise of light; sight is not light
    const light = darknessCtx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
    light.addColorStop(0, `rgba(0,0,0,${cut(0.04 + night * 0.1) * k})`);
    light.addColorStop(0.55, `rgba(0,0,0,${cut(0.07 + night * 0.11) * k})`);
    light.addColorStop(0.82, `rgba(0,0,0,${cut(0.2 + night * 0.25) * k})`);
    light.addColorStop(1, 'rgba(0,0,0,0)');
    darknessCtx.fillStyle = light;
    // only the part of the light's square that is on screen (a big light up close is mostly off it)
    const lx0 = Math.max(0, s.x - s.r), ly0 = Math.max(0, s.y - s.r), lx1 = Math.min(cw, s.x + s.r), ly1 = Math.min(ch, s.y + s.r);
    if (lx1 > lx0 && ly1 > ly0) darknessCtx.fillRect(lx0, ly0, lx1 - lx0, ly1 - ly0);
  }
  darknessCtx.globalCompositeOperation = 'source-over';
  ctx.drawImage(darknessCanvas, 0, 0, cw, ch);
  for (const s of sources) {
    if (s.ghost || s.vision || s.power <= 0) continue;
    const warmth = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
    warmth.addColorStop(0, `rgba(255,174,76,${0.12 + s.power * 0.1 + night * s.power * 0.04})`);
    warmth.addColorStop(0.65, `rgba(255,174,76,${0.04 + s.power * 0.04})`);
    warmth.addColorStop(1, 'rgba(255,174,76,0)');
    ctx.fillStyle = warmth;
    const wx0 = Math.max(0, s.x - s.r), wy0 = Math.max(0, s.y - s.r), wx1 = Math.min(cw, s.x + s.r), wy1 = Math.min(ch, s.y + s.r);
    if (wx1 > wx0 && wy1 > wy0) ctx.fillRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
  }
}

/* each building type has its own silhouette; the hash varies the shade */

/* a villager you can read at a glance */

/* the village animal — every one its own colors */


/* ============================================================
   ART — "firelight and ink"
   The light paints detail; the dark keeps only shapes. Close to a
   flame, things get colour, a warm rim on the side that faces it and
   a shadow thrown away from it. Toward the edge they thin to ink
   silhouettes; past it there is only mist, and now and then, eyes.
   The ground is a soft wash baked once into a cache — never a grid.
   ============================================================ */
const hexRgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mixRgb = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c, a) => a == null ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})` : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
/* the flames that paint this frame, and how strongly a point is painted by them */
let artLights = [], artNight = 0, artSun = [0, 0.4];
const _la = { k: 0, ax: 0, ay: -1, det: 0, sx: 0, sy: 0, rim: 0 };
function prepArtLights(R) {
  const fireP = G.fire.lit ? 0.55 + 0.45 * G.fire.fuel / FUEL_MAX : 0.22;
  artLights = [{ x: HX + 0.5, y: HY + 0.5, r: R, p: fireP }];
  for (const t of TORCHES) {
    const tr = torchAnim.get(t.id) || 0;
    if (tr > 0.05) artLights.push({ x: t.x + 0.5, y: t.y + 0.5, r: tr, p: 0.8 * Math.min(1, 0.4 + (t.fuel || 0) / 24) });
  }
  artNight = nightAlpha();
  // the sun crosses from east to west; its shadows swing with it
  const f = G.day % 1;
  artSun = [(f - 0.55) * 1.5, 0.42];
}
function lightAt(x, y) {
  let best = 0, lx = HX + 0.5, ly = HY + 0.5;
  for (const L of artLights) {
    const d = Math.hypot(x - L.x, y - L.y);
    const k = clamp(1.12 - d / (L.r + 0.5), 0, 1) * L.p;
    if (k > best) { best = k; lx = L.x; ly = L.y; }
  }
  const dx = lx - x, dy = ly - y, dd = Math.hypot(dx, dy) || 1;
  _la.k = best; _la.ax = dx / dd; _la.ay = dy / dd;
  // detail: how much of the thing the eye is allowed to see
  _la.det = best > 0.02 ? clamp(best * 1.35 + (1 - artNight) * 0.22, 0, 1) : 0;
  // shadows: thrown by the sun by day, by the nearest flame by night
  const n = artNight * Math.min(1, best * 2.2);
  _la.sx = artSun[0] * (1 - n) - _la.ax * n * 1.1;
  _la.sy = artSun[1] * (1 - n) - _la.ay * n * 1.1;
  // the warm rim on the fire-facing side — strongest at night
  _la.rim = best * (0.12 + 0.6 * artNight);
  return _la;
}

/* ---------- the ground, a pixel at a time ----------
   Painted straight into pixels in 12×12-tile chunks: dithered tones, blades of grass, leaf
   litter, pebbles, the odd wildflower. Borders between meadow, wood, stone and water are warped
   by noise into organic pixel shorelines. Trails, courtyards and the flagstones round the fire
   are worn into the same pixels. A chunk repaints only when something in it changed, and only
   a couple per frame, nearest the eye first. */
const CHUNK = 12, CHN = W / CHUNK, CPX = CHUNK * TILE;
const chunks = Array.from({ length: CHN * CHN }, () => ({ cv: null, dirty: true }));
let groundKey = '', groundKinds = null, groundPal = null;
let trailLv = null, trailCourt = null, courtyardProps = [];
const wearLevel = w => w >= 18 ? 4 : w >= 12 ? 3 : w >= 7 ? 2 : w >= 3 ? 1 : 0;
const hearthClear = () => 1.7 + Math.min(1.6, G.hearth.level * 0.14);   // the trodden ring around the fire
function groundKind(t) {
  const k = t.t;
  if (k === 'water') return 'w';
  if (k === 'tree' || k === 'ancient') return 'f';
  if (k === 'stone') return 's';
  if (k === 'road') return 'r';
  return 'g';
}
const pxh = (x, y) => { let n = Math.imul(x, 374761393) + Math.imul(y, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
function markChunk(tx, ty) {
  const cx = Math.floor(tx / CHUNK), cy = Math.floor(ty / CHUNK);
  if (cx >= 0 && cy >= 0 && cx < CHN && cy < CHN) chunks[cy * CHN + cx].dirty = true;
}
const markAround = (tx, ty) => { for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) markChunk(tx + dx, ty + dy); };
function groundColours() {
  const b = seasonBlend(), st = bstyle();
  const tq = Math.round(b.t * 4) / 4;
  const grass = mixRgb(hexRgb(st.grass[b.s]), hexRgb(st.grass[b.next]), tq);
  const water = hexRgb(st.water);
  const snow = Math.round(snowAmount() * 6) / 6, winter = season() === 3;
  // four tones per ground: shadow (cool), shade, base, light (warm)
  const tones = (c, k) => [mixRgb(c, [18, 22, 40], 0.34 * k), mixRgb(c, [22, 26, 40], 0.16 * k), c, mixRgb(c, [255, 238, 190], 0.11 * k)];
  return {
    key: `${G.seedStr}|${b.s}|${tq}|${snow}|${winter}|${G.hearth.level}`,
    g: tones(grass, 1), blade: mixRgb(grass, [232, 236, 160], 0.24), bladeD: mixRgb(grass, [8, 18, 10], 0.32),
    f: tones(mixRgb(grass, [40, 30, 18], 0.42), 1), litter: mixRgb([118, 86, 46], grass, 0.25),
    s: tones(mixRgb(grass, [96, 96, 102], 0.56), 1), pebble: [154, 152, 150], pebbleD: [70, 70, 74],
    r: tones([62, 62, 68], 1), moss: mixRgb([86, 112, 58], grass, 0.3), crackR: [30, 30, 34],
    deep: tones(mixRgb(water, [4, 10, 24], 0.38), 0.5), shallow: tones(mixRgb(water, [84, 126, 126], 0.32), 0.5), foam: [176, 206, 214],
    ice: tones([126, 148, 168], 0.6), crack: [214, 228, 238],
    tramp: tones(mixRgb(grass, [124, 106, 70], 0.45), 0.7), earth: tones([106, 88, 62], 1), packed: tones([122, 104, 78], 0.9),
    flag: tones([132, 126, 116], 1), mortar: [76, 66, 54], grit: [146, 132, 108], gritD: [78, 64, 48],
    snowT: [[188, 198, 214], [208, 216, 228], [228, 234, 242], [244, 247, 251]], slush: tones([124, 124, 130], 0.6),
    flowers: [[232, 200, 80], [236, 236, 244], [214, 112, 132], [168, 140, 220]],
    snow, winter, spring: b.s === 0 || b.s === 1,
  };
}
function kindAt(wx, wy) {
  const tx = clamp(Math.floor(wx / TILE), 0, W - 1), ty = clamp(Math.floor(wy / TILE), 0, H - 1);
  return groundKinds[ty * W + tx];
}
/* trail wear and courtyards, smoothly between tile centres (0..4, 0..1) */
function wearField(wx, wy) {
  const fx = wx / TILE - 0.5, fy = wy / TILE - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  let w = 0, c = 0;
  for (const [dx, dy, k] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
    const x = clamp(ix + dx, 0, W - 1), y = clamp(iy + dy, 0, H - 1), i = y * W + x;
    w += trailLv[i] * k; c += trailCourt[i] * k;
  }
  _wf[0] = w; _wf[1] = c;
  return _wf;
}
const _wf = [0, 0];
function paintChunk(ci, P) {
  const c = chunks[ci];
  const X0 = (ci % CHN) * CPX, Y0 = Math.floor(ci / CHN) * CPX;
  if (!c.cv) { c.cv = document.createElement('canvas'); c.cv.width = c.cv.height = CPX; }
  const g = c.cv.getContext('2d'), img = g.createImageData(CPX, CPX), d = img.data;
  const hx = (HX + 0.5) * TILE, hy = (HY + 0.5) * TILE, clearR = hearthClear() * TILE, paveR = (hearthClear() - 0.55) * TILE;
  for (let py = 0; py < CPX; py++) for (let px = 0; px < CPX; px++) {
    const X = X0 + px, Y = Y0 + py;
    const n1 = vnoise(X * 0.085, Y * 0.085), n2 = vnoise(X * 0.085 + 31, Y * 0.085 + 17);
    const wx = X + (n1 - 0.5) * 9, wy = Y + (n2 - 0.5) * 9;       // a warped place to ask "what ground is this?"
    const kind = kindAt(wx, wy), dith = bayer(X, Y), h = pxh(X, Y);
    const tex = vnoise(X * 0.05, Y * 0.05) * 0.62 + vnoise(X * 0.31, Y * 0.31) * 0.38;
    const tone = (T, bias) => T[Math.max(0, Math.min(3, Math.floor((tex + (bias || 0)) * 4 + dith - 0.62)))];
    let col, worn = 0;
    if (kind === 'w') {
      if (P.winter) {
        col = tone(P.ice, 0.1);
        if (Math.abs(vnoise(X * 0.13, Y * 0.13) - 0.5) < 0.014) col = P.crack;              // crazed ice
      } else {
        const edge = (r) => kindAt(wx + r, wy) !== 'w' || kindAt(wx - r, wy) !== 'w' || kindAt(wx, wy + r) !== 'w' || kindAt(wx, wy - r) !== 'w';
        if (edge(2)) col = h < 0.55 ? P.foam : P.shallow[3];
        else if (edge(6)) col = tone(P.shallow);
        else col = tone(P.deep);
        if (pxh(X >> 2, Y) < 0.018 && !edge(4)) col = mixRgb(col, P.foam, 0.45);               // a glint on the swell
      }
    } else {
      if (kind === 'f') { col = tone(P.f); if (h < 0.06) col = P.litter; }
      else if (kind === 's') { col = tone(P.s); if (h < 0.035) col = P.pebble; else if (pxh(X, Y - 1) < 0.035) col = P.pebbleD; }
      else if (kind === 'r') {
        col = tone(P.r);
        if (Math.abs(vnoise(X * 0.2, Y * 0.2) - 0.5) < 0.02) col = P.crackR;
        else if (h < 0.06) col = P.moss;
      } else {
        col = tone(P.g);
        if (h < 0.034) col = P.blade;                                 // a blade of grass catching light,
        else if (pxh(X, Y - 1) < 0.034) col = P.bladeD;              // and its shadow on the turf below
        else if (P.spring && h > 0.9984) col = P.flowers[Math.floor(pxh(Y, X) * 4)];
      }
      // the village's feet, worn into the ground
      const [w, court] = wearField(wx, wy);
      const e = w + (dith - 0.5) * 0.7;
      const dh = Math.hypot(X - hx, Y - hy) + (n1 - 0.5) * 10;
      if (dh < paveR) {                                              // flagstones round the fire, laid by many hands
        const row = Math.floor(Y / 5), off = (row % 2) * 3;
        if (Y % 5 === 0 || (X + off) % 6 === 0) col = P.mortar;
        else col = P.flag[Math.max(0, Math.min(3, Math.floor(pxh(Math.floor((X + off) / 6), row) * 3 + tex * 0.9 + dith * 0.4)))];
        worn = 3;
      } else if (dh < clearR || court > 0.5 + (dith - 0.5) * 0.5 || e >= 2.6) {
        col = tone(P.packed); worn = 3;
        if (h < 0.006) col = P.grit; else if (pxh(X, Y - 1) < 0.006) col = P.gritD;          // a rare stone in the packed earth
      } else if (e >= 1.55) { col = tone(P.earth); worn = 2; }
      else if (e >= 0.65) { col = tone(P.tramp); worn = 1; }
    }
    // snow settles in drifts; on the trodden ways it turns to slush; the fire's warmth keeps its ring bare
    const melt = Math.hypot(X - hx, Y - hy) + (n2 - 0.5) * 12 < clearR + 6;
    if (P.snow > 0 && !melt && (kind !== 'w' || P.winter)) {
      const s = vnoise(X * 0.03 + 90, Y * 0.03) * 0.7 + vnoise(X * 0.21, Y * 0.21) * 0.3;
      if (s < P.snow * 1.08 + (dith - 0.5) * 0.14) col = worn >= 2 ? tone(P.slush) : P.snowT[Math.max(0, Math.min(3, Math.floor(tex * 4 + dith - 0.5)))];
    }
    const i = (py * CPX + px) * 4;
    d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  c.dirty = false;
}
function isCourt(x, y) {
  if (Math.hypot(x - HX, y - HY) <= hearthClear()) return true;
  if (trailLv[idx(x, y)] < 3) return false;
  let n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const nx = x + dx, ny = y + dy;
    if ((dx || dy) && nx >= 0 && ny >= 0 && nx < W && ny < H && trailLv[idx(nx, ny)] >= 2) n++;
  }
  return n >= 5;
}
/* keep the bookkeeping current, and mark what needs repainting */
function ensureGround() {
  const P = groundColours();
  const n = W * H;
  if (!groundKinds || P.key !== groundKey) {
    const fresh = !groundKinds || !groundKey.startsWith(G.seedStr + '|');
    groundKey = P.key; groundPal = P;
    groundKinds = G.tiles.map(groundKind);
    trailLv = new Uint8Array(n); trailCourt = new Uint8Array(n);
    for (let i = 0; i < n; i++) trailLv[i] = wearLevel(G.wear[i]);
    for (let i = 0; i < n; i++) trailCourt[i] = isCourt(i % W, (i / W) | 0) ? 1 : 0;
    for (const c of chunks) { c.dirty = true; if (fresh) c.cv = null; }   // a new world: never show the old one's ground
    rebuildCourtyardProps();
    return;
  }
  let changedTrails = false, budget = 120;
  for (let i = 0; i < n && budget > 0; i++) {
    const k = groundKind(G.tiles[i]), lv = wearLevel(G.wear[i]);
    if (k === groundKinds[i] && lv === trailLv[i]) continue;
    budget--;
    const x = i % W, y = (i / W) | 0;
    if (k !== groundKinds[i]) groundKinds[i] = k;
    if (lv !== trailLv[i]) {
      trailLv[i] = lv; changedTrails = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H) trailCourt[idx(nx, ny)] = isCourt(nx, ny) ? 1 : 0;
      }
    }
    markAround(x, y);
  }
  if (changedTrails) rebuildCourtyardProps();
}
function drawGround(x0, y0, x1, y1) {
  const P = groundPal;
  const c0 = Math.floor(x0 / CHUNK), c1 = Math.floor(Math.max(x0, x1 - 1) / CHUNK), r0 = Math.floor(y0 / CHUNK), r1 = Math.floor(Math.max(y0, y1 - 1) / CHUNK);
  let budget = 2;
  const vis = [];
  for (let cy = r0; cy <= r1; cy++) for (let cx = c0; cx <= c1; cx++) vis.push(cy * CHN + cx);
  // repaint the nearest stale chunks first; an unpainted one is always painted at once
  const mid = [(x0 + x1) / 2 / CHUNK, (y0 + y1) / 2 / CHUNK];
  vis.sort((a, b) => Math.hypot(a % CHN - mid[0], Math.floor(a / CHN) - mid[1]) - Math.hypot(b % CHN - mid[0], Math.floor(b / CHN) - mid[1]));
  for (const ci of vis) {
    const c = chunks[ci];
    if (!c.cv || (c.dirty && budget-- > 0)) paintChunk(ci, P);
    ctx.drawImage(c.cv, (ci % CHN) * CPX, Math.floor(ci / CHN) * CPX);
  }
}
/* the furniture of a lived-in place, chosen by what stands nearest each courtyard */
const PROP_BY_NEIGHBOUR = {
  storehouse: ['crates', 'barrels'], woodcutter: ['woodpile', 'block'], farm: ['hay', 'cart'], fisher: ['rack', 'barrels'],
  cabin: ['laundry', 'flowers', 'bench'], hunter: ['hide', 'woodpile'], quarry: ['stones'], kiln: ['stones', 'woodpile'],
  delver: ['crates', 'lantern'], forager: ['baskets', 'flowers'], muster: ['rack', 'block'], watch: ['lantern', 'barrels'],
};
function rebuildCourtyardProps() {
  courtyardProps = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = idx(x, y);
    if (!trailCourt[i] || OCC[i] || G.tiles[i].t !== 'grass') continue;
    if (Math.hypot(x - HX, y - HY) <= hearthClear() + 0.6) continue;   // the fire circle keeps its own furniture
    const h = tHash(x * 7 + 3, y * 5 + 1);
    if (h % 4 !== 0) continue;
    let near = null, nd = 2.6;
    for (const b of G.builds) {
      if (!b.built || b.ruined) continue;
      const d = Math.hypot(b.x - x, b.y - y);
      if (d < nd && PROP_BY_NEIGHBOUR[b.type]) { nd = d; near = b.type; }
    }
    const pool = near ? PROP_BY_NEIGHBOUR[near] : ['bench', 'lantern', 'flowers', 'cart', 'lantern'];
    courtyardProps.push({ x, y, kind: pool[(h >>> 3) % pool.length], h, ox: ((h >>> 6) % 7) - 3, oy: ((h >>> 9) % 5) - 2 });   // >>> : the hash is unsigned
  }
}

/* ---------- putting sprites in the world ---------- */
const PINE_SHARE = { alpine: 0.8, heartwood: 0.35, coast: 0.45, lakeland: 0.3, riverlands: 0.25, meadow: 0.15 };
const mix32 = h => { let m = Math.imul(h ^ (h >>> 16), 0x45d9f3b); m = Math.imul(m ^ (m >>> 16), 0x45d9f3b); return (m ^ (m >>> 16)) >>> 0; };
/* which tree stands on a tile, this season, this moment in the wind */
const TREE_MEMO = new Map();
let treeSeason = null;                              // this frame's season facts, worked out once
function treeSeasonNow() {
  const s = season(), b = seasonBlend();
  return { s, snow: snowAmount() > 0.25, leaf: s === 3 ? null : (b.t > 0.5 && b.next !== 3 ? b.next : s), turning: s === 2 && b.t > 0.5 };
}
function treeFor(t, h, now, still) {
  const m = mix32(h), size = t.amt < 4 ? 0 : t.amt < 8 ? 1 : 2, shape = m % 3;
  const frame = still ? 0 : Math.floor(now / 560 + (m % 97) / 11) % 8;
  const S = treeSeason, pine = (m % 1000) / 1000 < (PINE_SHARE[G.biome] || 0.3);
  const bare = !pine && (S.leaf == null || (S.turning && (m % 3)));
  const key = ((((pine ? 1 : bare ? 2 : 3 + S.leaf) * 3 + size) * 3 + shape) * 2 + (S.snow ? 1 : 0)) * 8 + frame;
  let sp = TREE_MEMO.get(key);
  if (!sp) {
    sp = pine ? pineSprite(size, shape, S.snow, frame) : bare ? bareSprite(size, shape, S.snow) : treeSprite(S.leaf, size, shape, frame);
    TREE_MEMO.set(key, sp);
  }
  return sp;
}
const HAIRS = ['#4a3520', '#6b4a26', '#2e2418', '#8a6a3a', '#a85a2a'];
const JOB_TUNIC = {
  woodcutter: '#a8783e', forager: '#6e8e44', fisher: '#4e7ea0', hunter: '#7e6e44', farm: '#c0a040', quarry: '#808890',
  delver: '#7e5e9e', kiln: '#b0683e', lookout: '#706850', lamplighter: '#c09038', muster: '#8a5a48',
};
const ROLE_TUNIC = { soldier: '#a84848', militia: '#8a5a48', archer: '#7a4a4a', scout: '#5a6a4a' };
/* a villager's look, pose and tool, from what they are doing right now */
function villagerSpriteFor(v, now) {
  const role = roleOf(v), b = v.job != null ? byId(v.job) : null, jobT = b ? b.type : null;
  const child = v.age < ADULT_AGE, kind = child ? 'child' : v.age >= ELDER_AGE ? 'elder' : 'adult';
  const tunic = v.injured > G.day ? '#8a8078' : role ? ROLE_TUNIC[role] : jobT && JOB_TUNIC[jobT] ? JOB_TUNIC[jobT] : child ? '#c8b888' : '#8a8274';
  const pal = { tunic, hair: kind === 'elder' ? '#cfcabd' : HAIRS[v.id % HAIRS.length] };
  const female = (v.sex || (v.id % 2 ? 'm' : 'f')) === 'f';
  const st = v.state, ph = v.id * 0.37;
  const walkF = Math.floor(now / 115 + ph) % 4, workF = Math.floor(now / 165 + ph) % 3, holdF = Math.floor(now / 520 + ph) % 2;
  let pose = 'stand', frame = Math.floor(now / 900 + ph) % 2, tool = null;
  const moving = st === 'walk' || st === 'flee' || st === 'patrol' || st === 'scouting';
  const roleTool = { soldier: 'spear', militia: 'club', archer: 'bow', scout: 'torch' }[role];
  if (st === 'sleep' && v.home == null) pose = 'lie';
  else if (moving) { pose = v.carry && v.carry.got ? 'carry' : 'walk'; frame = walkF; tool = roleTool || (jobT === 'lamplighter' && v.lampFor != null ? 'lantern' : null); }
  else if (st === 'gather') pose = 'sit';
  else if (st === 'resting' || st === 'idle' || st === 'play') pose = ['sit', 'stand', 'stand'][(v.id + Math.floor(G.day * 2)) % 3];
  else if (st === 'fight') { pose = role === 'archer' ? 'hold' : 'work'; tool = roleTool || 'club'; frame = role === 'archer' ? holdF : workF; }
  else if (role) { pose = 'hold'; tool = roleTool; frame = holdF; }
  else if (st === 'work' || st === 'lamps') {
    if (b && !b.built) { pose = 'work'; tool = 'hammer'; frame = workF; }
    else {
      const T = { woodcutter: ['work', 'axe'], quarry: ['work', 'pick'], delver: ['work', 'pick'], farm: ['work', 'hoe'], kiln: ['work', 'hammer'],
        fisher: ['hold', 'rod'], hunter: ['hold', 'bow'], forager: ['gather', null], lamplighter: ['hold', 'lantern'] }[jobT];
      if (T) { pose = T[0]; tool = T[1]; frame = pose === 'work' ? workF : holdF; }
    }
  } else if (st === 'helping') { pose = 'gather'; frame = holdF; }
  else if (st === 'tending') pose = 'stand';
  return personSprite(pal, kind, female, pose, frame, tool);
}
/* every sprite faces the way it last moved */
function facing(o, x, keyX) {
  const k = keyX || '_lx';
  if (o[k] != null && Math.abs(x - o[k]) > 0.0008) o._face = x < o[k] ? -1 : 1;
  o[k] = x;
  return o._face || 1;
}

/* ---------- atmosphere: mist at the rim, eyes beyond it, the grain of an old print ---------- */
const mistSprite = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(170,180,195,1)'); gr.addColorStop(1, 'rgba(170,180,195,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return c;
})();
const MIST = Array.from({ length: 22 }, (_, i) => ({ a: i / 22 * Math.PI * 2 + Math.random() * 0.2, d: 0.2 + Math.random() * 2.4, s: 2.2 + Math.random() * 2.6, v: (Math.random() - 0.5) * 0.02, p: Math.random() * 6 }));

/* Crisp pixels: the camera rests on the device-pixel grid while the scene is painted, and the
   zoom (see zoomStops) only ever settles where one art pixel covers a whole number of device
   pixels — so every sprite pixel on screen is the same size, and sharp. */
function draw() {
  const camX = cam.x, camY = cam.y;
  cam.x = Math.round(cam.x * dpr) / dpr; cam.y = Math.round(cam.y * dpr) / dpr;
  try { drawScene(); } finally { cam.x = camX; cam.y = camY; }
}
function drawScene() {
  const cw = canvas.width / dpr, ch = canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#07090d';
  ctx.fillRect(0, 0, cw, ch);
  if (!G) return;

  const R = lightAnim;
  const sB = seasonBlend();
  const now = animClock;
  const snowA = snowAmount();
  const winter = season() === 3;
  const grassC = grassNow();

  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.z, cam.z);

  const x0 = clamp(Math.floor(-cam.x / cam.z / TILE), 0, W - 1);
  const y0 = clamp(Math.floor(-cam.y / cam.z / TILE), 0, H - 1);
  const x1 = clamp(Math.ceil((cw - cam.x) / cam.z / TILE), 0, W);
  const y1 = clamp(Math.ceil((ch - cam.y) / cam.z / TILE), 0, H);

  prepArtLights(R);
  ensureGround();
  // pixel art stays crisp at every honest zoom; only the far map view is smoothed
  ctx.imageSmoothingEnabled = cam.z * dpr < 1;
  drawGround(x0, y0, x1, y1);

  // things are drawn a little past the light's edge, so the dark can swallow them gently
  const litDraw = (x, y) => {
    const dx = x - HX, dy = y - HY, rm = R + 1.6;
    if (dx * dx + dy * dy <= rm * rm) return true;
    for (const t of TORCHES) {
      const tr = torchAnim.get(t.id) || 0;
      if (tr <= 0.05) continue;
      const a = x - t.x, b = y - t.y;
      if (a * a + b * b <= (tr + 1.2) * (tr + 1.2)) return true;
    }
    for (const t of TORCHES) if (t.x === x && t.y === y) return true;   // a brazier still standing is always seen
    return false;
  };
  // who is touching what right now — the world reacts to hands on it
  const activeTiles = new Set(), busyCrews = new Set();
  for (const v of G.villagers) {
    if (v.state !== 'work' || v.job == null) continue;
    const b = byId(v.job);
    if (!b) continue;
    busyCrews.add(b.id);
    if (b.tx != null && GATHER_KINDS[b.type]) activeTiles.add(b.tx);
  }
  // lookouts and scouts grant grey, lightless sight: things seen that way are only ink
  const visSrcs = visionSources();
  const levelAt = (x, y, seenOnly) => seenOnly ? 0 : lightLevel(lightAt(x, y).det);
  const far = cam.z < 1.25;                         // the map view: no sway, no shadows too small to see
  const shadowOf = (wx, wy, w, x, y, L) => {
    if (far) return;
    L = L || lightAt(x, y);
    blit(ctx, shadowSprite(w), 3, wx + Math.round(L.sx * 2), wy + Math.round(L.sy * 1.2));
  };
  treeSeason = treeSeasonNow();
  const night = artNight > 0.45;

  // everything that stands up goes in one list and is drawn from the back row forward,
  // so a villager can walk behind a tree and a tree can hide a corner of a roof
  const list = [];
  const put = (y, fn) => list.push([y, fn]);
  const siteAt = new Map((G.sites || []).filter(st => st.k !== 'iron').map(st => [idx(st.x, st.y), st]));

  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const tileLit = litDraw(x, y);
    const seenOnly = !tileLit && visSrcs.length && isScouted(x + 0.5, y + 0.5, visSrcs);
    if (!tileLit && !seenOnly) continue;
    const t = tile(x, y), h = tHash(x, y), px = x * TILE, py = y * TILE;
    const L = lightAt(x + 0.5, y + 0.5), lvl = seenOnly ? 0 : lightLevel(L.det);
    const bx = px + 8 + ((mix32(h) >>> 4) % 3) - 1, by = py + 13 + ((mix32(h) >>> 7) % 3);
    const shake = activeTiles.has(idx(x, y)) ? Math.round(Math.sin(now / 55 + x * 3)) : 0;
    let s = null;
    if (t.t === 'tree' && t.amt > 0) { s = treeFor(t, h, now, far); shadowOf(bx, by, t.amt < 4 ? 7 : t.amt < 8 ? 10 : 13, 0, 0, L); }
    else if (t.t === 'ancient') { s = ancientSprite(Math.floor(now / 420 + x) % 3); shadowOf(bx, by, 16, x + 0.5, y + 0.5); }
    else if (t.t === 'berry') { s = bushSprite(h % 3, winter ? 0 : Math.min(6, Math.round(t.amt / 2)), winter); shadowOf(bx, by, 10, x + 0.5, y + 0.5); }
    else if (t.t === 'stone') { s = rockSprite(h % 3); shadowOf(bx, by, 13, x + 0.5, y + 0.5); }
    else if (t.t === 'ironseam') { s = ironSprite(h % 2, Math.floor(now / 1100 + x) % 2); shadowOf(bx, by, 13, x + 0.5, y + 0.5); }
    else if (t.t === 'ruin') { s = ruinSprite(Math.floor(now / 700 + x) % 2); shadowOf(bx, by, 13, x + 0.5, y + 0.5); }
    else if (LANDMARK_TILES.has(t.t)) {
      const awake = t.t === 'mast' ? G.flags.mastAwake : t.t === 'statue' ? G.flags.statueAwake : false;
      s = landmarkSprite(t.t, Math.floor(now / 900 + x) % 2, awake, t.amt);
      shadowOf(px + 8, py + 14, 14, x + 0.5, y + 0.5);
    } else if (t.t === 'water' && !winter && tileLit) {
      // the surface lives: a slow glint, a fish ring now and then, the fire laid across it at night
      const L = lightAt(x + 0.5, y + 0.5);
      if ((Math.floor(now / 700) + h) % 9 === 0) { ctx.fillStyle = 'rgba(210,235,245,0.55)'; ctx.fillRect(px + (h % 11), py + ((h >>> 3) % 12), 2, 1); }
      if (t.fish && t.amt > 3) {
        const ph2 = ((now / 2800) + (h % 9) / 9) % 1;
        if (ph2 < 0.3) {
          const r = 1 + Math.floor(ph2 * 18);
          ctx.fillStyle = `rgba(220,240,255,${0.4 * (1 - ph2 / 0.3)})`;
          ctx.fillRect(px + 8 - r, py + 8, 1, 1); ctx.fillRect(px + 8 + r, py + 8, 1, 1); ctx.fillRect(px + 8, py + 8 - Math.ceil(r / 2), 1, 1); ctx.fillRect(px + 8, py + 8 + Math.ceil(r / 2), 1, 1);
        }
      }
      if (activeTiles.has(idx(x, y))) { const r = 1 + Math.floor((now / 160) % 6); ctx.fillStyle = 'rgba(220,240,255,0.45)'; ctx.fillRect(px + 8 - r, py + 8, 1, 1); ctx.fillRect(px + 8 + r, py + 8, 1, 1); }
      if (L.k > 0.08 && artNight > 0.25) {
        ctx.fillStyle = `rgba(255,170,80,${0.4 * L.k * artNight})`;
        const wv = Math.round(Math.sin(now / 420 + x * 1.3 + y) * 1.5);
        ctx.fillRect(px + 4 + wv, py + 5, 5, 1); ctx.fillRect(px + 7 - wv, py + 10, 3, 1);
      }
    }
    if (s) { const sp = s, l = lvl; put(by, () => blit(ctx, sp, l, bx + shake, by)); }
    const site = siteAt.get(idx(x, y));
    if (site) { const sp = siteSprite(site.k, Math.floor(now / 600 + x) % 2, site.done), l = lvl; shadowOf(px + 8, py + 14, 16, x + 0.5, y + 0.5); put(py + 14, () => blit(ctx, sp, l, px + 8, py + 14)); }
  }

  // the light edge rings — a quiet line where the light stops
  ctx.strokeStyle = 'rgba(240,170,80,0.12)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc((HX + 0.5) * TILE, (HY + 0.5) * TILE, (R + 0.45) * TILE, 0, 7); ctx.stroke();
  for (const t of TORCHES) {
    const tr = torchAnim.get(t.id) || 0;
    if (tr <= 0.05) continue;
    ctx.beginPath(); ctx.arc((t.x + 0.5) * TILE, (t.y + 0.5) * TILE, (tr + 0.45) * TILE, 0, 7); ctx.stroke();
  }
  // the chain of light: shown while placing a brazier or looking at one (or at the post)
  const net = TORCHES.length ? brazierNetwork() : null;
  const selB = selected && selected.kind === 'build' ? byId(selected.id) : null;
  if (net && (buildMode === 'torch' || buildMode === 'lamplighter' || (selB && (selB.type === 'torch' || selB.type === 'lamplighter')))) {
    ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]);
    for (const t of TORCHES) {
      if (t.ruined) continue;
      const p = net.parent.get(t.id);
      if (!p) continue;
      ctx.strokeStyle = net.linked.has(t.id) ? 'rgba(255,200,110,0.55)' : 'rgba(160,150,140,0.45)';
      ctx.beginPath(); ctx.moveTo((p[0] + 0.5) * TILE, (p[1] + 0.5) * TILE); ctx.lineTo((t.x + 0.5) * TILE, (t.y + 0.5) * TILE); ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // the courtyards' furniture, and the logs round the fire
  for (const p of courtyardProps) {
    if (!litDraw(p.x, p.y)) continue;
    const wx = p.x * TILE + 8 + p.ox, wy = p.y * TILE + 11 + p.oy, lvl = levelAt(p.x + 0.5, p.y + 0.5);
    const s = propSprite(p.kind, Math.floor(now / 520 + p.h % 7) % 2, night, winter);
    shadowOf(wx, wy, 10, p.x + 0.5, p.y + 0.5);
    put(wy, () => blit(ctx, s, Math.max(1, lvl), wx, wy));
  }
  {
    const n = clamp(Math.ceil(pop() / 3), 2, 8), r = (hearthClear() - 0.5) * TILE;
    for (let k = 0; k < n; k++) {
      const a = k / n * Math.PI * 2 + 0.35;
      const wx = Math.round((HX + 0.5) * TILE + Math.cos(a) * r), wy = Math.round((HY + 0.5) * TILE + Math.sin(a) * r * 0.82);
      const tang = ((a + Math.PI / 2) % Math.PI + Math.PI) % Math.PI;      // lie along the circle
      const dir = tang < 0.39 || tang > 2.75 ? 0 : tang < 1.18 ? 1 : tang < 1.96 ? 3 : 2;
      const s = benchLog(dir === 2 ? 1 : dir === 1 ? 2 : dir), lvl = Math.max(1, levelAt(wx / TILE, wy / TILE));
      put(wy, () => blit(ctx, s, lvl, wx, wy));
    }
  }

  // buildings
  for (const b of G.builds) {
    if (!litDraw(b.x, b.y)) continue;
    const px = b.x * TILE, py = b.y * TILE, wx = px + 8, wy = py + 16;
    let lvl = levelAt(b.x + 0.5, b.y + 0.5);
    let s;
    const fA = Math.floor(now / 340 + b.id) % 2;
    if (b.ruined) { s = buildingSprite('rubble', { f: Math.floor(now / 260 + b.id) % 3 }); if (!frozen && G.day - b.ruinedAt < 3 && Math.random() < 0.02) smokes.push({ x: b.x + 0.3 + Math.random() * 0.4, y: b.y + 0.4, life: 0.8 }); }
    else if (!b.built) s = buildingSprite('scaffold', { phase: Math.min(2, Math.floor((b.progress || 0) / BUILDS[b.type].work * 3)) });
    else if (b.type === 'torch') {
      const tf = b.fuel || 0, power = tf <= 0 ? -1 : tf > 20 ? 2 : tf > 8 ? 1 : 0;
      s = brazierSprite(power, Math.floor(now / 90 + b.id) % 8, !!b.eternal);
      lvl = Math.max(lvl, power >= 0 ? 3 : 1);                          // a lit brazier is its own light
    } else if (b.type === 'farm') {
      const ph = b.phase || 'fallow';
      const phase = ph === 'grow' ? 'grow' + ((b.growth || 0) < 0.34 ? 0 : (b.growth || 0) < 0.67 ? 1 : 2) : ph === 'fallow' && winter ? 'frozen' : ph;
      s = buildingSprite('farm', { phase, lvl: b.lvl, f: Math.floor(now / 760 + b.id) % 2 });
    } else s = buildingSprite(b.type, { lvl: b.lvl, lit: (b.type === 'cabin' && night) || (b.type === 'forge' && forged()), f: fA });
    if (b.halt) lvl = Math.max(0, lvl - 1);
    const shakeX = !b.built && busyCrews.has(b.id) ? (Math.floor(now / 70) % 2) : 0;
    if (b.type !== 'palisade' && b.type !== 'farm' && b.type !== 'muster') shadowOf(wx, wy - 2, b.type === 'torch' ? 9 : 16, b.x + 0.5, b.y + 0.5);
    put(wy - 0.5, () => blit(ctx, s, lvl, wx + shakeX, wy));
  }

  // the hearth: its ring of stones on the ground, its form behind it, the fire itself in the row
  {
    const hx = (HX + 0.5) * TILE, hy = (HY + 0.5) * TILE;
    blit(ctx, hearthRing(Math.min(16, 8 + G.hearth.level)), 3, hx, hy + 2);
    if (G.form) put(hy - 1, () => blit(ctx, formSprite(G.form.id, G.form.tier), Math.max(1, levelAt(HX + 0.5, HY + 0.5)), hx, hy + 6));
    const power = G.fire.fuel / FUEL_MAX < 0.34 ? 0 : G.fire.fuel / FUEL_MAX < 0.67 ? 1 : 2;
    put(hy + 2, () => blit(ctx, hearthSprite(G.won ? 2 : power, Math.floor(now / 85) % 8, G.fire.lit), 3, hx, hy + 2));
  }

  // the trader's wagon and horse
  if (G.trader.state !== 'away') {
    const T = G.trader, moving = T.state !== 'here', face = facing(T, T.x);
    const s = wagonSprite(Math.floor(now / 140) % 4, moving);
    const wx = T.x * TILE, wy = T.y * TILE + 5, lvl = Math.max(1, levelAt(T.x, T.y));
    shadowOf(wx, wy, 22, T.x, T.y);
    put(wy, () => blit(ctx, s, lvl, wx, wy, face < 0));
  }

  // people
  for (const v of G.villagers) {
    if (v.state === 'sleep' && v.home != null) continue;
    const wx = v.x * TILE, wy = v.y * TILE + 4;
    // they face where they walk — or, at work, toward what they are working
    let face = facing(v, v.x);
    if (v.state === 'work') { const b = byId(v.job); const tx = b && b.tx != null ? (b.tx % W) + 0.5 : b ? b.x + 0.5 : v.x; if (Math.abs(tx - v.x) > 0.2) face = tx < v.x ? -1 : 1; }
    const s = villagerSpriteFor(v, now), lvl = Math.max(1, levelAt(v.x, v.y));
    shadowOf(wx, wy, v.age < ADULT_AGE ? 5 : 7, v.x, v.y);
    put(wy, () => {
      blit(ctx, s, lvl, wx, wy, face < 0);
      if (v.state === 'sleep' && (now / 900 + v.id) % 3 < 1) {            // a little z, rising
        ctx.fillStyle = 'rgba(220,226,236,0.8)';
        const zx = Math.round(wx + 3), zy = Math.round(wy - 8 - (now / 300) % 4);
        ctx.fillRect(zx, zy, 3, 1); ctx.fillRect(zx + 1, zy + 1, 1, 1); ctx.fillRect(zx, zy + 2, 3, 1);
      }
      if (selected && selected.kind === 'vill' && selected.id === v.id) {
        ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.ellipse(Math.round(wx) + 0.5, Math.round(wy) + 0.5, 6, 2.5, 0, 0, 7); ctx.stroke();
      }
    });
  }

  // expeditions out in the dark: a little knot of people around one torch
  for (const e of G.expeditions || []) {
    const face = facing(e, e.x), walking = e.phase !== 'search';
    e.members.forEach((v, k) => {
      const ox = [0, -0.55, 0.5, -0.1][k], oy = [0, 0.35, 0.3, -0.4][k];
      const wx = (e.x + ox) * TILE, wy = (e.y + oy) * TILE + 4;
      const child = 'adult', tunic = v.wounds ? '#8a8078' : '#8a7a5a';
      const sp = personSprite({ tunic, hair: v.age >= ELDER_AGE ? '#cfcabd' : HAIRS[v.id % HAIRS.length] }, v.age >= ELDER_AGE ? 'elder' : child, v.sex === 'f',
        walking ? 'walk' : 'stand', walking ? Math.floor(now / 115 + v.id * 0.37) % 4 : Math.floor(now / 900 + v.id) % 2, k === 0 && e.wood > 0 ? 'torch' : null);
      put(wy, () => blit(ctx, sp, e.wood > 0 ? 3 : 1, wx, wy, face < 0));
    });
  }

  // the things in the dark — seen in the light or under a lookout's gaze, never in the blind dark
  for (const m of G.monsters) {
    if (!litDraw(Math.floor(m.x), Math.floor(m.y)) && !(visSrcs.length && isScouted(m.x, m.y, visSrcs))) continue;
    const face = facing(m, m.x);
    const s = monsterSprite(m.type, Math.floor(now / (m.type === 'hulk' ? 420 : m.type === 'breaker' ? 200 : 110) + m.x) % 2, m.hitFlash > 0);
    const wx = m.x * TILE, wy = m.y * TILE + 4, def = MONSTER_TYPES[m.type] || MONSTER_TYPES.skitter;
    put(wy, () => {
      blit(ctx, s, 3, wx, wy, face < 0);
      if (m.burning) { ctx.fillStyle = `rgba(255,220,140,${0.5 + 0.3 * Math.sin(now / 70)})`; for (let k = 0; k < 3; k++) ctx.fillRect(Math.round(wx - 4 + ((now / 60 + k * 5) % 9)), Math.round(wy - 6 - k * 2), 1, 1); }
      if (m.hp < def.hp) for (let i = 0; i < def.hp; i++) { ctx.fillStyle = i < Math.ceil(m.hp) ? '#e04040' : 'rgba(80,40,40,0.7)'; ctx.fillRect(Math.round(wx) - def.hp + i * 2, Math.round(wy) - (m.type === 'hulk' ? 30 : m.type === 'breaker' ? 18 : 12), 1, 1); }
      if (m.loot) { ctx.fillStyle = m.loot.kind === 'food' ? '#c2a85a' : '#8a6a3a'; ctx.fillRect(Math.round(wx) - 1, Math.round(wy) - 3, 3, 2); }
    });
  }

  // the village animal, and the small game round the lodges
  if (G.pet) {
    const p = G.pet, moving = p.dx != null && Math.hypot(p.dx - p.x, p.dy - p.y) > 0.25, face = facing(p, p.x);
    const s = petSprite(p.kind, p.c1, p.c2, moving ? 'run' : 'sit', Math.floor(now / (moving ? 85 : 260)) % 4);
    const wx = p.x * TILE, wy = p.y * TILE + 3;
    shadowOf(wx, wy, 7, p.x, p.y);
    put(wy, () => { blit(ctx, s, Math.max(1, levelAt(p.x, p.y)), wx, wy, face < 0); if (selected && selected.kind === 'pet') { ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1; ctx.beginPath(); ctx.ellipse(Math.round(wx) + 0.5, Math.round(wy) + 0.5, 6, 2.5, 0, 0, 7); ctx.stroke(); } });
  }
  for (const c of critters) {
    if (!litDraw(Math.floor(c.x), Math.floor(c.y))) continue;
    const wx = c.x * TILE, wy = c.y * TILE + 2, s = critterSprite(Math.sin(c.hop) > 0.3 ? 1 : 0), face = Math.cos(c.a) < 0;
    put(wy, () => blit(ctx, s, Math.max(1, levelAt(c.x, c.y)), wx, wy, face));
  }

  list.sort((a, b) => a[0] - b[0]);
  for (const [, fn] of list) fn();

  // arrows, blows, and the little lives of the air: all on the pixel grid
  for (const f of FX) {
    if (f.kind === 'arrow') {
      const t2 = Math.min(1, f.t);
      ctx.strokeStyle = `rgba(220,210,180,${1 - Math.max(0, f.t - 1) * 2.5})`; ctx.lineWidth = 1;
      const ax = lerp(f.x1, f.x2, t2) * TILE, ay = lerp(f.y1, f.y2, t2) * TILE;
      ctx.beginPath(); ctx.moveTo(ax - (f.x2 - f.x1) * 2, ay - (f.y2 - f.y1) * 2); ctx.lineTo(ax, ay); ctx.stroke();
    } else if (f.kind === 'hit') {
      ctx.fillStyle = `rgba(255,220,140,${1 - f.t / 1.4})`;
      const r = 2 + Math.floor(f.t * 4), cx = Math.round(f.x * TILE), cy = Math.round(f.y * TILE);
      for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2; ctx.fillRect(cx + Math.round(Math.cos(a) * r), cy + Math.round(Math.sin(a) * r), 1, 1); }
    }
  }
  for (const a of arrows) {
    const t = Math.min(1, a.t);
    ctx.strokeStyle = `rgba(220,210,180,${1 - Math.max(0, a.t - 1) * 3})`; ctx.lineWidth = 1;
    const ax = lerp(a.x1, a.x2, t) * TILE, ay = lerp(a.y1, a.y2, t) * TILE;
    ctx.beginPath(); ctx.moveTo(ax - (a.x2 - a.x1) * 2, ay - (a.y2 - a.y1) * 2); ctx.lineTo(ax, ay); ctx.stroke();
  }
  for (const sm of smokes) {
    const r = Math.round((1 - sm.life) * 3 + 1);
    ctx.fillStyle = `rgba(180,180,186,${sm.life * 0.3})`;
    ctx.fillRect(Math.round(sm.x * TILE) - r, Math.round(sm.y * TILE) - r + 1, r * 2, r * 2 - 1);
  }
  for (const sp of sparks) {
    ctx.fillStyle = `rgba(255,${160 + Math.floor(sp.life * 70)},60,${Math.min(1, sp.life * 1.1)})`;
    ctx.fillRect(Math.round(sp.x * TILE), Math.round(sp.y * TILE), 1, 1);
  }
  for (const c of chips) { ctx.fillStyle = `rgba(170,178,188,${Math.min(1, c.life * 1.6)})`; ctx.fillRect(Math.round(c.x * TILE), Math.round(c.y * TILE), 1, 1); }

  // the interface laid over the world: status marks, selections, work areas
  for (const b of G.builds) {
    if (!litDraw(b.x, b.y)) continue;
    const px = b.x * TILE, py = b.y * TILE;
    if (cam.z > 0.85 && !b.ruined) {
      let icon = null;
      if (!b.built) icon = '🔨';
      else if (b.halt) icon = '🚫';
      else if (b.type === 'farm' && b.phase === 'harvest') icon = '🌾';
      else if (b.type === 'torch' && net && !net.reach.has(b.id)) icon = '⛓️';
      else if (slotsOf(b) && workplaceViable(b) && !G.villagers.some(v => v.job === b.id) && (b.maxCrew == null || b.maxCrew > 0)) icon = '❗';
      else if (GATHER_KINDS[b.type] && !workplaceViable(b)) icon = '💤';
      if (icon) {
        const iy = py - (b.type === 'lookout' ? 16 : 6);
        ctx.font = '7px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(10,12,18,0.7)';
        ctx.beginPath(); ctx.arc(px + 8, iy, 4.4, 0, 7); ctx.fill();
        ctx.fillText(icon, px + 8, iy + 0.4);
      }
    }
    if (selected && selected.kind === 'build' && selected.id === b.id) {
      ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);
      if (GATHER_KINDS[b.type] || b.type === 'hunter') {
        const [fx, fy] = focusPos(b);
        ctx.strokeStyle = 'rgba(240,168,67,0.4)'; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.arc((fx + 0.5) * TILE, (fy + 0.5) * TILE, WORK_RADIUS * TILE, 0, 7); ctx.stroke();
        ctx.setLineDash([]);
      }
      if (b.type === 'torch') {
        ctx.strokeStyle = 'rgba(240,168,67,0.4)'; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.arc(px + 8, py + 8, TORCH_R * TILE, 0, 7); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  // the "show me" ring is the interface answering a click, so it keeps real time even when paused
  if (pulse && performance.now() < pulse.until) {
    const t = 1 - (pulse.until - performance.now()) / 1600;
    ctx.strokeStyle = `rgba(240,168,67,${0.8 * (1 - t)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc((pulse.x + 0.5) * TILE, (pulse.y + 0.5) * TILE, 6 + t * 18, 0, 7);
    ctx.stroke();
  }

  // build ghost with placement advice
  if ((buildMode || uiMode === 'focus') && !modalOpen) {
    const [wx, wy] = toWorld(mouse.x, mouse.y);
    const x = Math.floor(wx), y = Math.floor(wy);
    if (x >= 0 && y >= 0 && x < W && y < H) {
      if (buildMode) {
        const info = placeInfo(buildMode, x, y);
        const advice = info.ok ? ghostAdvice(buildMode, x, y) : null;
        const warn = advice && advice.startsWith('⚠');
        // the real building, faint, where it would stand
        if (info.ok) { ctx.globalAlpha = 0.55; blit(ctx, buildMode === 'torch' ? brazierSprite(1, 0, false) : buildingSprite(buildMode, { phase: buildMode === 'farm' ? 'till' : undefined }), 3, x * TILE + 8, y * TILE + 16); ctx.globalAlpha = 1; }
        ctx.fillStyle = !info.ok ? 'rgba(224,122,106,0.35)' : warn ? 'rgba(240,200,90,0.25)' : 'rgba(127,201,127,0.2)';
        ctx.fillRect(x * TILE, y * TILE, TILE, TILE);
        if (BUILDS[buildMode].slots || buildMode === 'torch') {
          ctx.strokeStyle = !info.ok ? 'rgba(224,122,106,0.4)' : warn ? 'rgba(240,200,90,0.45)' : 'rgba(240,168,67,0.3)';
          ctx.lineWidth = 1;
          const rr2 = buildMode === 'torch' ? TORCH_R : WORK_RADIUS;
          ctx.beginPath(); ctx.arc((x + 0.5) * TILE, (y + 0.5) * TILE, rr2 * TILE, 0, 7); ctx.stroke();
        }
        if (warn) {
          ctx.font = '8px serif'; ctx.textAlign = 'center';
          ctx.fillStyle = 'rgba(240,200,90,0.95)';
          ctx.fillText('⚠', x * TILE + 8, y * TILE - 5);
        }
      } else {
        ctx.strokeStyle = 'rgba(240,168,67,0.5)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.arc((x + 0.5) * TILE, (y + 0.5) * TILE, WORK_RADIUS * TILE, 0, 7); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
  ctx.imageSmoothingEnabled = true;
  ctx.restore();

  // darkness + warmth in screen space: one dark veil, and every flame — the Hearth
  // or a brazier — burns the same soft hole through it and pools the same warmth
  const na = nightAlpha();
  const toScreen = (wx, wy) => [(wx + 0.5) * TILE * cam.z + cam.x, (wy + 0.5) * TILE * cam.z + cam.y];
  const flickAt = ph => 1 + Math.sin(now / 300 + ph) * 0.008 + Math.sin(now / 97 + ph * 1.7) * 0.005;
  const sources = [];
  {
    const [sx, sy] = toScreen(HX, HY);
    sources.push({ x: sx, y: sy, r: (R + 0.5) * TILE * cam.z * flickAt(0), power: G.fire.lit ? G.fire.fuel / FUEL_MAX : 0 });
  }
  for (const t of TORCHES) {
    const tr = torchAnim.get(t.id) || 0;
    if (tr <= 0.05) continue;
    const [sx, sy] = toScreen(t.x, t.y);
    sources.push({ x: sx, y: sy, r: (tr + 0.5) * TILE * cam.z * flickAt(t.id), power: Math.min(1, (t.fuel || 0) / 24) });
  }
  // courtyard lanterns: small warm pools in the village at night (seen, not gameplay light)
  if (na > 0.35) for (const p of courtyardProps) {
    if (p.kind !== 'lantern') continue;
    const [sx, sy] = toScreen(p.x + (p.ox + 2) / TILE, p.y + (p.oy - 3) / TILE);
    sources.push({ x: sx, y: sy, r: 1.5 * TILE * cam.z, power: 0.45 * na });
  }
  // an expedition's torch: a small moving circle of light far out in the dark
  for (const e of G.expeditions || []) {
    if (e.wood <= 0) continue;
    const [sx, sy] = toScreen(e.x - 0.5, e.y - 0.5);
    sources.push({ x: sx, y: sy, r: 2.6 * TILE * cam.z * flickAt(e.id), power: 0.7 });
  }
  // what lookouts and scouts see: a grey, partial seeing — no warmth in it
  for (const [vx, vy, vr] of visSrcs) sources.push({ x: vx * TILE * cam.z + cam.x, y: vy * TILE * cam.z + cam.y, r: vr * TILE * cam.z, power: 0, vision: true });
  // placing a brazier: show the circle it will light before it is raised
  if (buildMode === 'torch' && !modalOpen) {
    const [wx, wy] = toWorld(mouse.x, mouse.y);
    const gx = Math.floor(wx), gy = Math.floor(wy);
    if (gx >= 0 && gy >= 0 && gx < W && gy < H && placeInfo('torch', gx, gy).ok) {
      const [sx, sy] = toScreen(gx, gy);
      sources.push({ x: sx, y: sy, r: (TORCH_R + 0.5) * TILE * cam.z, power: 0, ghost: true });
    }
  }
  // cull what is entirely off-screen, then let every flame clear the veil the same way
  drawLightSources(cw, ch, sources.filter(s => s.x + s.r > 0 && s.y + s.r > 0 && s.x - s.r < cw && s.y - s.r < ch), na);
  // a warned raid: red chevrons on the rim of the light, pointing in from where they will come
  if (G.raid && G.raid.warned && !G.raid.spawned) {
    const hx = (HX + 0.5) * TILE * cam.z + cam.x, hy = (HY + 0.5) * TILE * cam.z + cam.y;
    const pulseA = 0.45 + 0.4 * Math.sin(now / 260);
    const spread = G.raid.warned > 1 ? 0.35 : 0.6;               // the dog knows the side, not the spot
    const sz = 7 * clamp(cam.z, 0.8, 2);
    ctx.strokeStyle = `rgba(224,90,70,${pulseA * 0.5})`; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(hx, hy, (R + 0.6) * TILE * cam.z, G.raid.ang - spread, G.raid.ang + spread); ctx.stroke();
    ctx.fillStyle = `rgba(240,100,80,${pulseA})`;
    for (const off of [-spread * 0.6, 0, spread * 0.6]) {
      const a = G.raid.ang + off;
      for (const k of [0, 1]) {
        const d = (R + 2.2 + k * 1.3 + ((now / 900) % 1) * -0.8) * TILE * cam.z;
        const cx3 = hx + Math.cos(a) * d, cy3 = hy + Math.sin(a) * d;
        ctx.save(); ctx.translate(cx3, cy3); ctx.rotate(a + Math.PI);      // point inward
        ctx.beginPath(); ctx.moveTo(sz * 0.6, 0); ctx.lineTo(-sz * 0.4, -sz * 0.55); ctx.lineTo(-sz * 0.1, 0); ctx.lineTo(-sz * 0.4, sz * 0.55); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
    }
  }
  // mist, lit from beneath by the fire, drifting along the rim of the light
  {
    const hx = (HX + 0.5) * TILE * cam.z + cam.x, hy = (HY + 0.5) * TILE * cam.z + cam.y;
    const mistA = (0.035 + 0.055 * na) * (G.fire.lit ? 1 : 1.6);
    for (const m of MIST) {
      const a = m.a + now / 1000 * m.v;
      const d = (R + m.d) * TILE * cam.z;
      const sz = m.s * TILE * cam.z;
      const mx = hx + Math.cos(a) * d, my = hy + Math.sin(a) * d * 0.92;
      if (mx + sz < 0 || my + sz < 0 || mx - sz > cw || my - sz > ch) continue;
      ctx.globalAlpha = mistA * (0.55 + 0.45 * Math.sin(now / 3200 + m.p));
      ctx.drawImage(mistSprite, mx - sz, my - sz * 0.6, sz * 2, sz * 1.2);
    }
    ctx.globalAlpha = 1;
  }
  // eyes beyond the light: never the thing itself — only that it is looking
  for (const m of G.monsters) {
    if (isLit(Math.floor(m.x), Math.floor(m.y)) || (visSrcs.length && isScouted(m.x, m.y, visSrcs))) continue;
    const dd = Math.hypot(m.x - HX, m.y - HY);
    if (dd > R + 14) continue;
    const ph = (now / 1000 + m.x * 1.7 + m.y) % 4.2;
    if (ph < 0.12 || (ph > 2.1 && ph < 2.2)) continue;            // a blink
    const ex = m.x * TILE * cam.z + cam.x, ey = m.y * TILE * cam.z + cam.y;
    if (ex < -10 || ey < -10 || ex > cw + 10 || ey > ch + 10) continue;
    const ea = clamp(1 - (dd - R) / 14, 0.15, 1) * (m.type === 'hulk' ? 0.85 : 0.6);
    const sp = (m.type === 'hulk' ? 2.6 : 1.7) * clamp(cam.z, 0.8, 2.2);
    ctx.fillStyle = `rgba(255,70,50,${ea * 0.25})`;
    ctx.beginPath(); ctx.arc(ex - sp, ey, sp * 1.3, 0, 7); ctx.arc(ex + sp, ey, sp * 1.3, 0, 7); ctx.fill();
    ctx.fillStyle = `rgba(255,${m.type === 'hulk' ? 60 : 110},70,${ea})`;
    ctx.beginPath(); ctx.arc(ex - sp, ey, sp * 0.42, 0, 7); ctx.arc(ex + sp, ey, sp * 0.42, 0, 7); ctx.fill();
  }
  // the frame of an old print: soft corners, and a grain the eye stops noticing
  {
    const vg = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.45, cw / 2, ch / 2, Math.max(cw, ch) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.35)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, cw, ch);

  }
  if (flakes.length) {
    ctx.fillStyle = 'rgba(235,240,248,0.6)';
    for (const fl of flakes) ctx.fillRect(fl.x, fl.y, fl.s + 0.4, fl.s + 0.4);
  }
}

/* ---------- trader menu (lives in the bubble area when the wagon is here) ---------- */
function traderRows() {
  if (G.trader.state !== 'here') return '';
  let html = `<h3>🛞 The Trader</h3><div class="sdesc">Leaves in ${Math.max(1, Math.ceil(G.trader.leaves - G.day))} day(s). Prices follow his appetites.</div>`;
  for (const r of Object.keys(TRADE_GOODS)) {
    if (r !== 'food' && r !== 'wood' && !G.seen[r] && !(r === 'iron' && G.hearth.level >= 3)) continue;
    const g2 = TRADE_GOODS[r];
    html += `<div class="srow"><span>${RES_ICON[r]} ×${g2.unit}</span><span>` +
      `<button class="btn" data-trade="${r}" data-dir="sell" ${G.res[r] < g2.unit ? 'disabled' : ''}>Sell ${sellPrice(r)}🪙</button> ` +
      `<button class="btn" data-trade="${r}" data-dir="buy" ${G.res.coin < buyPrice(r) || caps()[r] - G.res[r] < g2.unit || (r === 'ember' && G.trader.emberSold) ? 'disabled' : ''}>Buy ${buyPrice(r)}🪙</button></span></div>`;
  }
  html += `<div class="srow"><span>🎁 A stranger's charm</span><button class="btn" data-trade="charm" data-dir="buy" ${G.res.coin < Math.round(40 / tradeFair()) ? 'disabled' : ''}>Buy ${Math.round(40 / tradeFair())}🪙</button></div>`;
  if (G.trader.pages) {
    const pc = Math.round(22 / tradeFair());
    html += `<div class="srow"><span>📜 A bundle of old paper</span><button class="btn" data-trade="pages" data-dir="buy" ${G.res.coin < pc ? 'disabled' : ''}>Buy ${pc}🪙</button></div>`;
  }
  if (G.trader.relic) {
    const relic = RELICS.find(r => r.id === G.trader.relic);
    html += `<div class="srow"><span>🏺 ${relic ? relic.name : 'Oilcloth relic'}</span><button class="btn" data-trade="relic" data-dir="buy" ${G.res.coin < G.trader.relicPrice ? 'disabled' : ''}>Buy ${G.trader.relicPrice}🪙</button></div>`;
    if (relic) html += `<div class="sdesc">${relic.desc}</div>`;
  }
  return html;
}

/* ---------- frame loop & boot ---------- */
let lastT = performance.now();
/* the world's animation clock (ms): it advances only while the game runs, so pausing freezes
   everything mid-motion — a step half-taken, a flame mid-flicker — and resuming carries on from there */
let animClock = 0, frozen = false;
let uiTimer = 0, saveTimer = 0;
let lastToastSeq = 0;
function pushToasts() {
  if (!G) return;
  if (lastToastSeq === 0) { lastToastSeq = G.logSeq || 0; return; }   // don't replay history on load
  if ((G.logSeq || 0) <= lastToastSeq) return;
  const fresh = Math.min(2, (G.logSeq || 0) - lastToastSeq);
  lastToastSeq = G.logSeq || 0;
  if (!$('chronpanel').classList.contains('hidden')) return;          // the open book shows them itself
  const wrap = $('toasts');
  for (let i = fresh - 1; i >= 0; i--) {
    const e = G.log[i];
    if (!e) continue;
    const el = document.createElement('div');
    el.className = 'toast ' + (['death', 'ember', 'frag', 'omen'].includes(e.cls) ? e.cls : '');
    // a found page gets more room on the toast — it is the point
    const lim = e.cls === 'frag' ? 220 : 110;
    el.innerHTML = `<span class="tdate">${vagueDate(e.d)}</span><br>${e.msg.length > lim ? e.msg.slice(0, lim - 2) + '…' : e.msg}`;
    wrap.appendChild(el);
    while (wrap.children.length > 3) wrap.firstChild.remove();
    setTimeout(() => { el.classList.add('gone'); setTimeout(() => el.remove(), 650); }, 3600);
  }
}
function frame(t) {
  try {
    const dt = Math.min(0.1, (t - lastT) / 1000);
    lastT = t;
    frozen = !!G && (modalOpen || G.speed === 0 || !!G.lost);
    document.body.classList.toggle('frozen', frozen);
    if (G && !frozen) { tick(dt / SEC_PER_DAY * G.speed); animClock += dt * 1000; }
    if (G) {
      if (!frozen) {
        lightAnim = lerp(lightAnim, effLight(), Math.min(1, dt * 1.6));
        updateTorchAnim(dt);
      }
      zoomTarget = clamp(zoomTarget, minZoom(), 4);
      if (!touches.size) zoomTarget = snapZoom(zoomTarget);    // a pinch zooms freely; at rest, the zoom settles crisp
      if (Math.abs(cam.z - zoomTarget) > 0.0005) {
        const nz = lerp(cam.z, zoomTarget, Math.min(1, dt * 9));
        const ax = zoomAnchor ? zoomAnchor[0] : window.innerWidth / 2;
        const ay = zoomAnchor ? zoomAnchor[1] : window.innerHeight / 2;
        const real = nz / cam.z;
        cam.x = ax - (ax - cam.x) * real;
        cam.y = ay - (ay - cam.y) * real;
        cam.z = nz;
      }
      if (!frozen) updateParticles(dt);
      journalTick(dt);
      ambientUpdate(dt, t);
      pushToasts();
      if (statusTimer > 0) { statusTimer -= dt; if (statusTimer <= 0) $('statusbar').textContent = ''; }
    }
    draw();
    uiTimer += dt; saveTimer += dt;
    if (uiDirty || uiTimer > 0.25) { refreshUI(); uiDirty = false; uiTimer = 0; }
    else if (selected) refreshBubble();
    if (saveTimer > 15) { saveTo('auto'); saveTimer = 0; }
  } catch (err) {
    // one bad frame must never freeze the world
    console.error('frame error:', err);
    journalTrack('error', { msg: String(err && err.message) });
  }
  requestAnimationFrame(frame);
}
function randomSeed() {
  const a = ['ash', 'elm', 'fen', 'mist', 'oak', 'thorn', 'wolf', 'ember', 'frost', 'moss'];
  return choice(a) + '-' + choice(a) + '-' + Math.floor(Math.random() * 999);
}

/* wiring */
for (const [id, val] of Object.entries(SPEEDS))
  $(id).onclick = () => { if (G) { G.speed = val; uiDirty = true; } };
$('stokebtn').onclick = stoke;
$('feedbtn').onclick = feedHearth;
$('settingsbtn').onclick = () => { refreshSlots(); showModal('settingsmodal'); };
$('closesettingsbtn').onclick = () => hideModal('settingsmodal');
$('chartbtn').onclick = openChart;
$('closechartbtn').onclick = () => { if (chartPicking) startExpeditionPick(); hideModal('chartmodal'); };
$('chartcanvas').addEventListener('click', e => {
  const r = e.currentTarget.getBoundingClientRect(), k = r.width / CHART_N;
  const tx = Math.floor(((e.clientX - r.left) / k - CHART_M) / CHART_S), ty = Math.floor(((e.clientY - r.top) / k - CHART_M) / CHART_S);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return;
  if (chartPicking) {
    if (Math.hypot(tx - HX, ty - HY) < 8) { $('chartnote').textContent = 'That is barely past the woodpile. Somewhere further.'; return; }
    const near = (G.sites || []).filter(siteKnown).sort((a, b) => Math.hypot(a.x - tx, a.y - ty) - Math.hypot(b.x - tx, b.y - ty))[0];
    if (near && Math.hypot(near.x - tx, near.y - ty) <= 3) openExpeditionPlan(near.x, near.y);
    else openExpeditionPlan(tx, ty);
    return;
  }
  if (!CHART[ty * W + tx]) { $('chartnote').textContent = 'Unknown ground. No one has been there yet.'; return; }
  hideModal('chartmodal');
  focusCam(tx, ty);
});
/* ---------- planning an expedition: where, who, and what to carry ---------- */
let chartPicking = false;
const exPlan = { tx: 0, ty: 0, ids: [], prov: 'provisioned' };
function startExpeditionPick() {
  const able = G.villagers.filter(canSend).length;
  if (able < 2) { $('chartnote').textContent = 'There are not two people fit to send. The dark will have to wait.'; return; }
  chartPicking = !chartPicking;
  $('chartcanvas').classList.toggle('picking', chartPicking);
  $('sendexbtn').textContent = chartPicking ? 'Cancel' : '🧭 Send an expedition';
  $('chartnote').textContent = chartPicking ? 'Where should they go? Click anywhere — the charted ground, or the blank.' : '';
  if (!chartPicking) drawChart();
}
function openExpeditionPlan(tx, ty) {
  chartPicking = false;
  $('chartcanvas').classList.remove('picking');
  $('sendexbtn').textContent = '🧭 Send an expedition';
  hideModal('chartmodal');
  exPlan.tx = tx; exPlan.ty = ty; exPlan.ids = suggestParty(); exPlan.prov = 'provisioned';
  showModal('expedmodal');
  renderExpeditionPlan();
}
function renderExpeditionPlan() {
  const party = G.villagers.filter(v => exPlan.ids.includes(v.id));
  const plan = expeditionPlan(exPlan.tx, exPlan.ty, Math.max(2, party.length));
  const dir = dirName(exPlan.tx - HX, exPlan.ty - HY);
  const known = CHART[idx(exPlan.tx, exPlan.ty)];
  $('extitle').textContent = `An Expedition to the ${dir[0].toUpperCase() + dir.slice(1)}`;
  const sites = (G.sites || []).filter(st => siteKnown(st) && Math.hypot(st.x - exPlan.tx, st.y - exPlan.ty) <= SITE_REACH);
  const siteTxt = sites.map(st => st.done
    ? (SITES[st.k].again ? ` <b>${SITES[st.k].name}</b> is there — worth going back to.` : ` <b>${SITES[st.k].name}</b> is there, already searched.`)
    : ` Marked on the chart there: <i>${SITES[st.k].hint}</i>. What is it?`).join('');
  $('exsum').innerHTML = `${Math.round(plan.d)} paces of ${known ? 'charted ground' : '<b>unknown dark</b>'} — about <b>${plan.days.toFixed(1)} days</b> there, a look round, and back.${siteTxt} ` +
    `Choose two to four to go. They leave their work, and the village, until they return.`;
  $('exlist').innerHTML = G.villagers.filter(canSend).map(v => {
    const on = exPlan.ids.includes(v.id), f = fighting(v);
    return `<label class="exwho${on ? ' on' : ''}" data-id="${v.id}"><input type="checkbox" ${on ? 'checked' : ''}>` +
      `<span><b>${v.name} ${v.family}</b>${renownTitle(v) ? ` <span class="fame">★ ${renownTitle(v)}</span>` : ''}${f > 0.12 ? ' <span class="exf">— can fight</span>' : ''}${v.trait === 'keen' ? ' <span class="exf">— keen-eyed</span>' : ''}${G.leader && G.leader.id === v.id ? ' <span class="exf">— the leader</span>' : ''}` +
      `${v.expeditions ? ` <span class="exd">(${v.expeditions} expedition${v.expeditions > 1 ? 's' : ''})</span>` : ''}<br><span class="exd">${v.past || ''}</span></span></label>`;
  }).join('');
  $('exprov').innerHTML = PROVISION.map(p => {
    const food = Math.ceil(plan.food * p.k), wood = Math.ceil(plan.wood * p.k), afford = G.res.food >= food && G.res.wood >= wood;
    return `<button class="btn${exPlan.prov === p.id ? ' on' : ''}" data-prov="${p.id}" ${afford ? '' : 'disabled'}>${p.name} · 🌾${food} 🪵${wood}<small>${p.d}</small></button>`;
  }).join('');
  const p = PROVISION.find(x => x.id === exPlan.prov);
  const food = Math.ceil(plan.food * p.k), wood = Math.ceil(plan.wood * p.k);
  const ok = party.length >= 2 && party.length <= 4 && G.res.food >= food && G.res.wood >= wood;
  $('exrisk').textContent = party.length >= 2 ? expeditionRisk(plan, party) : 'Two at least. No one walks into the dark alone.';
  $('exgo').disabled = !ok;
  $('exgo').textContent = party.length > 4 ? 'Four at most' : G.res.food < food || G.res.wood < wood ? 'Not enough in the stores' : 'Send them';
}
$('exlist').addEventListener('click', e => {
  const row = e.target.closest('.exwho');
  if (!row) return;
  e.preventDefault();
  const id = +row.dataset.id;
  exPlan.ids = exPlan.ids.includes(id) ? exPlan.ids.filter(x => x !== id) : [...exPlan.ids, id];
  renderExpeditionPlan();
});
$('exprov').addEventListener('click', e => { const b = e.target.closest('button[data-prov]'); if (b && !b.disabled) { exPlan.prov = b.dataset.prov; renderExpeditionPlan(); } });
$('excancel').onclick = () => hideModal('expedmodal');
$('exgo').onclick = () => {
  const ex = launchExpedition(exPlan.ids, exPlan.tx, exPlan.ty, exPlan.prov);
  if (!ex) return;
  hideModal('expedmodal');
  sfx('whoosh');
};
$('sendexbtn').onclick = startExpeditionPick;

$('soundtoggle').onclick = () => { settings.sound = !settings.sound; saveSettings(); refreshSlots(); };
$('jtoggle').onclick = () => {
  settings.reports = settings.reports === false;          // off → on, on → off
  if (settings.reports === false) { try { localStorage.removeItem(JOURNAL_KEY); } catch (e) {} journalLoad(); }
  saveSettings(); refreshSlots();
};
$('jsend').onclick = sendFieldReport;
$('jview').onclick = () => { hideModal('settingsmodal'); showJournal(); };
$('buildbtn').onclick = () => { $('buildpop').classList.toggle('hidden'); sfx('click'); };
$('chronbtn').onclick = () => {
  const p = $('chronpanel');
  p.classList.toggle('hidden');
  if (!p.classList.contains('hidden') && G) {
    G.logRead = G.logSeq || 0;
    $('chronbtn').classList.remove('unread');
    refreshChron(); uiDirty = true;
  }
};
for (const t of document.querySelectorAll('#chrontabs .tab'))
  t.onclick = () => { chronTab = t.dataset.tab; refreshChron(); };
$('chronbody').addEventListener('click', e => {
  const el = e.target.closest('.entry.loc');
  if (el && G) { focusCam(+el.dataset.x, +el.dataset.y); if (window.innerWidth < 700) $('chronpanel').classList.add('hidden'); }
});
$('villagehud').addEventListener('click', e => {
  if (G && e.target.closest('.exrow')) { openChart(); return; }
  if (G && G.raid && e.target.closest('.raidrow')) { const [x, y] = raidEdge(); focusCam(x, y); }
});
$('bubble').addEventListener('click', e => {
  const tr = e.target.dataset && e.target.dataset.trade;
  if (tr && G) doTrade(tr, e.target.dataset.dir);
});
/* everything the screen must forget when a different world is swapped in */
function resetViewState() {
  choiceQueue = [];
  for (const id of ['choicemodal', 'giftmodal']) hideModal(id);
  buildMode = null; selected = null; uiMode = null;
  chronTab = 'chron';
  lastToastSeq = 0;
  $('loglist').dataset.cache = '';
  $('bubble').dataset.cache = '';
  FX = [];
  critters.length = 0; arrows.length = 0;
  groundKey = '';                    // a different world needs its ground repainted
  groundKinds = null;
}
function afterLoad() {
  resetViewState();
  buildBuildMenu(); centerCam(false); lightAnim = effLight(); zoomTarget = cam.z;
  snapTorchAnim();
  // a choice left open when the page closed is offered again, not lost forever
  if (G.lost) { showDefeat(); uiDirty = true; return; }
  if (G.hearth.level >= 4 && !G.form) chooseForm();
  if (G.giftPending) showGiftModal();
  uiDirty = true;
}
$('newgamebtn').onclick = () => { hideModal('settingsmodal'); showIntro(true); };
let sessionCounted = false;
const enterPlay = () => { if (!sessionCounted) { sessionCounted = true; journalSessionStart(); } };
$('continuebtn').onclick = () => {
  if (loadFrom('auto')) {
    hideModal('intromodal');
    afterLoad();
    enterPlay(); journalTrack('load', { how: 'continue' });
  }
};
$('newvillagebtn').onclick = () => {
  $('seedrow').classList.remove('hidden');
  $('introbtns').classList.add('hidden');
  $('seedinput').value = randomSeed();
  $('seedinput').focus();
};
$('randseedbtn').onclick = () => { $('seedinput').value = randomSeed(); };
$('beginbtn').onclick = () => {
  const s = $('seedinput').value.trim() || randomSeed();
  hideModal('intromodal');
  resetViewState();
  newGame(s);
  zoomTarget = cam.z;
  $('chronpanel').classList.add('hidden');
  saveTo('auto');
  enterPlay();
};
$('slotrows').addEventListener('click', e => {
  const sv = e.target.dataset && e.target.dataset.save;
  const ld = e.target.dataset && e.target.dataset.load;
  if (sv) { saveTo(sv); refreshSlots(); sfx('click'); }
  if (ld && loadFrom(ld)) {
    hideModal('settingsmodal');
    afterLoad(); sfx('click'); journalTrack('load', { how: 'slot' });
  }
});
$('exportbtn').onclick = async () => {
  if (!G) return;
  try { await navigator.clipboard.writeText(serialize()); setStatus('Save copied to clipboard.'); } catch (e) { setStatus('Clipboard blocked by the browser.'); }
};
$('importbtn').onclick = async () => {
  try {
    const raw = await navigator.clipboard.readText();
    if (deserialize(raw)) {
      journalTrack('load', { how: 'import' });
      hideModal('settingsmodal');
      afterLoad();
      setStatus('Save loaded from clipboard.');
    } else setStatus('That did not look like a Hearthlight save.');
  } catch (e) { setStatus('Clipboard blocked by the browser.'); }
};
window.addEventListener('beforeunload', () => saveTo('auto'));
window.addEventListener('resize', () => { resize(); uiDirty = true; });

/* tapping the wagon or the village animal opens their own bubbles */
const _origTap = handleTap;
handleTap = function (mx, my, shiftHeld) {
  if (G && !buildMode && !uiMode) {
    const [wx, wy] = toWorld(mx, my);
    if (G.trader.state === 'here' && Math.hypot(wx - G.trader.x, wy - G.trader.y) < 1.4) {
      selected = { kind: 'trader' };
      uiDirty = true;
      return;
    }
    if (G.pet && Math.hypot(wx - G.pet.x, wy - G.pet.y) < 0.9) {
      selected = { kind: 'pet' };
      uiDirty = true;
      return;
    }
  }
  _origTap(mx, my, shiftHeld);
};
function petThought(p) {
  const lines = p.kind === 'dog'
    ? ['Woof. (The treeline is handled.)', 'Someone dropped a fish once. A dog remembers.', 'The small humans are mine now. I have decided.', 'The dark smells like wire. I do not like wire.']
    : ['The woodpile is mine. The fire is mine. You may stay.', 'I have inspected the dark. It blinked first.', 'Mrr. (Translation withheld.)', 'The things out there have no heartbeat. Unacceptable.'];
  return lines[(Math.floor(G.day) + p.name.length) % lines.length];
}
const _origBubbleTarget = bubbleTarget;
bubbleTarget = function () {
  if (selected && selected.kind === 'trader') {
    if (G.trader.state !== 'here') { selected = null; return null; }
    return [G.trader.x, G.trader.y - 0.6, null];
  }
  if (selected && selected.kind === 'pet') {
    if (!G.pet) { selected = null; return null; }
    return [G.pet.x, G.pet.y - 0.4, null];
  }
  return _origBubbleTarget();
};
const _origRefreshBubble = refreshBubble;
refreshBubble = function () {
  if (selected && (selected.kind === 'trader' || selected.kind === 'pet')) {
    const bub = $('bubble');
    const t = bubbleTarget();
    if (!t) { bub.classList.add('hidden'); return; }
    bub.classList.remove('hidden');
    let inner;
    if (selected.kind === 'trader') inner = traderRows();
    else {
      const p = G.pet;
      inner = `<h3>${p.kind === 'dog' ? '🐕' : '🐈'} ${p.name}</h3>` +
        `<div class="sdesc">the village ${p.kind} · ${(p.hungry || 0) > 1 ? 'hungry, and patient about it' : 'fed and on duty'}</div>` +
        `<div class="thought">“${petThought(p)}”</div>` +
        `<div class="sdesc">Eats a little. Smells the watchers coming. Worth it.</div>`;
    }
    if (bub.dataset.cache !== inner) { bub.dataset.cache = inner; bub.innerHTML = inner; }
    const sx = t[0] * TILE * cam.z + cam.x;
    const sy = t[1] * TILE * cam.z + cam.y;
    const bw = bub.offsetWidth, bh = bub.offsetHeight;
    let left = clamp(sx - bw / 2, 8, window.innerWidth - bw - 8);
    let top = sy - bh - 16;
    const below = top < 56;
    if (below) top = sy + 24;
    bub.classList.toggle('below', below);
    bub.style.left = left + 'px';
    bub.style.top = clamp(top, 8, window.innerHeight - bh - 8) + 'px';
    return;
  }
  _origRefreshBubble();
};

function showIntro(newOnly) {
  const hasSave = !!localStorage.getItem(SAVE_PREFIX + 'auto');
  $('continuebtn').classList.toggle('hidden', !hasSave || newOnly);
  $('seedrow').classList.add('hidden');
  $('introbtns').classList.remove('hidden');
  showModal('intromodal');
  if (newOnly) {
    $('seedrow').classList.remove('hidden');
    $('introbtns').classList.add('hidden');
    $('seedinput').value = randomSeed();
  }
}

resize();
if (loadFrom('auto')) {
  buildBuildMenu();
  centerCam(false);
  lightAnim = effLight();
  zoomTarget = clamp(cam.z, minZoom(), 4);
  showIntro(false);          // even returning keepers get the door — Continue is one tap
} else {
  buildBuildMenu();
  showIntro(false);
}
requestAnimationFrame(frame);
