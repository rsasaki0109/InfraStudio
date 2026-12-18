// アプリ本体: UI の配線とメインループ
import { World } from './sim.js';
import { TYPES, CATEGORIES } from './nodetypes.js';
import { LABS } from './scenarios.js';
import { View, KIND_COLORS } from './view.js';
import { Inspector } from './inspector.js';
import { Console } from './console.js';
import { drawChart } from './charts.js';
import { encodeShare, decodeShare, autosave, loadAutosave, downloadJSON } from './storage.js';
import { Tutorial } from './tutorial.js';
import { esc, fmtPct, fmtMs, fmtTime, fmtNum } from './util.js';

const $ = (s) => document.querySelector(s);

const app = {
  world: new World(),
  lab: null,
  goals: [],
  sel: null,
  tool: 'select',
  playing: true,
  speed: 1,
  allDoneShown: false,
  select(sel) {
    const same = (a, b) => (a == null && b == null) || (a && b && a.kind === b.kind && a.id === b.id);
    if (same(this.sel, sel)) return;
    this.sel = sel;
    inspector.render();
  },
  refresh() { inspector.render(); },
  dirty() { this._dirty = true; },
  toast(msg, big) {
    const d = document.createElement('div');
    d.className = 'toast' + (big ? ' big' : '');
    d.textContent = msg;
    $('#toast').appendChild(d);
    setTimeout(() => d.remove(), 3300);
  },
  setPlaying(p) { this.playing = p; $('#btnPlay').textContent = p ? '⏸' : '▶'; },
  setSpeed(s) { this.speed = s; const sel = $('#speed'); if (![...sel.options].some((o) => Number(o.value) === s)) sel.add(new Option(s + 'x', s)); sel.value = String(s); },
  addNode(type, x, y) {
    const w = this.world;
    const props = {};
    const first = (...types) => [...w.nodes.values()].find((n) => types.includes(n.type))?.name || '';
    if (type === 'client') props.target = first('lb', 'web', 'raft');
    if (type === 'attacker') props.target = first('web', 'lb');
    const n = w.addNode(type, x, y, { props });
    view.trySplice(n);
    this.select({ kind: 'node', id: n.id });
    this.dirty();
    return n;
  },
  deleteSelection() {
    const s = this.sel;
    if (!s) return;
    if (s.kind === 'node') this.world.removeNode(s.id);
    else this.world.removeLink(s.id);
    this.sel = null;
    inspector.render();
    this.dirty();
  },
};

const view = new View($('#cv'), app);
const inspector = new Inspector($('#inspector'), app);
const con = new Console(app, $('#conOut'), $('#conIn'));
app.view = view;
app.startLabById = (id) => startLab(LABS.find((l) => l.id === id));
app.setTab = (t) => setTab(t);
const tutorial = new Tutorial(app);

// ================================================================ ラボ
function startLab(lab, topo) {
  const w = app.world;
  app.lab = lab;
  if (topo) w.load(topo);
  else { w.clear(); lab.build(w); w.resetRuntime(); }
  applyLabRuntime();
  app.sel = null;
  inspector.render();
  view.fit();
  renderMission();
  $('#labSelect').value = lab.id;
  app.dirty();
}
function applyLabRuntime() {
  const w = app.world, lab = app.lab;
  for (const e of lab.timeline || []) w.schedule(e.at * 1000, () => { w.log('warn', '📢 ' + e.msg); app.toast(e.msg); e.run(w); });
  app.goals = (lab.goals || []).map((g) => ({ ...g, streak: 0, done: false }));
  app.allDoneShown = false;
  w.onRoll = onRoll;
  w.log('info', `▶ ラボ「${lab.title}」を開始`);
}
function resetSim() {
  app.world.resetRuntime();
  applyLabRuntime();
  renderMission();
  inspector.render();
}

function onRoll() {
  const w = app.world;
  for (const g of app.goals) {
    if (g.done) continue;
    let ok = false;
    try { ok = !!g.check(w); } catch { ok = false; }
    g.streak = ok ? g.streak + 1 : 0;
    if (g.streak >= g.hold) { g.done = true; app.toast('🎯 達成: ' + g.text); w.log('ok', '🎯 ゴール達成: ' + g.text); }
  }
  if (app.goals.length && !app.allDoneShown && app.goals.every((g) => g.done)) {
    app.allDoneShown = true;
    app.toast(`🏆 ミッションコンプリート！ (${fmtTime(w.now)})`, true);
  }
  updateMission();
  chartsDirty = true;
}

function renderMission() {
  const lab = app.lab, el = $('#pane-mission');
  const goals = app.goals.map((g, i) => `<div class="goal" data-g="${i}"><div class="ck"></div><div style="flex:1">${esc(g.text)}<div class="prog"><i></i></div></div></div>`).join('');
  const tl = (lab.timeline || []).map((e, i) => `<li data-t="${i}">${e.at}秒: ${esc(e.msg)}</li>`).join('');
  el.innerHTML = `<div class="mission">
    <div><div class="cat">${esc(lab.cat)}</div><h2>${esc(lab.title)}</h2>${lab.desc}</div>
    <div>${goals ? '<h3 style="margin:0 0 4px;font-size:13px">🎯 ゴール</h3>' + goals : '<p class="cat">このラボにゴールはありません。自由に実験しましょう。</p>'}
      ${tl ? `<h3 style="margin:10px 0 2px;font-size:13px">⏱ イベント予定</h3><ul class="timeline">${tl}</ul>` : ''}
      ${lab.hints?.length ? `<details><summary>💡 ヒント (${lab.hints.length})</summary><ul>${lab.hints.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></details>` : ''}
    </div></div>`;
  updateMission();
}
function updateMission() {
  const el = $('#pane-mission');
  app.goals.forEach((g, i) => {
    const d = el.querySelector(`[data-g="${i}"]`);
    if (!d) return;
    d.classList.toggle('done', g.done);
    d.querySelector('.ck').textContent = g.done ? '✓' : '';
    d.querySelector('.prog i').style.width = (g.done ? 100 : (100 * g.streak) / g.hold) + '%';
  });
  (app.lab.timeline || []).forEach((e, i) => el.querySelector(`[data-t="${i}"]`)?.classList.toggle('past', app.world.now >= e.at * 1000));
}

// ================================================================ UI 構築
function buildPalette() {
  const el = $('#palette');
  for (const [cat, label] of CATEGORIES) {
    const h = document.createElement('h4');
    h.textContent = label;
    el.appendChild(h);
    for (const [type, T] of Object.entries(TYPES)) {
      if (T.cat !== cat) continue;
      const d = document.createElement('div');
      d.className = 'pal';
      d.draggable = true;
      d.title = T.desc + '\n(ドラッグして配置 / クリックで中央に追加)';
      d.innerHTML = `<span class="ic" style="border-color:${T.color}">${T.icon}</span><span>${esc(T.label)}</span>`;
      d.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-infra-type', type); e.dataTransfer.effectAllowed = 'copy'; });
      d.addEventListener('click', () => { const c = freeSpot(view.center()); app.addNode(type, c.x, c.y); });
      el.appendChild(d);
    }
  }
}
function freeSpot(c) {
  const ns = [...app.world.nodes.values()];
  const free = (x, y) => ns.every((n) => Math.hypot(n.x - x, n.y - y) > 75);
  if (free(c.x, c.y)) return c;
  for (let r = 90; r < 900; r += 90)
    for (let a = 0; a < 12; a++) {
      const x = c.x + r * Math.cos((a * Math.PI) / 6), y = c.y + r * Math.sin((a * Math.PI) / 6);
      if (free(x, y)) return { x, y };
    }
  return c;
}
function buildLabSelect() {
  const sel = $('#labSelect');
  const cats = [...new Set(LABS.map((l) => l.cat))];
  for (const c of cats) {
    const g = document.createElement('optgroup');
    g.label = c;
    for (const l of LABS.filter((x) => x.cat === c)) g.appendChild(new Option(l.title, l.id));
    sel.appendChild(g);
  }
  sel.addEventListener('change', () => {
    const lab = LABS.find((l) => l.id === sel.value);
    if (lab) { startLab(lab); history.replaceState(null, '', location.pathname + '#lab=' + lab.id); }
  });
}
function buildLegend() {
  const html = KIND_COLORS.map(([, c, l]) => `<span class="lg"><i style="background:${c}"></i>${l}</span>`).join('');
  $('#legend').innerHTML = html;
  $('#helpLegend').innerHTML = html;
}

function bindTopbar() {
  $('#btnPlay').onclick = () => app.setPlaying(!app.playing);
  $('#btnStep').onclick = () => { app.setPlaying(false); app.world.runUntil(app.world.now + 100); };
  $('#speed').onchange = (e) => { app.speed = Number(e.target.value); };
  $('#btnReset').onclick = () => { resetSim(); app.toast('時間を 0 に戻しました (構成はそのまま)'); };
  $('#btnFit').onclick = () => view.fit();
  document.querySelectorAll('#tools [data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $('#btnExport').onclick = () => downloadJSON({ lab: app.lab.id, topo: app.world.toJSON() }, `infrastudio-${app.lab.id}.json`);
  $('#btnImport').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      const topo = j.topo || j;
      startLab(LABS.find((l) => l.id === j.lab) || LABS.find((l) => l.id === 'empty'), topo);
      app.toast('読み込みました: ' + f.name);
    } catch (err) { app.toast('読み込みに失敗しました: ' + err.message); }
    e.target.value = '';
  };
  $('#btnShare').onclick = async () => {
    const code = await encodeShare({ lab: app.lab.id, topo: app.world.toJSON() });
    const url = location.origin + location.pathname + '#t=' + code;
    history.replaceState(null, '', '#t=' + code);
    try { await navigator.clipboard.writeText(url); app.toast('共有用 URL をクリップボードにコピーしました'); }
    catch { prompt('この URL を共有してください', url); }
  };
  $('#btnHelp').onclick = () => { $('#helpModal').hidden = false; };
  $('#btnTutorial').onclick = () => tutorial.start();
  $('#btnHelpTutorial').onclick = () => { $('#helpModal').hidden = true; tutorial.start(); };
  $('#helpClose').onclick = () => { $('#helpModal').hidden = true; };
  $('#helpModal').onclick = (e) => { if (e.target.id === 'helpModal') $('#helpModal').hidden = true; };
  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (e.key === ' ') { e.preventDefault(); app.setPlaying(!app.playing); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); app.deleteSelection(); }
    else if (e.key === 'f' || e.key === 'F') view.fit();
    else if (e.key === 'v' || e.key === 'V') setTool('select');
    else if (e.key === 'l' || e.key === 'L') setTool('link');
    else if (e.key === 'Escape') { app.select(null); $('#helpModal').hidden = true; }
  });
}
function setTool(t) {
  app.tool = t;
  document.querySelectorAll('#tools [data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
}
let tab = 'mission';
function setTab(t) {
  tab = t;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + t));
  if (t === 'log') { unseen = 0; logVerShown = -1; }
  if (t === 'metrics') chartsDirty = true;
  if (t === 'console') $('#conIn').focus();
}

// ================================================================ 定期更新
let chartsDirty = true, logVerShown = -1, unseen = 0, logCountSeen = 0;
function updateKpis() {
  const w = app.world, s = w.stats(5);
  const cls = (v, g, m) => (v == null ? '' : v >= g ? 'good' : v >= m ? 'mid' : 'bad');
  let html = `<span class="kpi ${cls(s.sr, 0.99, 0.9)}">成功率 <b>${fmtPct(s.sr)}</b></span>
    <span class="kpi">成功 <b>${fmtNum(s.rps)}</b> req/s</span>
    <span class="kpi ${s.p99 == null ? '' : s.p99 < 200 ? 'good' : s.p99 < 1000 ? 'mid' : 'bad'}">p99 <b>${fmtMs(s.p99)}</b></span>`;
  if (s.atk) html += `<span class="kpi bad">攻撃 <b>${fmtNum(s.atk / Math.max(1, s.n))}</b>/s 遮断 <b>${fmtPct(s.atkBlockRate)}</b></span>`;
  if (w.totals.breach) html += `<span class="kpi bad">☠ 侵害 <b>${w.totals.breach}</b></span>`;
  $('#kpis').innerHTML = html;
}
function updateCharts() {
  const hs = app.world.history.slice(-120);
  const col = (k) => hs.map((h) => h[k]);
  drawChart($('#chThroughput'), {
    title: 'スループット (/秒)',
    series: [
      { label: '送信', color: '#8892a6', data: col('sent') },
      { label: '成功', color: '#3ddc97', data: col('ok') },
      { label: '失敗', color: '#ff5d5d', data: col('err') },
    ],
  });
  drawChart($('#chLatency'), {
    title: 'レイテンシ', unit: 'ms',
    series: [
      { label: 'p50', color: '#58a6ff', data: col('p50') },
      { label: 'p95', color: '#ffd166', data: col('p95') },
      { label: 'p99', color: '#ff8c42', data: col('p99') },
    ],
  });
  drawChart($('#chSecurity'), {
    title: 'セキュリティ / ドロップ (/秒)',
    series: [
      { label: '攻撃', color: '#ff4fd8', data: col('atk') },
      { label: '遮断', color: '#ffd166', data: col('blocked') },
      { label: 'ドロップ', color: '#8892a6', data: col('drop') },
      { label: '侵害', color: '#ff5d5d', data: col('breach') },
    ],
  });
  const last = app.world.history.slice(-5);
  const reasons = {};
  for (const h of last) for (const [k, v] of Object.entries(h.reasons)) reasons[k] = (reasons[k] || 0) + v;
  const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const s = app.world.stats(10);
  $('#metricSide').innerHTML = `<h5>直近10秒</h5>
    <div class="reason"><span>送信 (リトライ含む)</span><span>${s.sent}</span></div>
    <div class="reason"><span>成功 / 失敗</span><span>${s.ok} / ${s.err}</span></div>
    <div class="reason"><span>うちタイムアウト</span><span>${s.to}</span></div>
    <div class="reason"><span>リトライ</span><span>${s.retries}</span></div>
    <h5 style="margin-top:8px">ドロップ・エラーの理由 (直近5秒)</h5>
    ${top.length ? top.map(([k, v]) => `<div class="reason"><span>${esc(k)}</span><span>${fmtNum(v / 5)}/s</span></div>`).join('') : '<div class="reason"><span>なし</span><span></span></div>'}`;
}
function updateLog() {
  const w = app.world;
  const newErr = w.logs.slice(logCountSeen).filter((l) => l.level === 'error' || l.level === 'crit').length;
  logCountSeen = w.logs.length;
  if (tab !== 'log') { unseen += newErr; $('#logBadge').textContent = unseen ? String(unseen) : ''; return; }
  $('#logBadge').textContent = '';
  if (logVerShown === w.logVer) return;
  logVerShown = w.logVer;
  const el = $('#logList');
  const atBottom = el.parentElement.scrollTop + el.parentElement.clientHeight >= el.parentElement.scrollHeight - 30;
  el.innerHTML = w.logs.slice(-300).map((l) => `<div class="log ${l.level}"><span class="t">${fmtTime(l.t)}</span>${esc(l.msg)}</div>`).join('');
  if (atBottom) el.parentElement.scrollTop = el.parentElement.scrollHeight;
}

let lastFrame = performance.now(), lastUi = 0, lastSave = 0;
function frame(ts) {
  const dt = Math.min(100, ts - lastFrame);
  lastFrame = ts;
  const w = app.world;
  if (app.playing) w.runUntil(w.now + dt * app.speed);
  view.draw();
  if (ts - lastUi > 250) {
    lastUi = ts;
    $('#clock').textContent = fmtTime(w.now);
    $('#lag').hidden = !w.lagging;
    updateKpis();
    inspector.update();
    updateLog();
    updateMission();
    if (tab === 'metrics' && chartsDirty) { chartsDirty = false; updateCharts(); }
  }
  if (ts - lastSave > 3000) {
    lastSave = ts;
    if (app._dirty || app.playing) { app._dirty = false; autosave({ lab: app.lab.id, topo: w.toJSON() }); }
  }
  requestAnimationFrame(frame);
}

// ================================================================ 起動
async function boot() {
  buildPalette();
  buildLabSelect();
  buildLegend();
  bindTopbar();
  const labById = (id) => LABS.find((l) => l.id === id);
  const hash = location.hash.slice(1);
  let started = false;
  if (hash.startsWith('t=')) {
    try {
      const j = await decodeShare(hash.slice(2));
      startLab(labById(j.lab) || labById('empty'), j.topo);
      app.toast('共有された構成を読み込みました');
      started = true;
    } catch (e) { console.warn(e); app.toast('共有URLの読み込みに失敗しました'); }
  }
  if (!started && hash.startsWith('lab=') && labById(hash.slice(4))) { startLab(labById(hash.slice(4))); started = true; }
  if (!started) {
    const saved = loadAutosave();
    if (saved && labById(saved.lab) && saved.topo?.nodes) {
      try { startLab(labById(saved.lab), saved.topo); started = true; app.toast('前回の構成を復元しました'); } catch (e) { console.warn(e); }
    }
  }
  if (!started) startLab(labById('sandbox'));
  if (!hash && Tutorial.shouldAutoStart()) tutorial.start();
  requestAnimationFrame(frame);
}
boot();

// デバッグ用
window.infra = app;
