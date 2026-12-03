'use strict';
/* ============================================================
   HEARTHLIGHT — rendering, input, sound, HUD, boot
   ============================================================ */

const $ = id => document.getElementById(id);
const canvas = $('game');
const screenCtx = canvas.getContext('2d');
// the context the scene is painted into: the screen itself, or the low-resolution pixel buffer
let ctx = screenCtx;
const pixCv = document.createElement('canvas');
const pixCtx = pixCv.getContext('2d');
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
let settings = { sound: true, pixel: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem(SAVE_PREFIX + 'settings') || '{}')); } catch (e) {}
function saveSettings() { try { localStorage.setItem(SAVE_PREFIX + 'settings', JSON.stringify(settings)); } catch (e) {} }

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
  if (closeness > 0.35 && Math.random() < dt * 0.8) {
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
    [{ n: 'Keep playing', d: 'There is always another spring.', fn() {} }]);
}

/* ---------- HUD ---------- */
const RES_ICON = { wood: '🪵', stone: '🪨', ember: '✨', coin: '🪙', food: '🌾' };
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
  if (!G.fire.lit) {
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
      `<div class="lrow"><span>Daily firewood</span><span>~${(fireBurnRate() * STOKE_WOOD / STOKE_FUEL).toFixed(1)} wood/day</span></div>`;
    if (G.seen.stone) html += `<div class="lrow"><span>Stone /day</span><span>${fmt(net('stone'))}</span></div>`;
    if (G.seen.ember) html += `<div class="lrow"><span>Embers /day</span><span>${fmt(net('ember'))}</span></div>`;
    if (G.seen.coin) html += `<div class="lrow"><span>Coin</span><span>${Math.floor(G.res.coin)}</span></div>`;
    html +=
      `<div class="lrow"><span>People</span><span>${adults().length} grown · ${kids} young${preg ? ` · ${preg} expecting` : ''}</span></div>` +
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
    const knacks = JOB_TYPES.filter(j => (v.apt[j] || 1) >= 1.15);
    inner = `<h3>${v.age < ADULT_AGE ? '👶' : '🧍'} ${v.name} ${v.family}</h3>` +
      `<div class="sdesc">${stage} · ${job} · ${v.state}${v.pregnant > 0 ? ' · with child' : ''}${sp2 ? ` · bound to ${sp2.name}` : ''}</div>` +
      (v.past ? `<div class="past">${v.past}</div>` : '') +
      `<div class="thought">“${thoughtFor(v)}”</div>` +
      (vrole && vrole !== 'scout' ? `<div class="sdesc">Stands at ${'♥'.repeat(Math.max(1, Math.ceil(v.hp != null ? v.hp : 3)))}${'♡'.repeat(Math.max(0, 3 - Math.ceil(v.hp != null ? v.hp : 3)))} — mends with a bed and a meal.</div>` : '') +
      (knacks.length ? `<div class="sdesc">A knack for: ${knacks.map(j => BUILDS[j].name).join(', ')}</div>` : '') +
      (v.trait === 'gardener' ? `<div class="sdesc">✦ Feeds the village from bare dirt.</div>` : '');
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
  $('pixeltoggle').textContent = settings.pixel ? 'On' : 'Off';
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
function centerCam(zoomIn) {
  if (zoomIn) { cam.z = 2.6; zoomTarget = 2.6; }
  cam.z = clamp(cam.z, minZoom(), 4);
  zoomTarget = clamp(zoomTarget, minZoom(), 4);
  cam.x = window.innerWidth / 2 - (HX + 0.5) * TILE * cam.z;
  cam.y = window.innerHeight / 2 - (HY + 0.5) * TILE * cam.z;
}
function focusCam(x, y) {
  zoomTarget = Math.max(cam.z, 1.6);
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
  const f = e.deltaY < 0 ? 1.18 : 1 / 1.18;
  zoomTarget = clamp(zoomTarget * f, minZoom(), 4);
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
    }
    return;
  }
  if (!G) return;
  const pan = 40;
  if (e.key === ' ') { e.preventDefault(); G.speed = G.speed === 0 ? 1 : 0; uiDirty = true; }
  else if (e.key === '1') { G.speed = 1; uiDirty = true; }
  else if (e.key === '2') { G.speed = 3; uiDirty = true; }
  else if (e.key === '3') { G.speed = 8; uiDirty = true; }
  else if (e.key === '+' || e.key === '=') { zoomAnchor = null; zoomTarget = clamp(zoomTarget * 1.18, minZoom(), 4); }
  else if (e.key === '-') { zoomAnchor = null; zoomTarget = clamp(zoomTarget / 1.18, minZoom(), 4); }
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
  const now = performance.now();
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
    darknessCtx.fillRect(s.x - s.r, s.y - s.r, s.r * 2, s.r * 2);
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
    ctx.fillRect(s.x - s.r, s.y - s.r, s.r * 2, s.r * 2);
  }
}

/* each building type has its own silhouette; the hash varies the shade */
function drawBuildingArt(b, now) {
  const px = b.x * TILE, py = b.y * TILE;
  const h = tHash(b.x, b.y);
  const night = nightAlpha() > 0.45;
  const shade = (h % 3) * 0.045;
  switch (b.type) {
    case 'cabin': {
      ctx.fillStyle = ['#7a5a3a', '#71543a', '#80603e'][h % 3];
      ctx.fillRect(px + 2, py + 6, 12, 9);
      ctx.fillStyle = ['#5d4630', '#574230', '#634a32'][(h >> 2) % 3];
      ctx.beginPath(); ctx.moveTo(px + 1, py + 7); ctx.lineTo(px + 8, py + 1); ctx.lineTo(px + 15, py + 7); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#3a2c1c'; ctx.fillRect(px + 7, py + 10, 2.6, 5);
      ctx.fillStyle = night ? 'rgba(255,205,110,0.95)' : '#2c2418';
      ctx.fillRect(px + (h % 2 ? 3.5 : 10.5), py + 8.5, 2.2, 2.2);
      if (night) {                     // a lit window throws a little warm square onto the grass
        ctx.fillStyle = 'rgba(255,190,100,0.16)';
        ctx.beginPath(); ctx.ellipse(px + (h % 2 ? 4.6 : 11.6), py + 16.5, 3.2, 1.4, 0, 0, 7); ctx.fill();
      }
      break;
    }
    case 'woodcutter': {
      ctx.fillStyle = '#54401f';
      for (let i = 0; i < 3; i++) ctx.fillRect(px + 2, py + 10 - i * 2.4, 9 - i * 2, 2);
      ctx.fillStyle = '#6b4f33';
      ctx.beginPath(); ctx.arc(px + 12.5, py + 11, 2.6, 0, 7); ctx.fill();
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px + 12.5, py + 10.5); ctx.lineTo(px + 14.5, py + 5.5); ctx.stroke();
      ctx.fillStyle = '#9aa3ad'; ctx.fillRect(px + 13.6, py + 4.6, 2.4, 1.8);
      break;
    }
    case 'forager': {
      ctx.fillStyle = ['#5a7a3a', '#547438', '#60803e'][h % 3];
      ctx.beginPath(); ctx.arc(px + 7, py + 8, 5.4, Math.PI, 0); ctx.fill();
      ctx.fillRect(px + 1.6, py + 8, 10.8, 5.5);
      ctx.fillStyle = '#3a2c1c'; ctx.fillRect(px + 6, py + 9.5, 2.4, 4);
      ctx.fillStyle = '#8a6a3a'; ctx.fillRect(px + 12.6, py + 10.5, 2.8, 3);
      ctx.strokeStyle = '#5d4626'; ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.arc(px + 14, py + 10.5, 1.3, Math.PI, 0); ctx.stroke();
      break;
    }
    case 'fisher': {
      ctx.fillStyle = '#6e5638';
      ctx.fillRect(px + 1, py + 7, 14, 3.4);
      ctx.fillStyle = '#5a4630';
      for (let i = 0; i < 4; i++) ctx.fillRect(px + 2.2 + i * 3.6, py + 10, 1.2, 4);
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.9;
      ctx.beginPath(); ctx.moveTo(px + 3, py + 7); ctx.lineTo(px + 7.5, py + 1.5); ctx.stroke();
      ctx.strokeStyle = 'rgba(220,230,240,0.6)'; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(px + 7.5, py + 1.5); ctx.lineTo(px + 7.5, py + 5); ctx.stroke();
      ctx.fillStyle = '#3a6a8a'; ctx.fillRect(px + 10.5, py + 3.5, 4, 3.4);
      break;
    }
    case 'hunter': {
      ctx.fillStyle = ['#7a6a4a', '#73644a', '#80704e'][h % 3];
      ctx.beginPath(); ctx.moveTo(px + 2, py + 13); ctx.lineTo(px + 8, py + 3); ctx.lineTo(px + 14, py + 13); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#3a2c1c';
      ctx.beginPath(); ctx.moveTo(px + 6, py + 13); ctx.lineTo(px + 8, py + 8.5); ctx.lineTo(px + 10, py + 13); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#d8cdb4'; ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(px + 6.6, py + 5.6); ctx.lineTo(px + 5.4, py + 3.6);
      ctx.moveTo(px + 9.4, py + 5.6); ctx.lineTo(px + 10.6, py + 3.6);
      ctx.stroke();
      break;
    }
    case 'farm': {
      ctx.fillStyle = b.phase === 'till' ? '#3d3220' : '#4a3d28';
      ctx.fillRect(px + 1, py + 4, 14, 11);
      const ph = b.phase || 'fallow';
      if (ph === 'till') {
        ctx.strokeStyle = '#5d4c32'; ctx.lineWidth = 1.6;
        for (let i = 0; i < 2 + (Math.floor(b.prog || 0) % 3); i++) { ctx.beginPath(); ctx.moveTo(px + 2, py + 5.6 + i * 2.6); ctx.lineTo(px + 14, py + 5.6 + i * 2.6); ctx.stroke(); }
      } else if (ph === 'sow') {
        ctx.fillStyle = '#8a7a50';
        for (let i = 0; i < 10; i++) ctx.fillRect(px + 2.5 + (i % 5) * 2.6, py + 6 + Math.floor(i / 5) * 4, 1, 1);
      } else if (ph === 'grow' || ph === 'harvest') {
        const g = ph === 'harvest' ? 1 : Math.min(1, b.growth || 0);
        ctx.strokeStyle = ph === 'harvest' ? '#d8b545' : `rgba(110,160,60,${0.4 + g * 0.6})`;
        ctx.lineWidth = 1.6;
        for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(px + 2, py + 5.6 + i * 2.6); ctx.lineTo(px + 14, py + 5.6 + i * 2.6); ctx.stroke(); }
      }
      ctx.fillStyle = '#6b5436'; ctx.fillRect(px + 11.5, py + 1.5, 4, 3.4);
      break;
    }
    case 'storehouse': {
      ctx.fillStyle = ['#5d5d6e', '#575766', '#636374'][h % 3];
      ctx.fillRect(px + 1, py + 5, 14, 10);
      ctx.fillStyle = '#46465a';
      ctx.beginPath(); ctx.moveTo(px, py + 6); ctx.lineTo(px + 8, py + 1); ctx.lineTo(px + 16, py + 6); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#3a3a4c'; ctx.lineWidth = 1;
      ctx.strokeRect(px + 5.5, py + 8, 5, 6.5);
      ctx.beginPath(); ctx.moveTo(px + 5.5, py + 8); ctx.lineTo(px + 10.5, py + 14.5); ctx.moveTo(px + 10.5, py + 8); ctx.lineTo(px + 5.5, py + 14.5); ctx.stroke();
      break;
    }
    case 'delver': {
      ctx.fillStyle = '#7a5a85';
      ctx.beginPath(); ctx.moveTo(px + 3, py + 13); ctx.lineTo(px + 8, py + 5); ctx.lineTo(px + 13, py + 13); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.9;
      ctx.beginPath(); ctx.moveTo(px + 13.5, py + 13); ctx.lineTo(px + 13.5, py + 3.5); ctx.stroke();
      ctx.fillStyle = `rgba(255,190,90,${0.7 + Math.sin(now / 280 + h) * 0.25})`;
      ctx.beginPath(); ctx.arc(px + 13.5, py + 3.4, 1.7, 0, 7); ctx.fill();
      ctx.fillStyle = '#3a3140'; ctx.fillRect(px + 5.5, py + 13, 5, 2);
      break;
    }
    case 'quarry': {
      ctx.fillStyle = '#565d66';
      ctx.fillRect(px + 2, py + 9, 5, 5); ctx.fillRect(px + 8, py + 11, 4, 3); ctx.fillRect(px + 5, py + 5, 4, 4);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(px + 2, py + 9, 5, 1.2); ctx.fillRect(px + 5, py + 5, 4, 1.2);
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px + 11, py + 10.5); ctx.lineTo(px + 14, py + 4.5); ctx.stroke();
      ctx.strokeStyle = '#9aa3ad'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(px + 14.2, py + 4.8, 2, Math.PI * 0.8, Math.PI * 1.7); ctx.stroke();
      break;
    }
    case 'watch': {
      ctx.fillStyle = ['#8a4040', '#823c3e', '#914444'][h % 3];
      ctx.fillRect(px + 5, py + 4, 6, 11);
      ctx.fillStyle = '#6e3434';
      ctx.fillRect(px + 3.5, py + 2, 9, 3.4);
      ctx.fillStyle = '#2c2418'; ctx.fillRect(px + 7, py + 11, 2.2, 4);
      ctx.strokeStyle = '#e8e0d0'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(px + 12.6, py + 14); ctx.lineTo(px + 14.6, py + 5); ctx.stroke();
      break;
    }
    case 'kiln': {
      ctx.fillStyle = '#9a4a30';
      ctx.beginPath(); ctx.arc(px + 8, py + 10, 6, Math.PI, 0); ctx.fill();
      ctx.fillRect(px + 2, py + 10, 12, 4.5);
      ctx.fillStyle = `rgba(255,150,60,${0.6 + Math.sin(now / 200 + h) * 0.3})`;
      ctx.beginPath(); ctx.arc(px + 8, py + 12.5, 2.2, Math.PI, 0); ctx.fill();
      ctx.fillStyle = '#6e3424'; ctx.fillRect(px + 7, py + 2, 2, 4);
      break;
    }
    case 'shrine': {
      ctx.fillStyle = '#5d5d6e';
      ctx.fillRect(px + 3, py + 7, 2.6, 8); ctx.fillRect(px + 10.4, py + 7, 2.6, 8); ctx.fillRect(px + 6.6, py + 5, 2.8, 10);
      for (const cx2 of [4.3, 8, 11.7]) {
        ctx.fillStyle = `rgba(255,210,110,${0.7 + Math.sin(now / 240 + cx2) * 0.25})`;
        ctx.beginPath(); ctx.arc(px + cx2, py + (cx2 === 8 ? 4 : 6), 1.1, 0, 7); ctx.fill();
      }
      break;
    }
    case 'lookout': {
      // a long ladder, a small roof, no flame at all
      ctx.strokeStyle = '#6a6048'; ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px + 5.5, py + 15); ctx.lineTo(px + 7, py - 4);
      ctx.moveTo(px + 10.5, py + 15); ctx.lineTo(px + 9, py - 4);
      ctx.stroke();
      ctx.strokeStyle = '#56503c'; ctx.lineWidth = 0.7;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(px + 5.8 + i * 0.3, py + 12 - i * 4); ctx.lineTo(px + 10.2 - i * 0.3, py + 12 - i * 4); ctx.stroke(); }
      ctx.fillStyle = '#5d5444';
      ctx.fillRect(px + 4.5, py - 5.5, 7, 2.4);                       // the platform
      ctx.fillStyle = '#4a4436';
      ctx.beginPath(); ctx.moveTo(px + 3.6, py - 5.5); ctx.lineTo(px + 8, py - 8.5); ctx.lineTo(px + 12.4, py - 5.5); ctx.closePath(); ctx.fill();
      break;
    }
    case 'muster': {
      // a trampled green, a rack of clubs, a ring of practice stakes
      ctx.fillStyle = 'rgba(138,112,80,0.45)';
      ctx.beginPath(); ctx.ellipse(px + 8, py + 9, 6, 4, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = '#7a6048'; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px + 3, py + 13); ctx.lineTo(px + 3, py + 6);
      ctx.moveTo(px + 13, py + 13); ctx.lineTo(px + 13, py + 6);
      ctx.moveTo(px + 2, py + 6.5); ctx.lineTo(px + 14, py + 6.5);
      ctx.stroke();
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.9;
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(px + 4.5 + i * 3.4, py + 6.5); ctx.lineTo(px + 5.5 + i * 3.4, py + 11); ctx.stroke(); }
      break;
    }
    case 'lamplighter': {
      // a woodpile and a tall hooked post with a lantern that never goes out
      ctx.fillStyle = '#5d4630';
      for (let i = 0; i < 3; i++) ctx.fillRect(px + 1.5, py + 12.5 - i * 2.2, 7 - i * 1.6, 1.8);
      ctx.strokeStyle = '#54401f'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(px + 11.5, py + 15); ctx.lineTo(px + 11.5, py + 2); ctx.lineTo(px + 14, py + 2); ctx.stroke();
      const lg = 0.75 + Math.sin(now / 260 + h) * 0.2;
      ctx.fillStyle = `rgba(255,200,100,${0.3 * lg})`;
      ctx.beginPath(); ctx.arc(px + 14, py + 5, 3.4, 0, 7); ctx.fill();
      ctx.fillStyle = '#3a3128'; ctx.fillRect(px + 12.8, py + 3, 2.4, 3.6);
      ctx.fillStyle = `rgba(255,220,140,${lg})`; ctx.fillRect(px + 13.3, py + 3.8, 1.4, 2);
      break;
    }
    case 'garrison': {
      // squared timber and stone, arrow slits, a quiver by the door
      ctx.fillStyle = ['#8a5050', '#824a4e', '#915454'][h % 3];
      ctx.fillRect(px + 2, py + 4, 12, 11);
      ctx.fillStyle = '#5a5d66';
      ctx.fillRect(px + 1, py + 12, 14, 3);                           // stone footing
      ctx.fillStyle = '#2c2418';
      ctx.fillRect(px + 6.8, py + 9, 2.4, 6);
      ctx.fillStyle = '#1c1c22';
      ctx.fillRect(px + 4, py + 6, 1, 3); ctx.fillRect(px + 11, py + 6, 1, 3);   // slits
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.moveTo(px + 12.6, py + 12); ctx.lineTo(px + 14.2, py + 7); ctx.stroke();
      break;
    }
    default: {
      ctx.fillStyle = BUILDS[b.type].color;
      ctx.beginPath(); ctx.roundRect(px + 1, py + 3, TILE - 2, TILE - 4, 2); ctx.fill();
      ctx.font = '8px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(BUILDS[b.type].emoji, px + 8, py + 8);
    }
  }
  ctx.fillStyle = `rgba(0,0,0,${shade})`; ctx.fillRect(px + 1, py + 1, TILE - 2, TILE - 2);
  if (b.lvl > 1) { ctx.fillStyle = '#ffd87a'; ctx.font = '6px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('★', px + 13.5, py + 3.5); }
}

/* a villager you can read at a glance */
function drawVillager(v, now) {
  const px = v.x * TILE, py = v.y * TILE;
  const child = v.age < ADULT_AGE;
  const elder = v.age >= ELDER_AGE;
  const female = (v.sex || (v.id % 2 ? 'm' : 'f')) === 'f';
  const r = child ? 1.4 : 2.0;
  const jobT = v.job != null && byId(v.job) ? byId(v.job).type : null;
  const working = v.state === 'work' && jobT;
  // shadow thrown by the light that matters; and at the edge of it, a person becomes a silhouette —
  // never less readable than a shape, never more detailed than the light allows
  const L = lightAt(v.x, v.y);
  const vd = Math.max(0.42, L.det);
  const skin = lit('#e8cfa8', vd);
  const hairC = lit(elder ? '#cfcabd' : ['#4a3520', '#6b4a26', '#2e2418', '#8a6a3a'][v.id % 4], vd);

  let pose = 'stand';
  if (v.state === 'sleep' && v.home == null) pose = 'lie';
  else if (v.state === 'idle' || v.state === 'resting') pose = ['sit', 'lie', 'stand'][(v.id + Math.floor(G.day * 2)) % 3];

  castShadow(px, py + r + 0.4, r + 0.3, r * 0.45, L, 0.34);

  const bodyC = isMilitia(v) ? '#c98a8a'
    : v.injured > G.day ? '#9a8d80'
    : jobT ? { woodcutter: '#caa468', forager: '#9db877', fisher: '#8aaec4', hunter: '#b0a06e', farm: '#d8c47a', quarry: '#aab2bc', delver: '#b394c4', kiln: '#d09a72', watch: '#c98a8a', lamplighter: '#e0b864', lookout: '#a89c80' }[jobT] || '#e3d2a8'
    : child ? '#e8d9a8' : '#b9b39f';
  const bodyInk = lit(bodyC, vd);

  if (pose === 'lie') {
    ctx.fillStyle = bodyInk;
    ctx.beginPath(); ctx.ellipse(px, py + 0.6, r * 1.5, r * 0.65, 0, 0, 7); ctx.fill();
    ctx.fillStyle = skin;
    ctx.beginPath(); ctx.arc(px - r * 1.7, py + 0.3, r * 0.5, 0, 7); ctx.fill();
    if (v.state === 'sleep' && (now / 900 + v.id) % 3 < 1) {
      ctx.fillStyle = 'rgba(220,225,235,0.7)'; ctx.font = '5px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('z', px + 2, py - 3 - ((now / 300) % 4));
    }
    return;
  }

  const bob = working ? Math.sin(now / 140 + v.id) * 1.1 : 0;
  const stride = v.state === 'walk' ? Math.sin(now / 90 + v.id) * 0.5 : 0;
  const sitDrop = pose === 'sit' ? 1 : 0;
  const bx = px + stride * 0.3, by = py + bob * 0.25 + sitDrop;

  ctx.fillStyle = bodyInk;
  ctx.beginPath(); ctx.ellipse(bx, by, r * (pose === 'sit' ? 1.05 : 0.85), r * (pose === 'sit' ? 0.8 : 1), 0, 0, 7); ctx.fill();
  if (v.pregnant > 0) { ctx.beginPath(); ctx.arc(bx + r * 0.5, by + 0.2, r * 0.5, 0, 7); ctx.fill(); }
  const hy = by - r * (pose === 'sit' ? 0.9 : 1) - r * 0.3;
  ctx.fillStyle = skin;
  ctx.beginPath(); ctx.arc(bx, hy, r * 0.55, 0, 7); ctx.fill();
  ctx.fillStyle = hairC;
  if (female) {
    ctx.beginPath(); ctx.arc(bx, hy - r * 0.15, r * 0.55, Math.PI * 0.95, Math.PI * 2.05); ctx.fill();
    ctx.beginPath(); ctx.arc(bx - r * 0.55, hy + r * 0.15, r * 0.28, 0, 7); ctx.fill();
  } else {
    ctx.beginPath(); ctx.arc(bx, hy - r * 0.2, r * 0.5, Math.PI, Math.PI * 2); ctx.fill();
  }

  if (!child && jobT && (working || v.state === 'walk')) {
    ctx.lineCap = 'round';
    const swing = working ? Math.sin(now / 160 + v.id * 2) : 0.3;
    if (jobT === 'woodcutter' || jobT === 'quarry') {
      ctx.save();
      ctx.translate(bx + r * 0.8, by - r * 0.4);
      ctx.rotate(-0.7 + swing * 0.8);
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -4); ctx.stroke();
      ctx.fillStyle = '#9aa3ad';
      if (jobT === 'woodcutter') ctx.fillRect(-0.4, -4.6, 2.2, 1.6);
      else ctx.fillRect(-1.6, -4.6, 3.6, 1.1);
      ctx.restore();
      if (working && swing > 0.92) { ctx.fillStyle = 'rgba(255,255,230,0.8)'; ctx.fillRect(bx + 3, by - 4, 1.4, 1.4); }
    } else if (jobT === 'fisher') {
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.moveTo(bx + r * 0.6, by); ctx.lineTo(bx + r * 0.6 + 4.5, by - 3.5); ctx.stroke();
      if (working) {
        const dip = Math.sin(now / 500 + v.id) * 0.8;
        ctx.strokeStyle = 'rgba(220,230,240,0.55)'; ctx.lineWidth = 0.4;
        ctx.beginPath(); ctx.moveTo(bx + r * 0.6 + 4.5, by - 3.5); ctx.lineTo(bx + r * 0.6 + 4.5, by + 1.5 + dip); ctx.stroke();
        ctx.fillStyle = '#d05a4a';
        ctx.beginPath(); ctx.arc(bx + r * 0.6 + 4.5, by + 1.7 + dip, 0.6, 0, 7); ctx.fill();
      }
    } else if (jobT === 'forager') {
      ctx.fillStyle = '#8a6a3a';
      ctx.fillRect(bx - r * 1.5, by - 0.4, 2, 1.8);
      ctx.strokeStyle = '#5d4626'; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.arc(bx - r * 1.5 + 1, by - 0.4, 0.9, Math.PI, 0); ctx.stroke();
    } else if (jobT === 'hunter') {
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.8;
      const draw2 = working ? Math.abs(Math.sin(now / 700 + v.id)) * 0.4 : 0;
      ctx.beginPath(); ctx.arc(bx + r * 0.9, by - r * 0.3, 2.6, -1.2 - draw2, 1.2 + draw2); ctx.stroke();
      if (working && draw2 > 0.36) {
        ctx.strokeStyle = 'rgba(220,210,180,0.8)'; ctx.lineWidth = 0.5;
        ctx.beginPath(); ctx.moveTo(bx + r * 0.9, by - r * 0.3 - 2.4); ctx.lineTo(bx + r * 0.9, by - r * 0.3 + 2.4); ctx.stroke();
      }
    } else if (jobT === 'farm') {
      ctx.save();
      ctx.translate(bx + r * 0.7, by - r * 0.3);
      ctx.rotate(0.5 + (working ? Math.sin(now / 220 + v.id) * 0.4 : 0));
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -4.4); ctx.stroke();
      ctx.fillStyle = '#9aa3ad'; ctx.fillRect(-1.4, -4.9, 1.6, 0.9);
      ctx.restore();
    } else if (jobT === 'delver') {
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.moveTo(bx + r * 0.7, by - r * 0.6); ctx.lineTo(bx + r * 0.7 + 2, by - r * 0.6 + 1.5); ctx.stroke();
      ctx.fillStyle = `rgba(255,190,90,${0.7 + Math.sin(now / 240 + v.id) * 0.25})`;
      ctx.beginPath(); ctx.arc(bx + r * 0.7 + 2.2, by - r * 0.6 + 2.3, 1, 0, 7); ctx.fill();
    }
  }
  {
    const role2 = roleOf(v);
    if (role2 === 'soldier') {
      ctx.strokeStyle = '#e8e0d0'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(bx + 1.5, by + 2); ctx.lineTo(bx + 3.5, by - 4.5); ctx.stroke();
    } else if (role2 === 'militia') {
      ctx.strokeStyle = '#a8845a'; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(bx + 1.6, by + 1); ctx.lineTo(bx + 3, by - 2.6); ctx.stroke();
      ctx.fillStyle = '#a8845a';
      ctx.beginPath(); ctx.arc(bx + 3.1, by - 2.9, 0.9, 0, 7); ctx.fill();      // a club, honest and ugly
    } else if (role2 === 'archer') {
      ctx.strokeStyle = '#cabb9d'; ctx.lineWidth = 0.8;
      const dr = v.state === 'fight' ? 0.4 : 0;
      ctx.beginPath(); ctx.arc(bx + r * 0.9, by - r * 0.3, 2.6, -1.2 - dr, 1.2 + dr); ctx.stroke();
    } else if (role2 === 'scout') {
      // a captive spark on a short pole — the smallest hearth there is
      ctx.strokeStyle = '#54401f'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(bx + 1.6, by + 1); ctx.lineTo(bx + 2.8, by - 3.4); ctx.stroke();
      const fl2 = 1 + Math.sin(now / 100 + v.id) * 0.3;
      ctx.fillStyle = 'rgba(255,190,90,0.5)';
      ctx.beginPath(); ctx.arc(bx + 2.9, by - 4, 2.6 * fl2, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,230,150,0.95)';
      ctx.beginPath(); ctx.arc(bx + 2.9, by - 4, 1 * fl2, 0, 7); ctx.fill();
    }
  }
  if (jobT === 'lamplighter' && !child && v.state !== 'sleep') {
    // a hooded lantern on a pole — and, on the way out, an armful of wood
    ctx.strokeStyle = '#54401f'; ctx.lineWidth = 0.7;
    ctx.beginPath(); ctx.moveTo(bx + 1.4, by + 1.5); ctx.lineTo(bx + 2.6, by - 4); ctx.stroke();
    const lf = 1 + Math.sin(now / 120 + v.id) * 0.2;
    ctx.fillStyle = 'rgba(255,200,100,0.35)';
    ctx.beginPath(); ctx.arc(bx + 2.8, by - 3.4, 2 * lf, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,225,150,0.95)';
    ctx.fillRect(bx + 2.2, by - 4, 1.2, 1.4);
    if (v.lampWood) {
      ctx.fillStyle = '#6b4f33';
      ctx.fillRect(bx - r * 1.6, by - 1.2, 2.6, 0.9); ctx.fillRect(bx - r * 1.5, by - 0.2, 2.6, 0.9);
    }
  }
  if (v.carry && v.carry.got) {
    // the day's kill over the shoulder
    ctx.fillStyle = '#7a5a40';
    ctx.beginPath(); ctx.ellipse(bx - r * 0.9, by - r * 0.8, 1.4, 0.9, -0.4, 0, 7); ctx.fill();
  }
  if (selected && selected.kind === 'vill' && selected.id === v.id) {
    ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(px, py, r + 2.4, 0, 7); ctx.stroke();
  }
}

/* the village animal — every one its own colors */
function drawPet(p, now) {
  const px = p.x * TILE, py = p.y * TILE;
  const moving = p.dx != null && Math.hypot(p.dx - p.x, p.dy - p.y) > 0.25;
  const trot = moving ? Math.sin(now / 80) * 0.5 : 0;
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(px, py + 1.6, 2.6, 0.9, 0, 0, 7); ctx.fill();
  // body
  ctx.fillStyle = p.c1;
  ctx.beginPath(); ctx.ellipse(px, py + trot * 0.3, 2.6, 1.5, 0, 0, 7); ctx.fill();
  // patch
  ctx.fillStyle = p.c2;
  ctx.beginPath(); ctx.ellipse(px - 0.8, py - 0.2, 1.2, 0.9, 0, 0, 7); ctx.fill();
  // head
  ctx.fillStyle = p.c1;
  ctx.beginPath(); ctx.arc(px + 2.2, py - 0.8, 1.3, 0, 7); ctx.fill();
  // ears: floppy for the dog, sharp for the cat
  if (p.kind === 'dog') {
    ctx.fillStyle = p.c2;
    ctx.beginPath(); ctx.ellipse(px + 1.6, py - 1.7, 0.5, 0.9, -0.5, 0, 7); ctx.fill();
  } else {
    ctx.fillStyle = p.c1;
    ctx.beginPath();
    ctx.moveTo(px + 1.5, py - 1.6); ctx.lineTo(px + 1.8, py - 2.7); ctx.lineTo(px + 2.3, py - 1.8);
    ctx.moveTo(px + 2.5, py - 1.8); ctx.lineTo(px + 3, py - 2.6); ctx.lineTo(px + 3.2, py - 1.5);
    ctx.fill();
  }
  // the tail never lies
  ctx.strokeStyle = p.c1; ctx.lineWidth = 0.8; ctx.lineCap = 'round';
  const wag = Math.sin(now / (p.kind === 'dog' ? 120 : 400)) * (p.kind === 'dog' ? 0.9 : 0.4);
  ctx.beginPath(); ctx.moveTo(px - 2.4, py - 0.2);
  ctx.quadraticCurveTo(px - 3.6, py - 1.2 + wag, px - 3.4 + wag * 0.4, py - 2.2 + wag);
  ctx.stroke();
  if (selected && selected.kind === 'pet') {
    ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(px, py, 4.4, 0, 7); ctx.stroke();
  }
}

function drawHearthStructure(px, py, now) {
  const lvl = G.hearth.level;
  // (the hearthstones themselves are drawn with the fire, and grow with it)
  if (G.form) {
    const id = G.form.id, t2 = G.form.tier > 1;
    if (id === 'hall') {
      ctx.fillStyle = '#5d4630';
      ctx.fillRect(px - 12, py - 14, 24, 6);
      ctx.beginPath(); ctx.moveTo(px - 14, py - 14); ctx.lineTo(px, py - (t2 ? 24 : 20)); ctx.lineTo(px + 14, py - 14); ctx.closePath();
      ctx.fillStyle = '#7a5a3a'; ctx.fill();
    } else if (id === 'keep') {
      ctx.fillStyle = '#5a5d66';
      ctx.fillRect(px - 13, py - 15, 5, t2 ? 14 : 9);
      ctx.fillRect(px + 8, py - 15, 5, t2 ? 14 : 9);
      ctx.fillRect(px - 13, py - 17, 4, 3); ctx.fillRect(px + 9, py - 17, 4, 3);
    } else if (id === 'temple') {
      ctx.strokeStyle = t2 ? '#e8c060' : '#b89a50'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(px, py - 6, 12, Math.PI, 0); ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillRect(px - 13, py - 7, 3, 9); ctx.fillRect(px + 10, py - 7, 3, 9);
    }
  }
}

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
const INK = [14, 18, 21];                       // the colour of everything the light has not reached
const _inkMemo = new Map();
/* a colour as the firelight sees it: k=1 its true colour, k=0 the ink of the dark (memoised, 9 steps) */
function lit(hex, k) {
  const q = Math.round(clamp(k, 0, 1) * 8);
  const key = hex + q;
  let s = _inkMemo.get(key);
  if (!s) { s = css(mixRgb(INK, hexRgb(hex), 0.16 + q / 8 * 0.84)); _inkMemo.set(key, s); }
  return s;
}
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
function castShadow(cx, cy, rx, ry, L, a) {
  ctx.fillStyle = `rgba(4,6,9,${(a || 0.26) * (0.35 + 0.65 * L.det)})`;
  ctx.beginPath(); ctx.ellipse(cx + L.sx * rx * 0.9, cy + L.sy * ry * 1.4, rx * (1 + Math.abs(L.sx) * 0.5), ry, 0, 0, 7); ctx.fill();
}

/* ---------- the ground: a painted wash, cached, repainted only where the world changes ---------- */
const GS = 2;                                    // cache resolution (px per world px)
const groundCv = document.createElement('canvas');
const gctx = groundCv.getContext('2d');
let groundKey = '', groundKinds = null;
function groundKind(t) {
  const k = t.t;
  if (k === 'water') return 'w';
  if (k === 'tree' || k === 'ancient') return 'f';
  if (k === 'stone') return 's';
  if (k === 'road') return 'r';
  return 'g';
}
function groundPalette() {
  const b = seasonBlend(), st = bstyle();
  const tq = Math.round(b.t * 5) / 5;
  const grass = mixRgb(hexRgb(st.grass[b.s]), hexRgb(st.grass[b.next]), tq);
  const water = hexRgb(st.water);
  const snow = Math.round(snowAmount() * 5) / 5;
  const winter = season() === 3;
  return {
    g: grass, f: mixRgb(grass, [26, 22, 15], 0.3), s: mixRgb(grass, [64, 64, 66], 0.5), r: [54, 54, 60],
    w: water, deep: mixRgb(water, [5, 10, 20], 0.45), shallow: mixRgb(water, [96, 116, 104], 0.25), ice: [118, 142, 160],
    snow, winter, key: `${G.seedStr}|${b.s}|${tq}|${snow}|${winter}`,
  };
}
function groundBase(P, x, y, kind) {
  if (kind !== 'w') return P[kind];
  if (P.winter) return P.ice;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && ny >= 0 && nx < W && ny < H && groundKinds[idx(nx, ny)] !== 'w') return P.shallow;
  }
  return P.deep;
}
/* broad, slow variation across the land — the wash is uneven the way real ground is */
function groundPatch(x, y) {
  const c = 6, fx = x / c, fy = y / c, ix = Math.floor(fx), iy = Math.floor(fy);
  const v = (a, b) => (tHash(a * 31 + 7, b * 17 + 3) % 1000) / 1000;
  const tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const n = lerp(lerp(v(ix, iy), v(ix + 1, iy), sx), lerp(v(ix, iy + 1), v(ix + 1, iy + 1), sx), sy);
  return 0.9 + n * 0.18;
}
/* repaint a rectangle of tiles (clipped), letting each tile's blots spill into its neighbours */
function paintGround(P, rx0, ry0, rx1, ry1) {
  const g = gctx;
  g.save();
  g.setTransform(GS, 0, 0, GS, 0, 0);
  g.beginPath(); g.rect(rx0 * TILE, ry0 * TILE, (rx1 - rx0) * TILE, (ry1 - ry0) * TILE); g.clip();
  const ax0 = Math.max(0, rx0 - 1), ay0 = Math.max(0, ry0 - 1), ax1 = Math.min(W, rx1 + 1), ay1 = Math.min(H, ry1 + 1);
  // 1 · the open land everywhere, as one flat uneven wash
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
    const pl = groundPatch(x, y);
    g.fillStyle = css(P.g.map(c => Math.min(255, c * pl)));
    g.fillRect(x * TILE - 0.25, y * TILE - 0.25, TILE + 0.5, TILE + 0.5);
  }
  // 1b · then forest floor, stone, road and water laid over it as overlapping rounds —
  //      a lake or a wood is the union of soft shapes, so its edge is never a staircase
  const sx0 = Math.max(0, rx0 - 2), sy0 = Math.max(0, ry0 - 2), sx1 = Math.min(W, rx1 + 2), sy1 = Math.min(H, ry1 + 2);
  for (const layer of ['f', 's', 'r', 'shallow', 'deep']) {
    for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) {
      const kind = groundKinds[idx(x, y)];
      const base = groundBase(P, x, y, kind);
      // shallows (or winter ice) first, then the deep water inside them
      const want = layer === 'shallow' ? kind === 'w' && base !== P.deep
        : layer === 'deep' ? kind === 'w' && base === P.deep
        : kind === layer;
      if (!want) continue;
      const h = tHash(x, y), pl = groundPatch(x, y);
      // a lone tree or rock gets a small faint patch; only a real wood gets a canopy floor
      let near = 8, col = base;
      if (layer === 'f' || layer === 's') {
        near = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if ((dx || dy) && nx >= 0 && ny >= 0 && nx < W && ny < H && groundKinds[idx(nx, ny)] === layer) near++;
        }
        if (near < 3) col = mixRgb(base, P.g, 0.55 - near * 0.15);
      }
      g.fillStyle = css(col.map(c => Math.min(255, c * pl)));
      if (layer === 'r') { g.fillRect(x * TILE, y * TILE, TILE, TILE); continue; }
      const rr = layer === 'deep' ? 9.5 : near < 3 ? 6 + near * 1.4 : 10.6 + (h % 3) * 0.4;
      g.beginPath(); g.arc(x * TILE + 8 + ((h >> 2) % 3 - 1) * 0.6, y * TILE + 8 + ((h >> 4) % 3 - 1) * 0.6, rr, 0, 7); g.fill();
    }
  }
  // 2 · soft blots that cross tile edges, so no seam ever reads as a grid
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
    const kind = groundKinds[idx(x, y)], h = tHash(x, y);
    const base = groundBase(P, x, y, kind), pl = groundPatch(x, y);
    for (let i = 0; i < 2; i++) {
      const hh = tHash(x * 3 + i * 101, y * 5 + i * 37);
      const lum = pl * (0.95 + ((hh >> 3) % 11) * 0.01);
      g.fillStyle = css(base.map(c => Math.min(255, c * lum)), 0.38);
      g.beginPath();
      g.ellipse(x * TILE + (hh % 17) - 0.5, y * TILE + ((hh >> 5) % 17) - 0.5, 6 + (hh % 6), 4 + ((hh >> 2) % 5), ((hh >> 7) % 13) * 0.25, 0, 7);
      g.fill();
    }
  }
  // 3 · a few marks, and only a few: tufts, pebbles, the grain of water or ice
  g.lineCap = 'round';
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
    const kind = groundKinds[idx(x, y)], h = tHash(x, y), px = x * TILE, py = y * TILE;
    if (kind === 'g' && h % 3 === 0 && P.snow < 0.6) {
      g.strokeStyle = css(P.g.map(c => Math.min(255, c * 1.35)), 0.5); g.lineWidth = 0.6;
      const tx = px + 2 + (h % 12), ty = py + 4 + ((h >> 4) % 10);
      g.beginPath(); g.moveTo(tx, ty); g.lineTo(tx - 0.8, ty - 2.2); g.moveTo(tx + 0.6, ty); g.lineTo(tx + 1.2, ty - 2); g.stroke();
    } else if (kind === 'f' && h % 2 === 0) {
      g.fillStyle = 'rgba(70,52,30,0.35)';                       // needles and leaf litter
      g.fillRect(px + (h % 13), py + ((h >> 3) % 13), 1.6, 0.8);
    } else if (kind === 's') {
      g.fillStyle = 'rgba(150,150,150,0.18)';
      g.beginPath(); g.arc(px + 3 + (h % 10), py + 3 + ((h >> 3) % 10), 1, 0, 7); g.fill();
    } else if (kind === 'w') {
      g.strokeStyle = P.winter ? 'rgba(230,240,250,0.22)' : 'rgba(200,225,240,0.07)'; g.lineWidth = 0.6;
      g.beginPath();
      if (P.winter) { g.moveTo(px + 2 + (h % 5), py + 3); g.lineTo(px + 9, py + 7 + (h % 4)); g.lineTo(px + 14, py + 6); }
      else { g.moveTo(px + 2 + (h % 6), py + 5 + (h % 7)); g.lineTo(px + 8 + (h % 6), py + 5 + (h % 7)); }
      g.stroke();
    }
  }
  // 4 · snow lies on everything but open water
  if (P.snow > 0) {
    for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
      const kind = groundKinds[idx(x, y)], h = tHash(x, y);
      if (kind === 'w' && !P.winter) continue;
      // snow lies thicker in some hollows than others — the same slow field as the ground
      const drift = (groundPatch(x + 40, y + 40) - 0.9) / 0.18;
      // exact tile rects: translucent fills must never overlap, or every seam doubles into a grid line
      g.fillStyle = `rgba(226,232,240,${P.snow * (kind === 'w' ? 0.16 : 0.16 + drift * 0.2)})`;
      g.fillRect(x * TILE, y * TILE, TILE, TILE);
    }
  }
  g.restore();
}
function ensureGround() {
  if (groundCv.width !== W * TILE * GS) { groundCv.width = W * TILE * GS; groundCv.height = H * TILE * GS; groundKey = ''; }
  const P = groundPalette();
  if (P.key !== groundKey || !groundKinds) {
    groundKey = P.key;
    groundKinds = G.tiles.map(groundKind);
    paintGround(P, 0, 0, W, H);
    return;
  }
  // only where the world itself changed: a forest felled, a meadow grown over
  let n = 0;
  for (let i = 0; i < G.tiles.length; i++) {
    const k = groundKind(G.tiles[i]);
    if (k === groundKinds[i]) continue;
    groundKinds[i] = k;
    const x = i % W, y = (i / W) | 0;
    paintGround(P, Math.max(0, x - 1), Math.max(0, y - 1), Math.min(W, x + 2), Math.min(H, y + 2));
    if (++n > 60) break;                          // the rest can wait a frame
  }
}

/* ---------- trails: the village's walking, worn into the earth ----------
   Each walked tile is a soft patch of earth nudged off-centre by slow noise, joined to its worn
   neighbours in all eight directions — so trails wander like real ones. Busy paths go to bare
   earth and gather wheel ruts; where many converge they merge into courtyards. Cached like the
   ground and repainted only where a tile's level of wear actually changes. */
const trailCv = document.createElement('canvas');
const tctx = trailCv.getContext('2d');
let trailKey = '', trailLv = null, trailCourt = null;
let courtyardProps = [];
const wearLevel = w => w >= 18 ? 4 : w >= 12 ? 3 : w >= 7 ? 2 : w >= 3 ? 1 : 0;
const hearthClear = () => 1.7 + Math.min(1.6, G.hearth.level * 0.14);   // the trodden ring around the fire
function trailJit(x, y) {                       // where on its tile the trail actually runs
  return [(groundPatch(x * 3 + 11, y * 3) - 0.99) * 44, (groundPatch(x * 3, y * 3 + 23) - 0.99) * 44];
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
function trailPalette(P) {
  const earth = mixRgb([100, 86, 66], P.g, 0.3), packed = mixRgb([112, 98, 76], P.g, 0.2);
  const sn = P.snow, slush = [118, 120, 124];
  return {
    trampled: mixRgb(mixRgb(P.g, earth, 0.3), slush, sn * 0.4),
    earth: mixRgb(earth, slush, sn * 0.6),                 // in snow, the trodden line turns to grey slush
    packed: mixRgb(packed, slush, sn * 0.55),
    rut: mixRgb(earth, [40, 32, 24], 0.45),
  };
}
function paintTrails(P, rx0, ry0, rx1, ry1) {
  const g = tctx, T = trailPalette(P);
  g.save();
  g.setTransform(GS, 0, 0, GS, 0, 0);
  g.beginPath(); g.rect(rx0 * TILE, ry0 * TILE, (rx1 - rx0) * TILE, (ry1 - ry0) * TILE); g.clip();
  g.clearRect(rx0 * TILE, ry0 * TILE, (rx1 - rx0) * TILE, (ry1 - ry0) * TILE);
  const ax0 = Math.max(0, rx0 - 2), ay0 = Math.max(0, ry0 - 2), ax1 = Math.min(W, rx1 + 2), ay1 = Math.min(H, ry1 + 2);
  const centre = (x, y) => { const [jx, jy] = trailJit(x, y); return [x * TILE + 8 + jx, y * TILE + 8 + jy]; };
  g.lineCap = 'round'; g.lineJoin = 'round';
  // 1 · courtyards: the trodden ground merges into one open space
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
    if (!trailCourt[idx(x, y)]) continue;
    const h = tHash(x, y);
    g.fillStyle = css(T.packed.map(c => c * (0.95 + (h % 7) * 0.012)));
    // each yard tile a slightly different round, nudged like the trails, so the edge never repeats
    const [jx, jy] = trailJit(x, y);
    g.beginPath(); g.ellipse(x * TILE + 8 + jx * 0.6, y * TILE + 8 + jy * 0.6, 9.5 + (h % 4) * 0.9, 8.8 + ((h >>> 2) % 4) * 0.9, ((h >>> 5) % 6) * 0.5, 0, 7); g.fill();
  }
  // 2a · barely-walked ground: the grass just lies flatter, in soft patches
  g.fillStyle = css(T.trampled, 0.4);
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
    if (trailLv[idx(x, y)] !== 1) continue;
    const [cx, cy] = centre(x, y), h = tHash(x, y);
    g.beginPath(); g.ellipse(cx, cy, 4 + (h % 3), 2.6 + ((h >>> 2) % 2), ((h >>> 4) % 7) * 0.45, 0, 7); g.fill();
  }
  // 2b · ribbons of trail, thinnest first so the busy roads lie on top
  for (const lvPass of [2, 3, 4]) {
    const col = T.earth;
    const width = [0, 2.6, 3.6, 5, 6.4][lvPass];
    g.strokeStyle = css(col, 0.8); g.fillStyle = g.strokeStyle; g.lineWidth = width;
    for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
      const lv = trailLv[idx(x, y)];
      if (lv < lvPass) continue;
      const [cx, cy] = centre(x, y);
      let linked = false;
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || trailLv[idx(nx, ny)] < lvPass) continue;
        // a diagonal only when the corner isn't already joined the square way round
        if (dx && dy && (trailLv[idx(x + dx, y)] >= lvPass || trailLv[idx(x, y + dy)] >= lvPass)) continue;
        const [ex, ey] = centre(nx, ny);
        // a slight bow in every segment, so even a straight run of tiles wanders
        const mx = (cx + ex) / 2 + (cy - ey) * 0.12 * ((tHash(x + nx, y + ny) % 3) - 1), my = (cy + ey) / 2 + (ex - cx) * 0.12 * ((tHash(x + nx, y + ny) % 3) - 1);
        g.beginPath(); g.moveTo(cx, cy); g.quadraticCurveTo(mx, my, ex, ey); g.stroke();
        linked = true;
      }
      if (!linked) { g.beginPath(); g.arc(cx, cy, width * 0.55, 0, 7); g.fill(); }
      // where four worn tiles meet, the middle is worn too — never a hollow ring of path
      if (x + 1 < W && y + 1 < H && trailLv[idx(x + 1, y)] >= lvPass && trailLv[idx(x, y + 1)] >= lvPass && trailLv[idx(x + 1, y + 1)] >= lvPass) {
        const [ex, ey] = centre(x + 1, y + 1);
        g.beginPath(); g.arc((cx + ex) / 2, (cy + ey) / 2, width * 1.4, 0, 7); g.fill();
      }
    }
  }
  // 3 · the marks of use: ruts down the busy roads, pebbles and flagstones in the yards
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) {
    const i = idx(x, y), lv = trailLv[i], h = tHash(x, y);
    const [cx, cy] = centre(x, y);
    if (lv >= 3 && !trailCourt[i]) {
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= W || ny >= H || trailLv[idx(nx, ny)] < 3 || trailCourt[idx(nx, ny)]) continue;
        const [ex, ey] = centre(nx, ny), len = Math.hypot(ex - cx, ey - cy) || 1, ox = -(ey - cy) / len * 1.6, oy = (ex - cx) / len * 1.6;
        g.strokeStyle = css(T.rut, 0.4); g.lineWidth = 0.6;
        g.beginPath(); g.moveTo(cx + ox, cy + oy); g.lineTo(ex + ox, ey + oy); g.moveTo(cx - ox, cy - oy); g.lineTo(ex - ox, ey - oy); g.stroke();
      }
    }
    if (trailCourt[i]) {
      g.fillStyle = css(T.rut, 0.22);
      for (let k = 0; k < 3; k++) { const hh = h >> (k * 4); g.fillRect(x * TILE + (hh % 15), y * TILE + ((hh >> 2) % 15), 1, 1); }
      // near the fire the ground is paved, a flagstone at a time, by many hands
      if (Math.hypot(x - HX, y - HY) <= hearthClear() + 0.5 && h % 2 === 0) {
        g.fillStyle = css(mixRgb(T.packed, [150, 146, 140], 0.6), 0.75);
        g.beginPath(); g.ellipse(x * TILE + 4 + (h % 8), y * TILE + 4 + ((h >> 3) % 8), 2.6, 1.8, (h % 5) * 0.6, 0, 7); g.fill();
      }
    }
  }
  g.restore();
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
    const dh = Math.hypot(x - HX, y - HY);
    if (dh <= hearthClear() + 0.6) continue;                      // the fire circle keeps its own furniture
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
function ensureTrails(P) {
  if (trailCv.width !== W * TILE * GS) { trailCv.width = W * TILE * GS; trailCv.height = H * TILE * GS; trailKey = ''; }
  const key = P.key + '|' + G.hearth.level;
  const n = W * H;
  if (key !== trailKey || !trailLv) {
    trailKey = key;
    trailLv = new Uint8Array(n); trailCourt = new Uint8Array(n);
    for (let i = 0; i < n; i++) trailLv[i] = wearLevel(G.wear[i]);
    for (let i = 0; i < n; i++) trailCourt[i] = isCourt(i % W, (i / W) | 0) ? 1 : 0;
    paintTrails(P, 0, 0, W, H);
    rebuildCourtyardProps();
    return;
  }
  // only tiles whose wear crossed a level; their neighbours' courtyard status may follow
  const changed = [];
  for (let i = 0; i < n; i++) {
    const lv = wearLevel(G.wear[i]);
    if (lv !== trailLv[i]) { trailLv[i] = lv; changed.push(i); if (changed.length > 80) break; }
  }
  if (!changed.length) return;
  for (const i of changed) {
    const x = i % W, y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < W && ny < H) trailCourt[idx(nx, ny)] = isCourt(nx, ny) ? 1 : 0;
    }
    paintTrails(P, Math.max(0, x - 2), Math.max(0, y - 2), Math.min(W, x + 3), Math.min(H, y + 3));
  }
  rebuildCourtyardProps();
}

/* ---------- courtyard props: small, few, and shaded by the same light as everything else ---------- */
function drawProp(p, L, now) {
  const d = L.det, cx = p.x * TILE + 8 + p.ox, cy = p.y * TILE + 9 + p.oy, h = p.h;
  const C = hex => lit(hex, Math.max(0.3, d));
  castShadow(cx, cy + 2.5, 3.6, 1.4, L, 0.28);
  switch (p.kind) {
    case 'crates':
      ctx.fillStyle = C('#8a6a42'); ctx.fillRect(cx - 4, cy - 2, 4.6, 4.2); ctx.fillRect(cx + 0.8, cy - 0.6, 3.8, 2.8);
      ctx.fillStyle = C('#a8865a'); ctx.fillRect(cx - 4, cy - 2, 4.6, 0.8); ctx.fillRect(cx + 0.8, cy - 0.6, 3.8, 0.7);
      ctx.fillStyle = C('#6a4e30'); ctx.fillRect(cx - 1.9, cy - 2, 0.6, 4.2);
      break;
    case 'barrels':
      for (const [bx, by] of [[-2.2, 0], [2, 0.6]]) {
        ctx.fillStyle = C('#7a5434'); ctx.fillRect(cx + bx - 1.8, cy + by - 2.4, 3.6, 4.2);
        ctx.fillStyle = C('#9a7048'); ctx.beginPath(); ctx.ellipse(cx + bx, cy + by - 2.4, 1.8, 0.8, 0, 0, 7); ctx.fill();
        ctx.fillStyle = C('#3e3a36'); ctx.fillRect(cx + bx - 1.8, cy + by - 1, 3.6, 0.5); ctx.fillRect(cx + bx - 1.8, cy + by + 0.9, 3.6, 0.5);
      }
      break;
    case 'woodpile':
      for (let k = 0; k < 5; k++) {
        const lx = cx - 3 + (k % 3) * 2.4 + (k > 2 ? 1.2 : 0), ly = cy + (k > 2 ? -1.8 : 0);
        ctx.fillStyle = C('#6a4a2c'); ctx.beginPath(); ctx.arc(lx, ly, 1.2, 0, 7); ctx.fill();
        ctx.fillStyle = C('#b08a5a'); ctx.beginPath(); ctx.arc(lx, ly, 0.55, 0, 7); ctx.fill();
      }
      break;
    case 'block':
      ctx.fillStyle = C('#6a4a2c'); ctx.fillRect(cx - 2, cy - 1, 4, 3);
      ctx.fillStyle = C('#b08a5a'); ctx.beginPath(); ctx.ellipse(cx, cy - 1, 2, 0.9, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = C('#8a7a5a'); ctx.lineWidth = 0.6; ctx.beginPath(); ctx.moveTo(cx + 0.4, cy - 1.2); ctx.lineTo(cx + 2.6, cy - 3.6); ctx.stroke();
      ctx.fillStyle = C('#9aa3ad'); ctx.fillRect(cx - 0.4, cy - 2, 1.4, 1);
      break;
    case 'hay':
      ctx.fillStyle = C('#c8a848'); ctx.beginPath(); ctx.ellipse(cx, cy, 3.6, 2.4, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = C('#a08430'); ctx.lineWidth = 0.4; ctx.beginPath(); ctx.ellipse(cx, cy, 2.2, 1.4, 0, 0, 7); ctx.stroke();
      break;
    case 'cart':
      ctx.fillStyle = C('#7a5a38'); ctx.fillRect(cx - 3.6, cy - 2.2, 6, 2.8);
      ctx.strokeStyle = C('#5a4028'); ctx.lineWidth = 0.6; ctx.beginPath(); ctx.moveTo(cx + 2.4, cy - 1); ctx.lineTo(cx + 5, cy + 0.6); ctx.stroke();
      ctx.fillStyle = C('#3a2e24'); ctx.beginPath(); ctx.arc(cx - 1, cy + 1.2, 1.3, 0, 7); ctx.fill();
      break;
    case 'rack':
      ctx.strokeStyle = C('#5a4028'); ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.moveTo(cx - 3.5, cy + 2); ctx.lineTo(cx - 3.5, cy - 3); ctx.moveTo(cx + 3.5, cy + 2); ctx.lineTo(cx + 3.5, cy - 3); ctx.moveTo(cx - 3.8, cy - 3); ctx.lineTo(cx + 3.8, cy - 3); ctx.stroke();
      ctx.fillStyle = C('#9ab0bc');
      for (let k = 0; k < 3; k++) ctx.fillRect(cx - 2.2 + k * 2, cy - 2.8, 0.9, 2.6);
      break;
    case 'laundry': {
      ctx.strokeStyle = C('#5a4028'); ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(cx - 4, cy + 2); ctx.lineTo(cx - 4, cy - 3.4); ctx.moveTo(cx + 4, cy + 2); ctx.lineTo(cx + 4, cy - 3.4); ctx.stroke();
      ctx.strokeStyle = C('#c8c0b0'); ctx.lineWidth = 0.3; ctx.beginPath(); ctx.moveTo(cx - 4, cy - 3.2); ctx.quadraticCurveTo(cx, cy - 2.4, cx + 4, cy - 3.2); ctx.stroke();
      const sway = Math.sin(now / 700 + h) * 0.3;
      const cloths = ['#b85a4a', '#d8d0c0', '#5a7a9a', '#c8a848'];
      for (let k = 0; k < 3; k++) { ctx.fillStyle = C(cloths[(h + k) % 4]); ctx.fillRect(cx - 3 + k * 2.4 + sway, cy - 2.9, 1.7, 2 + (k % 2) * 0.6); }
      break;
    }
    case 'flowers':
      ctx.fillStyle = C('#4a6a34'); ctx.beginPath(); ctx.ellipse(cx, cy, 3, 1.6, 0, 0, 7); ctx.fill();
      if (d > 0.25 && season() !== 3) {
        const pet = ['#e0c050', '#d86a7a', '#e8e0f0', '#a888d8'];
        for (let k = 0; k < 5; k++) { const hh = h >> (k * 3); ctx.fillStyle = C(pet[(h + k) % 4]); ctx.fillRect(cx - 2.4 + (hh % 5), cy - 1.2 + ((hh >> 2) % 3) * 0.8, 1, 1); }
      }
      break;
    case 'bench':
      ctx.fillStyle = C('#6a4a2c'); ctx.beginPath(); ctx.roundRect(cx - 4, cy - 1, 8, 2, 1); ctx.fill();
      ctx.fillStyle = C('#8a6a44'); ctx.fillRect(cx - 3.6, cy - 1, 7.2, 0.6);
      break;
    case 'hide':
      ctx.strokeStyle = C('#5a4028'); ctx.lineWidth = 0.6; ctx.strokeRect(cx - 3, cy - 3.6, 6, 5);
      ctx.fillStyle = C('#a08060'); ctx.beginPath(); ctx.ellipse(cx, cy - 1.1, 2.4, 2, 0, 0, 7); ctx.fill();
      break;
    case 'stones':
      ctx.fillStyle = C('#7a7e84'); ctx.fillRect(cx - 3.4, cy - 1, 3, 2.2); ctx.fillRect(cx + 0.2, cy - 0.6, 3, 2); ctx.fillRect(cx - 1.6, cy - 2.8, 3, 1.9);
      ctx.fillStyle = C('#9aa0a6'); ctx.fillRect(cx - 1.6, cy - 2.8, 3, 0.5);
      break;
    case 'baskets':
      ctx.fillStyle = C('#9a7a48'); ctx.beginPath(); ctx.ellipse(cx, cy, 2.6, 1.8, 0, 0, Math.PI); ctx.fill(); ctx.fillRect(cx - 2.6, cy - 1, 5.2, 1);
      ctx.fillStyle = C(season() === 3 ? '#6a5a40' : '#a83a4a'); ctx.beginPath(); ctx.ellipse(cx, cy - 1, 2.2, 0.8, 0, 0, 7); ctx.fill();
      break;
    case 'lantern': {
      ctx.strokeStyle = C('#3a3430'); ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(cx, cy + 2); ctx.lineTo(cx, cy - 5); ctx.lineTo(cx + 2, cy - 5); ctx.stroke();
      const on = artNight > 0.35;
      ctx.fillStyle = on ? `rgba(255,214,130,${0.85 + 0.1 * Math.sin(now / 160 + h)})` : C('#5a5048');
      ctx.fillRect(cx + 1.3, cy - 4.6, 1.6, 2);
      if (on) { ctx.fillStyle = 'rgba(255,190,100,0.12)'; ctx.beginPath(); ctx.ellipse(cx + 2, cy + 1.5, 4, 1.8, 0, 0, 7); ctx.fill(); }
      break;
    }
  }
}
/* the logs around the fire: the village sits closer as it grows */
function drawFireCircle(now) {
  const n = clamp(Math.ceil(pop() / 3), 2, 8);
  const r = (hearthClear() - 0.45) * TILE;
  for (let k = 0; k < n; k++) {
    const a = k / n * Math.PI * 2 + 0.35;
    const cx = (HX + 0.5) * TILE + Math.cos(a) * r, cy = (HY + 0.5) * TILE + Math.sin(a) * r * 0.86;
    const L = lightAt(cx / TILE, cy / TILE);
    castShadow(cx, cy + 1.6, 4, 1.4, L, 0.3);
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(a + Math.PI / 2);
    ctx.fillStyle = lit('#5a3e26', Math.max(0.35, L.det)); ctx.beginPath(); ctx.roundRect(-4.2, -1.1, 8.4, 2.2, 1.1); ctx.fill();
    ctx.fillStyle = lit('#9a7448', Math.max(0.35, L.det)); ctx.beginPath(); ctx.ellipse(-4.2, 0, 0.6, 1.1, 0, 0, 7); ctx.fill();
    // the side that faces the fire is lit
    ctx.fillStyle = `rgba(255,180,100,${0.15 + 0.3 * artNight})`; ctx.fillRect(-4, -1.1, 8, 0.6);
    ctx.restore();
  }
}

/* ---------- trees: the forest is the dark's border, so it gets the most care ---------- */
const PINE_SHARE = { alpine: 0.8, heartwood: 0.35, coast: 0.45, lakeland: 0.3, riverlands: 0.25, meadow: 0.15 };
const LEAVES = [                                  // spring, summer, autumn (winter: bare)
  ['#5c8a3c', '#52803a', '#66944a', '#4f7c36'],
  ['#3f6131', '#46692f', '#3a5a2d', '#4b6f35'],
  ['#9a6a28', '#8a4f24', '#a88a34', '#7a5a26'],
];
const PINES = ['#2c4a32', '#30503a', '#294430'];
function leafHex(h) {
  const b = seasonBlend(), s = b.s;
  if (s === 3) return null;
  const a = LEAVES[s][h % 4];
  if (b.t > 0.5 && b.next !== 3) return LEAVES[b.next][h % 4];   // the turn creeps through the wood
  return a;
}
function drawTree(x, y, t, h, L, shake, snowA, now) {
  const jx = ((h >> 3) % 3) - 1, jy = ((h >> 5) % 3) - 1;
  const cx = x * TILE + 8 + jx + shake, cy = y * TILE + 7 + jy;
  const r = (2.2 + (t.amt / 10) * 3.6) * (0.85 + ((h >> 7) % 4) * 0.08);
  const det = L.det;
  // (the raw tile hash is lumpy in its high bits; mix it before letting it choose a species)
  let m = Math.imul(h ^ (h >>> 16), 0x45d9f3b); m = Math.imul(m ^ (m >>> 16), 0x45d9f3b); m = (m ^ (m >>> 16)) >>> 0;
  const pine = (m % 1000) / 1000 < (PINE_SHARE[G.biome] || 0.3);
  const rimA = L.rim;
  ctx.fillStyle = lit('#3e2d1c', det);
  ctx.fillRect(cx - 0.7, cy + r * 0.45, 1.4, r * 0.75 + 1);
  if (pine) {
    const hgt = r * 2.5, w = r * 1.2, base = PINES[h % 3];
    const top = cy - hgt * 0.62;
    for (let i = 0; i < 3; i++) {
      const ay = top + i * hgt * 0.26, by = ay + hgt * 0.46, hw = w * (0.5 + i * 0.25);
      ctx.fillStyle = lit(base, det * 0.85);
      ctx.beginPath(); ctx.moveTo(cx, ay); ctx.lineTo(cx - hw, by); ctx.lineTo(cx + hw, by); ctx.closePath(); ctx.fill();
      if (det > 0.15) {                               // the half that faces the light
        const sd = L.ax >= 0 ? 1 : -1;
        ctx.fillStyle = lit('#5a8a5a', det * 0.75);
        ctx.globalAlpha = 0.35 * det;
        ctx.beginPath(); ctx.moveTo(cx, ay); ctx.lineTo(cx + hw * sd, by); ctx.lineTo(cx + hw * 0.15 * sd, by); ctx.closePath(); ctx.fill();
        ctx.globalAlpha = 1;
      }
      if (snowA > 0.2) {
        ctx.fillStyle = `rgba(235,240,246,${snowA * 0.75})`;
        ctx.beginPath(); ctx.moveTo(cx, ay); ctx.lineTo(cx - hw * 0.45, ay + hgt * 0.2); ctx.lineTo(cx + hw * 0.45, ay + hgt * 0.2); ctx.closePath(); ctx.fill();
      }
      if (rimA > 0.04) {                                // the lit edge of each tier, not one long stick
        const sd = L.ax >= 0 ? 1 : -1;
        ctx.strokeStyle = `rgba(255,190,110,${rimA})`; ctx.lineWidth = 0.6;
        ctx.beginPath(); ctx.moveTo(cx, ay); ctx.lineTo(cx + hw * sd * 0.85, ay + (by - ay) * 0.85); ctx.stroke();
      }
    }
    return;
  }
  const leaf = leafHex(h);
  if (!leaf) {
    // winter: bare limbs — the shape of a tree, and the reader supplies the rest
    ctx.strokeStyle = lit('#4a3a2a', det); ctx.lineWidth = 0.8; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = -Math.PI / 2 + (i - 1.5) * 0.45 + ((h >> (i + 2)) % 3 - 1) * 0.1;
      ctx.moveTo(cx, cy + r * 0.5); ctx.lineTo(cx + Math.cos(a) * r * 1.1, cy + r * 0.3 + Math.sin(a) * r * 1.1);
    }
    ctx.stroke();
    if (snowA > 0.2) { ctx.fillStyle = `rgba(235,240,246,${snowA * 0.5})`; ctx.fillRect(cx - r * 0.6, cy - r * 0.55, r * 1.2, 0.8); }
    if (rimA > 0.04) { ctx.strokeStyle = `rgba(255,190,110,${rimA * 0.8})`; ctx.lineWidth = 0.5; ctx.beginPath(); ctx.moveTo(cx, cy + r * 0.5); ctx.lineTo(cx + L.ax * r, cy - r * 0.6); ctx.stroke(); }
    return;
  }
  // three soft lobes in shadow, one lit lobe leaning toward the flame, one warm rim
  ctx.fillStyle = lit(leaf, det * 0.7);
  ctx.beginPath();
  ctx.arc(cx, cy - r * 0.1, r, 0, 7);
  ctx.arc(cx - r * 0.58, cy + r * 0.28, r * 0.68, 0, 7);
  ctx.arc(cx + r * 0.58, cy + r * 0.24, r * 0.7, 0, 7);
  ctx.fill();
  if (det > 0.12) {
    ctx.globalAlpha = 0.25 + 0.6 * det;
    ctx.fillStyle = lit(leaf, det);
    ctx.beginPath(); ctx.arc(cx + L.ax * r * 0.32, cy - r * 0.15 + L.ay * r * 0.3, r * 0.62, 0, 7); ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (snowA > 0.2) { ctx.fillStyle = `rgba(235,240,246,${snowA * 0.55})`; ctx.beginPath(); ctx.arc(cx, cy - r * 0.2, r * 0.75, Math.PI, 0); ctx.fill(); }
  if (rimA > 0.04) {
    const a0 = Math.atan2(L.ay, L.ax);
    ctx.strokeStyle = `rgba(255,190,110,${rimA})`; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.arc(cx, cy - r * 0.1, r, a0 - 0.8, a0 + 0.8); ctx.stroke();
  }
}

/* from far away a tree is only a shape: batch them by colour, one fill per colour */
function treeLOD(x, y, t, h, L, buckets) {
  const cx = x * TILE + 8, cy = y * TILE + 7;
  const r = (2.2 + (t.amt / 10) * 3.6) * 1.05;
  let m = Math.imul(h ^ (h >>> 16), 0x45d9f3b); m = Math.imul(m ^ (m >>> 16), 0x45d9f3b); m = (m ^ (m >>> 16)) >>> 0;
  const pine = (m % 1000) / 1000 < (PINE_SHARE[G.biome] || 0.3);
  const leaf = pine ? PINES[h % 3] : (leafHex(h) || '#4a3a2a');
  const col = lit(leaf, L.det * 0.8);
  let p = buckets.get(col);
  if (!p) { p = new Path2D(); buckets.set(col, p); }
  if (pine) { p.moveTo(cx, cy - r * 1.6); p.lineTo(cx - r * 1.1, cy + r * 0.9); p.lineTo(cx + r * 1.1, cy + r * 0.9); p.closePath(); }
  else { const rr = leafHex(h) ? r : r * 0.6; p.moveTo(cx + rr, cy); p.arc(cx, cy, rr, 0, Math.PI * 2); }
}

/* ---------- fire, drawn rather than typed ---------- */
function flameTongue(x, y, w, hgt, sway) {
  ctx.beginPath();
  ctx.moveTo(x - w, y);
  ctx.bezierCurveTo(x - w * 1.05, y - hgt * 0.45, x - w * 0.3 + sway * 0.5, y - hgt * 0.7, x + sway, y - hgt);
  ctx.bezierCurveTo(x + w * 0.3 + sway * 0.5, y - hgt * 0.7, x + w * 1.05, y - hgt * 0.45, x + w, y);
  ctx.quadraticCurveTo(x, y + w * 0.5, x - w, y);
  ctx.fill();
}
/* power 0..1 sets the height; seed keeps neighbouring fires out of step */
function drawFlame(x, y, size, power, now, seed) {
  const t = now / 1000 + (seed || 0);
  const hgt = size * (0.55 + 0.6 * power);
  const sway = Math.sin(t * 2.3) * size * 0.12 + Math.sin(t * 5.7) * size * 0.05;
  ctx.fillStyle = 'rgba(200,60,20,0.85)';
  flameTongue(x - size * 0.22, y, size * 0.28, hgt * (0.7 + 0.1 * Math.sin(t * 4.1)), sway - size * 0.08);
  flameTongue(x + size * 0.24, y, size * 0.26, hgt * (0.66 + 0.1 * Math.sin(t * 3.3 + 1)), sway + size * 0.08);
  ctx.fillStyle = 'rgba(240,120,40,0.92)';
  flameTongue(x, y, size * 0.36, hgt * (0.95 + 0.06 * Math.sin(t * 6.1)), sway);
  ctx.fillStyle = 'rgba(255,200,90,0.95)';
  flameTongue(x, y, size * 0.22, hgt * (0.62 + 0.06 * Math.sin(t * 7.3)), sway * 0.7);
  ctx.fillStyle = 'rgba(255,245,200,0.9)';
  flameTongue(x, y, size * 0.1, hgt * 0.32, sway * 0.4);
}
function drawLogs(x, y, size, charred) {
  ctx.lineCap = 'round';
  ctx.strokeStyle = charred ? '#2a2420' : '#4a3422'; ctx.lineWidth = size * 0.18;
  ctx.beginPath(); ctx.moveTo(x - size * 0.5, y + size * 0.12); ctx.lineTo(x + size * 0.45, y - size * 0.06);
  ctx.moveTo(x - size * 0.45, y - size * 0.06); ctx.lineTo(x + size * 0.5, y + size * 0.12); ctx.stroke();
}

/* ---------- atmosphere: mist at the rim, eyes beyond it, the grain of an old print ---------- */
const mistSprite = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(170,180,195,1)'); gr.addColorStop(1, 'rgba(170,180,195,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return c;
})();
const grainPattern = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const g = c.getContext('2d'), img = g.createImageData(96, 96);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() < 0.5 ? 0 : 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = Math.random() * 26;
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(c, 'repeat');
})();
const MIST = Array.from({ length: 22 }, (_, i) => ({ a: i / 22 * Math.PI * 2 + Math.random() * 0.2, d: 0.2 + Math.random() * 2.4, s: 2.2 + Math.random() * 2.6, v: (Math.random() - 0.5) * 0.02, p: Math.random() * 6 }));

/* ---------- the pixel look ----------
   Close in, the whole scene is painted into a buffer at a fraction of the screen's resolution
   and blown up with no smoothing: every pixel a crisp block, a whole number of screen pixels
   wide, like a 16-bit console. Far out it stays smooth so the map remains readable. The camera
   snaps to the pixel grid while painting, so panning never makes the pixels swim. */
const pixelSize = () => settings.pixel && cam.z >= 2 ? Math.min(4, Math.floor(cam.z)) : 1;
let drawBase = 1, pixelMode = false;
function draw() {
  const ps = G ? pixelSize() : 1;
  if (ps <= 1) { pixelMode = false; drawBase = dpr; ctx = screenCtx; drawScene(); return; }
  const cw = canvas.width / dpr, ch = canvas.height / dpr;
  const bw = Math.ceil(cw / ps), bh = Math.ceil(ch / ps);
  if (pixCv.width !== bw || pixCv.height !== bh) { pixCv.width = bw; pixCv.height = bh; }
  const camX = cam.x, camY = cam.y;
  cam.x = Math.round(cam.x / ps) * ps; cam.y = Math.round(cam.y / ps) * ps;
  pixelMode = true; drawBase = 1 / ps; ctx = pixCtx;
  try { drawScene(); }
  finally {
    ctx = screenCtx; cam.x = camX; cam.y = camY;
    screenCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    screenCtx.imageSmoothingEnabled = false;
    screenCtx.drawImage(pixCv, 0, 0, bw, bh, 0, 0, bw * ps, bh * ps);
    screenCtx.imageSmoothingEnabled = true;
  }
}
function drawScene() {
  const cw = canvas.width / dpr, ch = canvas.height / dpr;
  ctx.setTransform(drawBase, 0, 0, drawBase, 0, 0);
  ctx.fillStyle = '#07090d';
  ctx.fillRect(0, 0, cw, ch);
  if (!G) return;

  const R = lightAnim;
  const sB = seasonBlend();
  const now = performance.now();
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
  // the painted ground, in a single stroke
  {
    const sx = x0 * TILE, sy = y0 * TILE, sw = (x1 - x0) * TILE, sh = (y1 - y0) * TILE;
    if (sw > 0 && sh > 0) {
      ctx.drawImage(groundCv, sx * GS, sy * GS, sw * GS, sh * GS, sx, sy, sw, sh);
      ensureTrails(groundPalette());
      ctx.drawImage(trailCv, sx * GS, sy * GS, sw * GS, sh * GS, sx, sy, sw, sh);
    }
  }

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
    // the ground under a brazier still standing is always seen, lit or cold
    for (const t of TORCHES) if (t.x === x && t.y === y) return true;
    return false;
  };
  // scouted ground is seen without light: shapes only, in ink
  const inkL = () => { _la.k = 0; _la.det = 0; _la.rim = 0; _la.ax = 0; _la.ay = -1; _la.sx = artSun[0] * 0.5; _la.sy = 0.3; return _la; };

  // who is touching what right now — the world reacts to hands on it
  const activeTiles = new Set(), busyCrews = new Set();
  for (const v of G.villagers) {
    if (v.state !== 'work' || v.job == null) continue;
    const b = byId(v.job);
    if (!b) continue;
    busyCrews.add(b.id);
    if (b.tx != null && GATHER_KINDS[b.type]) activeTiles.add(b.tx);
  }
  // lookouts and scouts grant grey, lightless sight
  const visSrcs = visionSources();
  const seenTiles = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const tileLit = litDraw(x, y);
    if (!tileLit && !(visSrcs.length && isScouted(x + 0.5, y + 0.5, visSrcs))) continue;
    seenTiles.push(x, y, tileLit ? 1 : 0);
  }
  // from far out, detail is spent where the eye can find it: trees become batched shapes
  const lod = cam.z < 1.4;
  const farShadows = lod ? new Path2D() : null;
  // first pass: every upright thing throws its shadow before anything stands on it
  for (let i = 0; i < seenTiles.length; i += 3) {
    const x = seenTiles[i], y = seenTiles[i + 1], t = tile(x, y);
    let r = 0;
    if (t.t === 'tree' && t.amt > 0) r = 2.4 + t.amt / 10 * 3.4;
    else if (t.t === 'ancient') r = 6;
    else if (t.t === 'berry') r = 3.2;
    else if (t.t === 'stone' || t.t === 'ruin' || LANDMARK_TILES.has(t.t)) r = 5;
    if (!r) continue;
    const L = seenTiles[i + 2] ? lightAt(x + 0.5, y + 0.5) : inkL();
    if (lod) { const sx = x * TILE + 8 + L.sx * r * 0.9, sy = y * TILE + 9 + r * 0.45 + L.sy * r * 0.6; farShadows.moveTo(sx + r, sy); farShadows.ellipse(sx, sy, r, r * 0.42, 0, 0, Math.PI * 2); }
    else castShadow(x * TILE + 8, y * TILE + 9 + r * 0.45, r, r * 0.42, L);
  }
  if (lod) { ctx.fillStyle = 'rgba(4,6,9,0.2)'; ctx.fill(farShadows); }
  const farTrees = lod ? new Map() : null;

  for (let i = 0; i < seenTiles.length; i += 3) {
    const x = seenTiles[i], y = seenTiles[i + 1];
    const t = tile(x, y);
    const px = x * TILE, py = y * TILE;
    const h = tHash(x, y);
    const L = seenTiles[i + 2] ? lightAt(x + 0.5, y + 0.5) : inkL();
    const jx = ((h >> 3) % 3) - 1, jy = ((h >> 5) % 3) - 1;
    const shake = activeTiles.has(idx(x, y)) ? Math.sin(now / 55 + x * 3) * 0.7 : 0;
    if (t.t === 'tree' && t.amt > 0) {
      if (lod) treeLOD(x, y, t, h, L, farTrees);
      else drawTree(x, y, t, h, L, shake, snowA, now);
    } else if (t.t === 'ancient') {
      // an old giant, dark as the wood around it — but lit from inside, so it is never only ink
      const cx = px + 8, cy = py + 6, pulse = 0.5 + 0.5 * Math.sin(now / 900 + x);
      ctx.fillStyle = `rgba(110,240,200,${0.04 + 0.05 * pulse})`;
      ctx.beginPath(); ctx.arc(cx, cy + 1, 8, 0, 7); ctx.fill();
      ctx.fillStyle = lit('#3e2d1c', L.det); ctx.fillRect(cx - 1.2, cy + 3, 2.4, 6);
      ctx.fillStyle = lit('#24463c', 0.25 + L.det * 0.6);
      ctx.beginPath(); ctx.arc(cx, cy - 0.5, 5.8, 0, 7); ctx.arc(cx - 3.6, cy + 2, 4, 0, 7); ctx.arc(cx + 3.6, cy + 1.8, 4.2, 0, 7); ctx.fill();
      ctx.fillStyle = `rgba(160,255,225,${0.5 + 0.4 * pulse})`;
      for (let k = 0; k < 5; k++) { const hh = h >> (k * 3); ctx.beginPath(); ctx.arc(cx - 4 + (hh % 9), cy - 3 + ((hh >> 2) % 7), 0.55 + (k === 0 ? 0.5 : 0), 0, 7); ctx.fill(); }
      if (L.rim > 0.04) { const a0 = Math.atan2(L.ay, L.ax); ctx.strokeStyle = `rgba(255,190,110,${L.rim})`; ctx.lineWidth = 0.8; ctx.beginPath(); ctx.arc(cx, cy - 0.5, 5.8, a0 - 0.8, a0 + 0.8); ctx.stroke(); }
    } else if (t.t === 'berry') {
      const cx = px + 8 + jx + shake, cy = py + 9 + jy, rr = 3.2 + (h % 3) * 0.5;
      ctx.fillStyle = lit(['#3a5c2e', '#34532a', '#406432'][h % 3], L.det * 0.8);
      ctx.beginPath(); ctx.arc(cx, cy, rr, 0, 7); ctx.arc(cx - rr * 0.6, cy + 0.8, rr * 0.7, 0, 7); ctx.arc(cx + rr * 0.6, cy + 0.6, rr * 0.7, 0, 7); ctx.fill();
      if (L.det > 0.25 && !winter) {             // the berries are a detail: only good light (and a living season) shows them
        ctx.fillStyle = t.amt > 1 ? lit('#c2455a', L.det) : lit('#5b4248', L.det);
        ctx.beginPath();
        ctx.arc(px + 6 + jx, py + 8 + jy, 1.1, 0, 7); ctx.arc(px + 10 + jx, py + 7.5 + jy, 1.1, 0, 7); ctx.arc(px + 8.5 + jx, py + 10.5 + jy, 1.1, 0, 7);
        ctx.fill();
      }
      if (L.rim > 0.04) { const a0 = Math.atan2(L.ay, L.ax); ctx.strokeStyle = `rgba(255,190,110,${L.rim * 0.8})`; ctx.lineWidth = 0.6; ctx.beginPath(); ctx.arc(cx, cy, rr, a0 - 0.7, a0 + 0.7); ctx.stroke(); }
    } else if (t.t === 'stone') {
      const v = h % 3;
      const pts = [
        [[3, 12], [6, 5], [10, 8], [13, 4], [14, 12]],
        [[2, 13], [5, 6], [9, 9], [14, 7], [13, 13]],
        [[4, 12], [5, 7], [8, 3], [12, 7], [12, 12]],
      ][v];
      ctx.fillStyle = lit(['#5d646e', '#565d66', '#646b75'][v], L.det * 0.85);
      ctx.beginPath(); ctx.moveTo(px + pts[0][0], py + pts[0][1]);
      for (const [qx, qy] of pts.slice(1)) ctx.lineTo(px + qx, py + qy);
      ctx.closePath(); ctx.fill();
      // the face that turns to the light
      if (L.det > 0.1) {
        ctx.fillStyle = `rgba(255,236,200,${0.1 + 0.2 * L.det})`;
        const mid = pts[2];
        ctx.beginPath(); ctx.moveTo(px + mid[0], py + mid[1]);
        const side = L.ax >= 0 ? pts.slice(2) : pts.slice(0, 3).reverse();
        for (const [qx, qy] of side) ctx.lineTo(px + qx, py + qy);
        ctx.closePath(); ctx.fill();
      }
      ctx.strokeStyle = `rgba(10,12,16,${0.25 + 0.2 * L.det})`; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(px + pts[1][0] + 1, py + pts[1][1] + 2); ctx.lineTo(px + pts[2][0], py + pts[2][1] + 3); ctx.stroke();
    } else if (t.t === 'ruin') {
      ctx.fillStyle = '#8c8798';
      ctx.fillRect(px + 4, py + 5, 2.5, 8); ctx.fillRect(px + 10, py + 5, 2.5, 8); ctx.fillRect(px + 3, py + 4, 10.5, 2);
      ctx.fillStyle = `rgba(240,168,67,${0.25 + 0.15 * Math.sin(now / 500 + x * 3)})`;
      ctx.fillRect(px + 7.3, py + 8, 2, 2);
    } else if (t.t === 'water') {
      if (winter) {
        ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 0.7;
        ctx.beginPath(); ctx.moveTo(px + 3, py + 4 + (h % 4)); ctx.lineTo(px + 12, py + 10 - (h % 4)); ctx.stroke();
      } else {
        // at night the fire lies across the water in broken warm strokes
        if (L.k > 0.08 && artNight > 0.25) {
          ctx.fillStyle = `rgba(255,170,80,${0.32 * L.k * artNight})`;
          const wv = Math.sin(now / 420 + x * 1.3 + y);
          ctx.fillRect(px + 3 + wv * 1.5, py + 5, 6 - Math.abs(wv) * 2, 0.8);
          ctx.fillRect(px + 6 - wv, py + 10, 4 + wv, 0.7);
        }
        // the water breathes, barely
        ctx.fillStyle = 'rgba(255,255,255,0.035)';
        ctx.fillRect(px + 3 + Math.sin(now / 1600 + x * 0.7 + y) * 1.2, py + 5 + (h % 5), 5, 1);
        if (t.fish && t.amt > 3) {
          // a quiet ring now and then; nothing showy
          const ph2 = ((now / 2800) + (h % 9) / 9) % 1;
          if (ph2 < 0.3) {
            ctx.strokeStyle = `rgba(220,240,255,${0.16 * (1 - ph2 / 0.3)})`;
            ctx.lineWidth = 0.7;
            ctx.beginPath(); ctx.arc(px + 8 + jx, py + 8 + jy, 1.5 + ph2 * 8, 0, 7); ctx.stroke();
          }
          if (ph2 > 0.74 && ph2 < 0.78) {
            ctx.strokeStyle = 'rgba(200,220,235,0.45)'; ctx.lineWidth = 0.9;
            ctx.beginPath(); ctx.arc(px + 8 + jx, py + 6 + jy, 2.2, Math.PI * 1.2, Math.PI * 1.8); ctx.stroke();
          }
        }
        // a line being worked stirs the surface
        if (activeTiles.has(idx(x, y))) {
          const ph3 = (now / 900) % 1;
          ctx.strokeStyle = `rgba(220,240,255,${0.3 * (1 - ph3)})`;
          ctx.lineWidth = 0.8;
          ctx.beginPath(); ctx.arc(px + 8, py + 8, 1 + ph3 * 6, 0, 7); ctx.stroke();
        }
      }
    } else if (t.t === 'road') {
      // cracked black stone, too straight for nature
      ctx.strokeStyle = 'rgba(20,20,24,0.5)'; ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.moveTo(px + 2 + (h % 4), py + 3); ctx.lineTo(px + 8 + (h % 5), py + 13); ctx.stroke();
      ctx.fillStyle = 'rgba(150,180,90,0.18)';
      ctx.fillRect(px + (h % 12), py + ((h >> 4) % 12), 2, 2);          // moss reclaiming it
      ctx.strokeStyle = 'rgba(200,190,120,0.12)';
      ctx.beginPath(); ctx.moveTo(px, py + 8); ctx.lineTo(px + 4, py + 8); ctx.stroke();   // a ghost of lane paint
    } else if (t.t === 'pylon') {
      ctx.strokeStyle = '#6e4a38'; ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(px + 4, py + 14); ctx.lineTo(px + 8, py - 6); ctx.lineTo(px + 12, py + 14);
      ctx.moveTo(px + 5.2, py + 8); ctx.lineTo(px + 10.8, py + 8);
      ctx.moveTo(px + 6, py + 2); ctx.lineTo(px + 10, py + 2);
      ctx.moveTo(px + 5, py - 3); ctx.lineTo(px + 11, py - 3);
      ctx.stroke();
      ctx.fillStyle = 'rgba(110,74,56,0.6)';
      ctx.fillRect(px + 3, py - 4, 2, 1.4); ctx.fillRect(px + 11, py - 4, 2, 1.4);
    } else if (t.t === 'derrick') {
      ctx.fillStyle = 'rgba(15,12,10,0.5)';
      ctx.beginPath(); ctx.ellipse(px + 8, py + 12, 6, 2.5, 0, 0, 7); ctx.fill();   // the old stain
      ctx.strokeStyle = '#7a5240'; ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px + 4, py + 13); ctx.lineTo(px + 8, py - 2); ctx.lineTo(px + 12, py + 13);
      ctx.moveTo(px + 5.5, py + 7); ctx.lineTo(px + 10.5, py + 7);
      ctx.stroke();
      if (t.amt > 0) {
        ctx.fillStyle = `rgba(255,140,60,${0.25 + 0.15 * Math.sin(now / 700 + h)})`;
        ctx.fillRect(px + 6.8, py + 10, 2.4, 2.4);                       // still warm underneath
      }
    } else if (t.t === 'hulk') {
      ctx.fillStyle = '#6e4a38';
      ctx.beginPath(); ctx.roundRect(px + 2, py + 6, 12, 7, 2); ctx.fill();
      ctx.fillStyle = '#5a3c2e';
      ctx.beginPath(); ctx.roundRect(px + 4, py + 3, 8, 5, 2); ctx.fill();
      ctx.fillStyle = '#1c1c22';
      ctx.fillRect(px + 5, py + 4.5, 2.4, 2.4); ctx.fillRect(px + 8.6, py + 4.5, 2.4, 2.4);   // dark windows
      ctx.fillStyle = '#2a2a30';
      ctx.beginPath(); ctx.arc(px + 4.5, py + 13, 1.6, 0, 7); ctx.arc(px + 11.5, py + 13, 1.6, 0, 7); ctx.fill();
    } else if (t.t === 'mast') {
      // a needle of steel on guy-wires, with one red light that still blinks
      ctx.strokeStyle = 'rgba(140,150,160,0.35)'; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(px + 8, py - 10); ctx.lineTo(px + 1, py + 14); ctx.moveTo(px + 8, py - 10); ctx.lineTo(px + 15, py + 14); ctx.stroke();
      ctx.strokeStyle = '#7d868e'; ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.moveTo(px + 8, py + 15); ctx.lineTo(px + 8, py - 12); ctx.stroke();
      ctx.lineWidth = 0.6;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(px + 6.4, py + 11 - i * 6); ctx.lineTo(px + 9.6, py + 11 - i * 6); ctx.stroke(); }
      if ((now / 1400 + (h % 7) / 7) % 1 < 0.12) {
        ctx.fillStyle = 'rgba(255,60,50,0.95)';
        ctx.beginPath(); ctx.arc(px + 8, py - 12.5, 1.1, 0, 7); ctx.fill();
      }
      if (G.flags.mastAwake) {              // the listener's stool and lantern at its foot
        ctx.fillStyle = 'rgba(255,200,100,0.6)'; ctx.beginPath(); ctx.arc(px + 11.5, py + 12.5, 1.3, 0, 7); ctx.fill();
      }
    } else if (t.t === 'coldhearth') {
      // a ring of blackened stones around old moss, a lidded clay pot
      ctx.fillStyle = 'rgba(70,90,50,0.6)';
      ctx.beginPath(); ctx.arc(px + 8, py + 9, 3.6, 0, 7); ctx.fill();
      ctx.fillStyle = '#4a4640';
      for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; ctx.fillRect(px + 8 + Math.cos(a) * 5.4 - 1.2, py + 9 + Math.sin(a) * 4.4 - 1, 2.4, 2); }
      ctx.fillStyle = '#7a5038'; ctx.beginPath(); ctx.ellipse(px + 13.5, py + 3.5, 1.8, 2.2, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#5d3c2a'; ctx.fillRect(px + 12, py + 1, 3, 1);
      // something under the moss, very faintly, still warm
      ctx.fillStyle = `rgba(255,120,50,${0.08 + 0.07 * Math.sin(now / 1100 + h)})`;
      ctx.beginPath(); ctx.arc(px + 8, py + 9, 2, 0, 7); ctx.fill();
    } else if (t.t === 'vault') {
      // a steel door set flat into the hillside
      ctx.fillStyle = '#3c4048';
      ctx.beginPath(); ctx.moveTo(px, py + 15); ctx.quadraticCurveTo(px + 8, py - 2, px + 16, py + 15); ctx.fill();
      ctx.fillStyle = '#6a7078'; ctx.fillRect(px + 4.5, py + 6, 7, 9);
      ctx.strokeStyle = '#4a5058'; ctx.lineWidth = 0.7; ctx.strokeRect(px + 4.5, py + 6, 7, 9);
      ctx.beginPath(); ctx.arc(px + 8, py + 10.5, 1.8, 0, 7); ctx.stroke();      // the crest
      if (t.amt > 0) { ctx.fillStyle = `rgba(255,140,60,${0.18 + 0.1 * Math.sin(now / 800 + h)})`; ctx.fillRect(px + 4.5, py + 14.2, 7, 0.8); }
    } else if (t.t === 'statue') {
      // a figure in a long coat pointing at nothing; the face is gone
      ctx.fillStyle = '#5a5e5a';
      ctx.fillRect(px + 3.5, py + 12, 9, 3);                                      // plinth
      ctx.beginPath(); ctx.moveTo(px + 5.5, py + 12); ctx.lineTo(px + 6.5, py + 1); ctx.lineTo(px + 9.5, py + 1); ctx.lineTo(px + 10.5, py + 12); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(px + 8, py - 1, 2, 0, 7); ctx.fill();
      ctx.strokeStyle = '#5a5e5a'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(px + 9, py + 3); ctx.lineTo(px + 14.5, py - 3); ctx.stroke();
      ctx.fillStyle = 'rgba(30,30,30,0.5)'; ctx.fillRect(px + 7, py - 2, 2, 1.8);   // the chiselled scar
      if (G.flags.statueAwake) { ctx.fillStyle = 'rgba(200,190,150,0.5)'; ctx.fillRect(px + 4.5, py + 13.2, 1, 1); ctx.fillRect(px + 10.5, py + 13.4, 1, 1); }
    }
  }

  if (lod) for (const [col, p] of farTrees) { ctx.fillStyle = col; ctx.fill(p); }

  // light edge rings
  ctx.strokeStyle = 'rgba(240,170,80,0.12)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc((HX + 0.5) * TILE, (HY + 0.5) * TILE, (R + 0.45) * TILE, 0, 7);
  ctx.stroke();
  for (const t of TORCHES) {
    const tr = torchAnim.get(t.id) || 0;
    if (tr <= 0.05) continue;
    ctx.strokeStyle = 'rgba(240,170,80,0.12)';         // the same rim the Hearth wears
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

  // the lived-in furniture of the courtyards, and the benches round the fire
  for (const p of courtyardProps) if (litDraw(p.x, p.y)) drawProp(p, lightAt(p.x + 0.5, p.y + 0.5), now);
  drawFireCircle(now);

  // every building throws its shadow before any of them is raised on the page
  for (const b of G.builds) {
    if (!litDraw(b.x, b.y) || b.type === 'palisade') continue;
    const L = lightAt(b.x + 0.5, b.y + 0.5);
    castShadow(b.x * TILE + 8, b.y * TILE + 13, b.built && !b.ruined ? 6.5 : 5, 2.4, L, 0.32);
  }
  // buildings
  for (const b of G.builds) {
    if (!litDraw(b.x, b.y)) continue;
    const def = BUILDS[b.type];
    const px = b.x * TILE, py = b.y * TILE;
    if (b.ruined) {
      // a smoulder of beams — for a few days, anyway
      const cool = clamp((G.day - b.ruinedAt) / 4, 0, 1);
      ctx.fillStyle = '#26221e';
      ctx.beginPath(); ctx.ellipse(px + 8, py + 10, 6.5, 4, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#3a322a';
      ctx.fillRect(px + 3, py + 7, 5, 2); ctx.fillRect(px + 8, py + 9, 6, 1.8);
      ctx.save(); ctx.translate(px + 11, py + 6); ctx.rotate(0.6); ctx.fillRect(0, 0, 5, 1.6); ctx.restore();
      if (cool < 0.8) {
        for (let i = 0; i < 3; i++) {
          const eh = tHash(b.x + i, b.y);
          ctx.fillStyle = `rgba(255,${120 + (eh % 60)},50,${(1 - cool) * (0.4 + 0.3 * Math.sin(now / 300 + i * 2))})`;
          ctx.fillRect(px + 4 + (eh % 8), py + 8 + ((eh >> 3) % 4), 1.4, 1.4);
        }
        if (Math.random() < 0.02) smokes.push({ x: b.x + 0.3 + Math.random() * 0.4, y: b.y + 0.4, life: 0.8 });
      }
      if (selected && selected.kind === 'build' && selected.id === b.id) {
        ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1.5;
        ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);
      }
      continue;
    }
    const age = G.day - (b.bornAt || 0);
    const popScale = b.built && age < 0.15 ? 0.7 + (age / 0.15) * 0.3 : 1;
    ctx.save();
    if (popScale < 1) { ctx.translate(px + 8, py + 8); ctx.scale(popScale, popScale); ctx.translate(-px - 8, -py - 8); }
    if (!b.built && busyCrews.has(b.id)) {
      // hammers shake the scaffold
      ctx.translate(Math.sin(now / 45 + b.id) * 0.5, Math.cos(now / 60 + b.id) * 0.3);
    }
    if (!b.built) {
      ctx.strokeStyle = 'rgba(200,180,140,0.6)'; ctx.lineWidth = 1;
      ctx.strokeRect(px + 2, py + 2, TILE - 4, TILE - 4);
      ctx.beginPath(); ctx.moveTo(px + 2, py + 2); ctx.lineTo(px + 14, py + 14);
      ctx.moveTo(px + 14, py + 2); ctx.lineTo(px + 2, py + 14); ctx.stroke();
      const pr = clamp((b.progress || 0) / def.work, 0, 1);
      ctx.fillStyle = '#2a2317'; ctx.fillRect(px + 2, py + 13, 12, 2);
      ctx.fillStyle = '#f0a843'; ctx.fillRect(px + 2, py + 13, 12 * pr, 2);
      if (b.rush) { ctx.fillStyle = '#ffd87a'; ctx.font = '7px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('!', px + 13, py + 5); }
    } else if (b.type === 'palisade') {
      ctx.fillStyle = '#5a4628';
      for (let i = 0; i < 3; i++) ctx.fillRect(px + 2.5 + i * 4.5, py + 3, 3, 11);
      ctx.fillStyle = '#7a6038';
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(px + 2.5 + i * 4.5, py + 3); ctx.lineTo(px + 4 + i * 4.5, py); ctx.lineTo(px + 5.5 + i * 4.5, py + 3); ctx.fill(); }
    } else if (b.type === 'torch') {
      if (b.eternal) {
        // the keepers' ring of stones, around a fire no one lit
        ctx.fillStyle = '#4a4640';
        for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; ctx.fillRect(px + 8 + Math.cos(a) * 5.6 - 1.2, py + 10 + Math.sin(a) * 3.6 - 1, 2.4, 2); }
      }
      // an iron bowl on three legs; the fire in it is the Hearth's, in miniature
      const tf = b.fuel || 0;
      ctx.strokeStyle = '#2e2a26'; ctx.lineWidth = 1; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(px + 8, py + 7); ctx.lineTo(px + 5, py + 14); ctx.moveTo(px + 8, py + 7); ctx.lineTo(px + 11, py + 14); ctx.moveTo(px + 8, py + 7); ctx.lineTo(px + 8, py + 14.5); ctx.stroke();
      ctx.fillStyle = '#3a3430';
      ctx.beginPath(); ctx.moveTo(px + 3.6, py + 6); ctx.quadraticCurveTo(px + 8, py + 10.5, px + 12.4, py + 6); ctx.closePath(); ctx.fill();
      if (tf > 0) {
        const power = 0.25 + 0.75 * Math.min(1, tf / 24);
        const rad = 9 * power * (1 + Math.sin(now / 130 + b.id) * 0.08) + 3;
        const bg2 = ctx.createRadialGradient(px + 8, py + 4, 0.5, px + 8, py + 4, rad);
        bg2.addColorStop(0, `rgba(255,210,120,${0.7 * power})`);
        bg2.addColorStop(0.4, `rgba(240,140,50,${0.35 * power})`);
        bg2.addColorStop(1, 'rgba(240,140,50,0)');
        ctx.fillStyle = bg2;
        ctx.beginPath(); ctx.arc(px + 8, py + 4, rad, 0, 7); ctx.fill();
        ctx.fillStyle = 'rgba(255,190,90,0.95)';                  // the bowl's lip, lit from within
        ctx.fillRect(px + 4, py + 5.6, 8.4, 0.8);
        drawFlame(px + 8, py + 6.2, 5.2, Math.min(1, tf / 24), now, b.id * 1.7);
      } else {
        // cold and dark — a dead brazier is a promise broken
        ctx.fillStyle = '#4a4644'; ctx.fillRect(px + 4.6, py + 5.4, 6.8, 1);
        ctx.strokeStyle = 'rgba(160,160,165,0.3)'; ctx.lineWidth = 0.6;
        ctx.beginPath(); ctx.moveTo(px + 8, py + 5); ctx.quadraticCurveTo(px + 9.5 + Math.sin(now / 600) , py + 1, px + 8, py - 3); ctx.stroke();
      }
    } else {
      drawBuildingArt(b, now);
    }
    if (b.halt) { ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(px + 1, py + 1, TILE - 2, TILE - 2); }
    ctx.restore();
    if (cam.z > 0.85) {
      let icon = null;
      if (!b.built) icon = '🔨';
      else if (b.halt) icon = '🚫';
      else if (b.type === 'farm' && b.phase === 'harvest') icon = '🌾';
      else if (b.type === 'torch' && net && !net.reach.has(b.id)) icon = '⛓️';
      else if (slotsOf(b) && workplaceViable(b) && !G.villagers.some(v => v.job === b.id) && (b.maxCrew == null || b.maxCrew > 0)) icon = '❗';
      else if (GATHER_KINDS[b.type] && !workplaceViable(b)) icon = '💤';
      if (icon) {
        ctx.font = '7px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(10,12,18,0.7)';
        ctx.beginPath(); ctx.arc(px + 8, py - 4, 4.4, 0, 7); ctx.fill();
        ctx.fillText(icon, px + 8, py - 3.6);
      }
    }
    if (selected && selected.kind === 'build' && selected.id === b.id) {
      ctx.strokeStyle = '#f0a843'; ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);
      if (GATHER_KINDS[b.type] || b.type === 'hunter') {
        const [fx, fy] = focusPos(b);
        ctx.strokeStyle = 'rgba(240,168,67,0.4)'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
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

  // trader wagon
  if (G.trader.state !== 'away') {
    const px = G.trader.x * TILE - 8, py = G.trader.y * TILE - 7;
    ctx.fillStyle = '#6e4f30';
    ctx.fillRect(px, py + 4, 16, 8);
    ctx.fillStyle = '#c9b48a';
    ctx.beginPath(); ctx.arc(px + 8, py + 4, 8, Math.PI, 0); ctx.fill();
    ctx.fillStyle = '#2c2017';
    const wob = G.trader.state === 'here' ? 0 : Math.sin(now / 120) * 0.6;
    ctx.beginPath(); ctx.arc(px + 4, py + 13 + wob, 2.6, 0, 7); ctx.arc(px + 12, py + 13 - wob, 2.6, 0, 7); ctx.fill();
    ctx.fillStyle = `rgba(255,200,100,${0.7 + Math.sin(now / 300) * 0.2})`;
    ctx.beginPath(); ctx.arc(px + 16.5, py + 5, 1.6, 0, 7); ctx.fill();
  }

  for (const v of G.villagers) {
    if (v.state === 'sleep' && v.home != null) continue;
    drawVillager(v, now);
  }

  for (const m of G.monsters) {
    // visible in light or under a lookout's gaze — never in the blind dark
    if (!litDraw(Math.floor(m.x), Math.floor(m.y)) && !(visSrcs.length && isScouted(m.x, m.y, visSrcs))) continue;
    const px = m.x * TILE, py = m.y * TILE;
    const def = MONSTER_TYPES[m.type] || MONSTER_TYPES.skitter;
    const wob = Math.sin(now / (m.type === 'hulk' ? 500 : m.type === 'breaker' ? 160 : 250) + m.x * 5) * 0.8;
    const sz = m.type === 'hulk' ? [7.5, 5.2] : m.type === 'breaker' ? [5, 3.4] : [4, 2.8];
    ctx.fillStyle = m.type === 'hulk' ? 'rgba(28,18,34,0.92)' : m.type === 'breaker' ? 'rgba(35,15,30,0.85)' : 'rgba(20,12,28,0.8)';
    ctx.beginPath(); ctx.ellipse(px + wob * 0.3, py, sz[0] + wob * 0.4, sz[1], 0, 0, 7); ctx.fill();
    if (m.type === 'breaker') {
      // spined, like something built for breaking
      ctx.strokeStyle = 'rgba(60,30,50,0.9)'; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px - 2, py - 3); ctx.lineTo(px - 2.6, py - 5);
      ctx.moveTo(px + 1, py - 3.2); ctx.lineTo(px + 1.4, py - 5.4);
      ctx.stroke();
    }
    if (m.type === 'hulk') {
      ctx.fillStyle = 'rgba(28,18,34,0.92)';
      ctx.beginPath(); ctx.arc(px + sz[0] * 0.7, py - sz[1] * 0.6, 2.6, 0, 7); ctx.fill();   // a head, of sorts
    }
    if (Math.sin(now / 300 + m.x * 7) > -0.7) {
      ctx.fillStyle = m.type === 'hulk' ? '#ff3018' : m.type === 'breaker' ? '#ff5a30' : '#e04040';
      const ey = m.type === 'hulk' ? py - 3.2 : py - 1.5;
      ctx.fillRect(px - 2.2, ey, 1.5, 1.5);
      ctx.fillRect(px + 0.8, ey, 1.5, 1.5);
    }
    // the light eats at them, visibly
    if (m.burning) {
      ctx.strokeStyle = `rgba(255,220,140,${0.35 + 0.25 * Math.sin(now / 70)})`;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.ellipse(px, py, sz[0] + 1.5, sz[1] + 1.2, 0, 0, 7); ctx.stroke();
    }
    if (m.hitFlash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${m.hitFlash * 4})`;
      ctx.beginPath(); ctx.ellipse(px, py, sz[0], sz[1], 0, 0, 7); ctx.fill();
    }
    // wounds, shown plainly
    if (m.hp < def.hp) {
      for (let i = 0; i < def.hp; i++) {
        ctx.fillStyle = i < Math.ceil(m.hp) ? '#e04040' : 'rgba(80,40,40,0.6)';
        ctx.fillRect(px - def.hp + i * 2.2, py - sz[1] - 4, 1.6, 1.6);
      }
    }
    // what it stole, slung under it
    if (m.loot) {
      ctx.fillStyle = m.loot.kind === 'food' ? '#c2a85a' : '#8a6a3a';
      ctx.fillRect(px - 1.4, py + sz[1] - 1, 3, 2.2);
    }
  }
  // arrows and blows
  for (const f of FX) {
    if (f.kind === 'arrow') {
      const t2 = Math.min(1, f.t);
      ctx.strokeStyle = `rgba(220,210,180,${1 - Math.max(0, f.t - 1) * 2.5})`;
      ctx.lineWidth = 0.6;
      const ax = lerp(f.x1, f.x2, t2) * TILE, ay = lerp(f.y1, f.y2, t2) * TILE;
      ctx.beginPath(); ctx.moveTo(ax - (f.x2 - f.x1) * 2, ay - (f.y2 - f.y1) * 2); ctx.lineTo(ax, ay); ctx.stroke();
    } else if (f.kind === 'hit') {
      ctx.strokeStyle = `rgba(255,200,120,${1 - f.t / 1.4})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(f.x * TILE, f.y * TILE, 2 + f.t * 5, 0, 7); ctx.stroke();
    }
  }

  // small game and arrows
  for (const c of critters) {
    if (!litDraw(Math.floor(c.x), Math.floor(c.y))) continue;
    const hopUp = Math.max(0, Math.sin(c.hop)) * 1.4;
    const cx2 = c.x * TILE, cy2 = c.y * TILE - hopUp;
    ctx.fillStyle = '#8a7456';
    ctx.beginPath(); ctx.ellipse(cx2, cy2, 1.5, 1.1, 0, 0, 7); ctx.fill();
    ctx.fillRect(cx2 - Math.cos(c.a) * 1.4 - 0.3, cy2 - 1.8, 0.7, 1.3);
  }
  for (const a of arrows) {
    const t = Math.min(1, a.t);
    ctx.strokeStyle = `rgba(220,210,180,${1 - Math.max(0, a.t - 1) * 3})`;
    ctx.lineWidth = 0.6;
    const ax = lerp(a.x1, a.x2, t) * TILE, ay = lerp(a.y1, a.y2, t) * TILE;
    ctx.beginPath(); ctx.moveTo(ax - (a.x2 - a.x1) * 2, ay - (a.y2 - a.y1) * 2); ctx.lineTo(ax, ay); ctx.stroke();
  }

  for (const sm of smokes) {
    ctx.fillStyle = `rgba(180,180,180,${sm.life * 0.25})`;
    ctx.beginPath(); ctx.arc(sm.x * TILE, sm.y * TILE, (1 - sm.life) * 3 + 1, 0, 7); ctx.fill();
  }
  for (const sp of sparks) {
    ctx.fillStyle = `rgba(255,${160 + Math.floor(sp.life * 60)},60,${sp.life * 0.8})`;
    ctx.fillRect(sp.x * TILE, sp.y * TILE, 1.2, 1.2);
  }
  for (const c of chips) {
    ctx.fillStyle = `rgba(170,178,188,${c.life * 1.4})`;
    ctx.fillRect(c.x * TILE, c.y * TILE, 1.3, 1.3);
  }
  if (G.pet) drawPet(G.pet, now);

  // the Hearth — its blaze IS the gauge
  {
    const px = (HX + 0.5) * TILE, py = (HY + 0.5) * TILE;
    drawHearthStructure(px, py, now);
    const fl = 1 + Math.sin(now / 130) * 0.08 + Math.sin(now / 47) * 0.04;
    const power = G.fire.lit ? (0.25 + 0.75 * G.fire.fuel / FUEL_MAX) : 0.1;
    const rad = (8 + G.hearth.level * 1.2) * fl * power + 4;
    const g = ctx.createRadialGradient(px, py, 1, px, py, rad);
    const gold = G.won ? '255,240,180' : '255,210,120';
    g.addColorStop(0, `rgba(${gold},${0.9 * Math.max(power, 0.2)})`);
    g.addColorStop(0.4, `rgba(240,140,50,${0.45 * Math.max(power, 0.2)})`);
    g.addColorStop(1, 'rgba(240,140,50,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(px, py, rad, 0, 7); ctx.fill();
    // a ring of hearthstones, the logs, and the fire itself — its height is the fuel gauge
    const size = 7 + G.hearth.level * 0.45;
    const nStones = Math.min(16, 8 + G.hearth.level), ringR = size * (0.78 + Math.min(0.5, (G.hearth.level - 1) * 0.06));
    for (let i = 0; i < nStones; i++) {
      const a = i / nStones * Math.PI * 2, sx = px + Math.cos(a) * ringR, sy = py + 2.5 + Math.sin(a) * ringR * 0.52;
      ctx.fillStyle = '#3a3632';
      ctx.beginPath(); ctx.ellipse(sx, sy, 1.8, 1.25, 0, 0, 7); ctx.fill();
      if (G.fire.lit) {                                                // each stone's lip that faces the flame
        ctx.fillStyle = `rgba(255,170,80,${0.25 + 0.3 * G.fire.fuel / FUEL_MAX})`;
        ctx.beginPath(); ctx.ellipse(sx - Math.cos(a) * 0.6, sy - Math.sin(a) * 0.4, 1.1, 0.5, 0, 0, 7); ctx.fill();
      }
    }
    drawLogs(px, py + 2, size, !G.fire.lit);
    if (G.fire.lit) {
      ctx.fillStyle = `rgba(255,120,40,${0.5 + 0.3 * Math.sin(now / 140)})`;   // the coal bed
      ctx.beginPath(); ctx.ellipse(px, py + 2.4, size * 0.42, size * 0.16, 0, 0, 7); ctx.fill();
      drawFlame(px, py + 2.4, size * (G.won ? 1.15 : 1), G.fire.fuel / FUEL_MAX, now, 0);
    } else {
      // cold: grey ash, and a single thread of smoke that will not commit to a direction
      ctx.fillStyle = '#4a4644'; ctx.beginPath(); ctx.ellipse(px, py + 2.4, size * 0.4, size * 0.15, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = 'rgba(170,170,170,0.35)'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(px, py + 1);
      for (let k = 1; k <= 6; k++) ctx.lineTo(px + Math.sin(now / 700 + k) * 1.6, py + 1 - k * 2.4);
      ctx.stroke();
    }
  }

  if (pulse && now < pulse.until) {
    const t = 1 - (pulse.until - now) / 1600;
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
        ctx.fillStyle = !info.ok ? 'rgba(224,122,106,0.35)' : warn ? 'rgba(240,200,90,0.35)' : 'rgba(127,201,127,0.35)';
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
    if (!pixelMode) {                     // grain on pixel art only reads as noise
      ctx.save();
      ctx.translate((now * 0.37) % 96, (now * 0.53) % 96);
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = grainPattern; ctx.fillRect(-96, -96, cw + 192, ch + 192);
      ctx.restore();
    }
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
    if (r !== 'food' && r !== 'wood' && !G.seen[r]) continue;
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
    if (G && !modalOpen && G.speed > 0) tick(dt / SEC_PER_DAY * G.speed);
    if (G) {
      lightAnim = lerp(lightAnim, effLight(), Math.min(1, dt * 1.6));
      updateTorchAnim(dt);
      zoomTarget = clamp(zoomTarget, minZoom(), 4);
      if (Math.abs(cam.z - zoomTarget) > 0.0005) {
        const nz = lerp(cam.z, zoomTarget, Math.min(1, dt * 9));
        const ax = zoomAnchor ? zoomAnchor[0] : window.innerWidth / 2;
        const ay = zoomAnchor ? zoomAnchor[1] : window.innerHeight / 2;
        const real = nz / cam.z;
        cam.x = ax - (ax - cam.x) * real;
        cam.y = ay - (ay - cam.y) * real;
        cam.z = nz;
      }
      updateParticles(dt);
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
$('soundtoggle').onclick = () => { settings.sound = !settings.sound; saveSettings(); refreshSlots(); };
$('pixeltoggle').onclick = () => { settings.pixel = !settings.pixel; saveSettings(); refreshSlots(); };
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
  trailKey = '';
}
function afterLoad() {
  resetViewState();
  buildBuildMenu(); centerCam(false); lightAnim = effLight(); zoomTarget = cam.z;
  snapTorchAnim();
  // a choice left open when the page closed is offered again, not lost forever
  if (G.hearth.level >= 4 && !G.form) chooseForm();
  if (G.giftPending) showGiftModal();
  uiDirty = true;
}
$('newgamebtn').onclick = () => { hideModal('settingsmodal'); showIntro(true); };
$('continuebtn').onclick = () => {
  if (loadFrom('auto')) {
    hideModal('intromodal');
    afterLoad();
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
};
$('slotrows').addEventListener('click', e => {
  const sv = e.target.dataset && e.target.dataset.save;
  const ld = e.target.dataset && e.target.dataset.load;
  if (sv) { saveTo(sv); refreshSlots(); sfx('click'); }
  if (ld && loadFrom(ld)) {
    hideModal('settingsmodal');
    afterLoad(); sfx('click');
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
