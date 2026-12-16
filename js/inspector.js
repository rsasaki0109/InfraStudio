// 右パネル: 選択中のノード / リンク / 全体設定
import { TYPES, SERVER_TYPES } from './nodetypes.js';
import { esc, fmtPct, fmtNum, ipToInt } from './util.js';

const GLOBAL_SCHEMA = [
  { k: 'convergenceMs', l: 'ルーティング収束時間 (ms)', t: 'num', min: 0, max: 60000, step: 50 },
  { k: 'labels', l: 'IP・リンク遅延のラベルを表示', t: 'bool' },
  { k: 'packets', l: 'パケットを表示', t: 'bool' },
  { k: 'chaos', l: '🐒 Chaos Monkey (ランダムにサーバを停止)', t: 'bool' },
  { k: 'chaosEverySec', l: 'Chaos Monkey の間隔 (秒)', t: 'num', min: 1, max: 3600 },
  { k: 'chaosDownSec', l: '停止させる時間 (秒)', t: 'num', min: 1, max: 3600 },
];
const LINK_SCHEMA = [
  { k: 'name', l: '名前', t: 'text' },
  { k: 'lat', l: '遅延 (ms)', t: 'num', min: 0, max: 10000, step: 0.5 },
  { k: 'bw', l: '帯域 (パケット/秒)', t: 'num', min: 1, max: 10000000, step: 100 },
  { k: 'loss', l: 'パケットロス率', t: 'ratio' },
  { k: 'jitter', l: 'ジッタ (ms, 0〜指定値の揺らぎ)', t: 'num', min: 0, max: 10000, step: 0.5 },
  { k: 'buf', l: 'バッファ (ms分のキュー)', t: 'num', min: 0, max: 10000, step: 5 },
];

export class Inspector {
  constructor(el, app) { this.el = el; this.app = app; }
  get w() { return this.app.world; }

  render() {
    const sel = this.app.sel;
    if (sel?.kind === 'node' && this.w.nodes.has(sel.id)) this.renderNode(this.w.nodes.get(sel.id));
    else if (sel?.kind === 'link' && this.w.links.has(sel.id)) this.renderLink(this.w.links.get(sel.id));
    else this.renderGlobal();
    this.update();
  }

  // ---------------------------------------------------------------- 全体
  renderGlobal() {
    const el = this.el;
    el.innerHTML = `<h3>⚙ シミュレーション設定</h3>
      <div class="desc">ノードやリンクをクリックすると、ここで設定・障害注入ができます。</div>
      <div id="gfields"></div>
      <h4>操作のヒント</h4>
      <ul class="tips">
        <li><kbd>Shift</kbd> + ドラッグでノードを接続</li>
        <li>部品をリンク上にドロップで経路に挿入</li>
        <li><kbd>Delete</kbd> で選択を削除 / <kbd>Space</kbd> で再生・停止</li>
        <li>ホイールでズーム、空白ドラッグで移動、<kbd>F</kbd> で全体表示</li>
      </ul>
      <h4>サマリ</h4><div id="insStats"></div>`;
    const box = el.querySelector('#gfields');
    for (const f of GLOBAL_SCHEMA) box.appendChild(this.field(f, this.w.settings[f.k], (v) => { this.w.settings[f.k] = v; this.app.dirty(); }));
  }

  // ---------------------------------------------------------------- ノード
  renderNode(n) {
    const T = TYPES[n.type], el = this.el;
    el.innerHTML = `<h3><span class="ins-ic" style="border-color:${T.color}">${T.icon}</span>${esc(T.label)}<span class="status-pill" id="insStatus"></span></h3>
      <div class="desc">${esc(T.desc)}</div>
      <div id="nfields"></div>
      <div class="actions" id="nact"></div>
      <h4>状態</h4><div id="insStats"></div><canvas class="spark" id="spark"></canvas>
      <h4>設定</h4><div id="pfields"></div>`;
    const nf = el.querySelector('#nfields');
    nf.appendChild(this.field({ k: 'name', l: '名前', t: 'text' }, n.name, (v, inp) => {
      if (!this.w.rename(n, v)) { inp.value = n.name; this.app.toast('その名前は使えません (重複または空)'); }
      this.app.dirty();
    }));
    nf.appendChild(this.field({ k: 'ip', l: 'IPアドレス', t: 'text' }, n.ip, (v, inp) => {
      if (ipToInt(v) == null || (this.w.byName(v) && this.w.byName(v) !== n)) { inp.value = n.ip; this.app.toast('不正または重複した IP アドレスです'); return; }
      this.w.setIp(n, v); this.app.dirty();
    }));
    const pf = el.querySelector('#pfields');
    for (const f of T.schema || []) pf.appendChild(this.field(f, n.props[f.k], (v) => { n.props[f.k] = v; this.app.dirty(); }, n));

    const act = el.querySelector('#nact');
    const btn = (label, fn, cls) => { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = fn; act.appendChild(b); return b; };
    this.aliveBtn = btn('', () => {
      if (n.rt.alive) this.w.crash(n, '手動で障害を注入'); else this.w.revive(n);
      this.update();
    }, 'danger');
    btn('🔄 再起動', () => { this.w.restart(n); this.update(); });
    if (SERVER_TYPES.has(n.type) || n.type === 'lb') btn('📦 スケールアウト', () => { const c = this.w.cloneNode(n); this.app.select({ kind: 'node', id: c.id }); this.app.dirty(); });
    btn('✂ 隔離', () => {
      const ls = (this.w.adj.get(n.id) || []).map((e) => e.link);
      const anyUp = ls.some((l) => l.up);
      for (const l of ls) this.w.setLinkUp(l, !anyUp);
      this.app.toast(anyUp ? `${n.name} の全リンクを切断しました` : `${n.name} の全リンクを復旧しました`);
    });
    btn('🗑 削除', () => this.app.deleteSelection(), 'danger');
  }

  // ---------------------------------------------------------------- リンク
  renderLink(l) {
    const a = this.w.nodes.get(l.a), b = this.w.nodes.get(l.b), el = this.el;
    el.innerHTML = `<h3><span class="ins-ic" style="border-color:#58a6ff">🔗</span>リンク<span class="status-pill" id="insStatus"></span></h3>
      <div class="desc">${esc(a.name)} ⇔ ${esc(b.name)}</div>
      <div class="actions" id="lact"></div>
      <h4>状態</h4><div id="insStats"></div>
      <h4>設定</h4><div id="lfields"></div>`;
    const box = el.querySelector('#lfields');
    for (const f of LINK_SCHEMA) box.appendChild(this.field(f, l[f.k], (v) => { l[f.k] = v; if (f.k === 'lat') this.w.routesChanged(false); this.app.dirty(); }));
    const act = el.querySelector('#lact');
    this.linkBtn = document.createElement('button');
    this.linkBtn.className = 'danger';
    this.linkBtn.onclick = () => { this.w.setLinkUp(l, !l.up); this.update(); };
    act.appendChild(this.linkBtn);
    const del = document.createElement('button');
    del.textContent = '🗑 削除'; del.className = 'danger'; del.onclick = () => this.app.deleteSelection();
    act.appendChild(del);
  }

  // ---------------------------------------------------------------- フィールド
  field(f, val, onSet, node) {
    const row = document.createElement('div');
    row.className = 'field' + (f.t === 'textarea' ? ' wide' : '');
    const lab = document.createElement('label');
    lab.textContent = f.l;
    row.appendChild(lab);
    let inp;
    switch (f.t) {
      case 'num':
        inp = document.createElement('input');
        inp.type = 'number';
        if (f.min != null) inp.min = f.min;
        if (f.max != null) inp.max = f.max;
        inp.step = f.step ?? 'any';
        inp.value = val;
        inp.onchange = () => {
          let v = Number(inp.value);
          if (!Number.isFinite(v)) { inp.value = val; return; }
          if (f.min != null) v = Math.max(f.min, v);
          if (f.max != null) v = Math.min(f.max, v);
          inp.value = v; val = v; onSet(v, inp);
        };
        break;
      case 'ratio': {
        inp = document.createElement('div');
        inp.className = 'ratio';
        const r = document.createElement('input');
        r.type = 'range'; r.min = 0; r.max = 1; r.step = 0.005; r.value = val;
        const s = document.createElement('span');
        const show = () => { s.textContent = fmtPct(Number(r.value)); };
        show();
        r.oninput = () => { show(); onSet(Number(r.value), r); };
        inp.append(r, s);
        break;
      }
      case 'bool':
        inp = document.createElement('input');
        inp.type = 'checkbox'; inp.checked = !!val; inp.className = 'switch';
        inp.onchange = () => onSet(inp.checked, inp);
        break;
      case 'text':
        inp = document.createElement('input');
        inp.type = 'text'; inp.value = val ?? '';
        inp.onchange = () => onSet(inp.value.trim(), inp);
        break;
      case 'textarea':
        inp = document.createElement('textarea');
        inp.value = val ?? ''; inp.spellcheck = false;
        inp.oninput = () => onSet(inp.value, inp);
        break;
      case 'select':
        inp = document.createElement('select');
        for (const [v, t] of f.opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; inp.appendChild(o); }
        inp.value = val;
        inp.onchange = () => onSet(inp.value, inp);
        break;
      case 'node': {
        inp = document.createElement('select');
        const opts = [['', '(なし)']];
        for (const n of this.w.nodes.values()) if (n !== node && (!f.types || f.types.includes(n.type))) opts.push([n.name, `${TYPES[n.type].icon} ${n.name}`]);
        if (val && !opts.some(([v]) => v === val)) opts.push([val, `${val} (見つかりません)`]);
        for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; inp.appendChild(o); }
        inp.value = val ?? '';
        inp.onchange = () => onSet(inp.value, inp);
        break;
      }
    }
    row.appendChild(inp);
    return row;
  }

  // ---------------------------------------------------------------- 状態 (定期更新)
  update() {
    const box = this.el.querySelector('#insStats');
    if (!box) return;
    const sel = this.app.sel, w = this.w;
    const row = (k, v) => `<div class="stat"><span>${esc(k)}</span><span>${esc(v)}</span></div>`;
    const status = this.el.querySelector('#insStatus');
    if (sel?.kind === 'node' && w.nodes.has(sel.id)) {
      const n = w.nodes.get(sel.id), T = TYPES[n.type], l = n.rt.last;
      status.textContent = n.rt.alive ? '稼働中' : '停止中';
      status.className = 'status-pill ' + (n.rt.alive ? 'up' : 'down');
      this.aliveBtn.textContent = n.rt.alive ? '💥 障害を注入 (停止)' : '✅ 復旧';
      const u = Math.min(1, l.util || 0);
      let html = `<div class="stat"><span>使用率</span><span>${fmtPct(l.util || 0)}</span></div>
        <div class="ubar"><i style="width:${u * 100}%;background:${u < 0.6 ? '#3ddc97' : u < 0.85 ? '#ffd166' : '#ff5d5d'}"></i></div>`;
      html += row('受信 / 秒', fmtNum(l.rx)) + row('ドロップ / 秒', fmtNum(l.drop + (l.rej || 0)));
      if (l.blk) html += row('遮断 / 秒', fmtNum(l.blk));
      if (n.rt.alive && T.stats) for (const [k, v] of T.stats(w, n)) html += row(k, String(v));
      if (n.rt.breached) html += `<div class="stat"><span style="color:#ff6b8b">☠ 侵害回数</span><span>${n.rt.breached}</span></div>`;
      box.innerHTML = html;
      drawSpark(this.el.querySelector('#spark'), n.rt.hist);
    } else if (sel?.kind === 'link' && w.links.has(sel.id)) {
      const l = w.links.get(sel.id);
      status.textContent = l.up ? '接続' : '切断';
      status.className = 'status-pill ' + (l.up ? 'up' : 'down');
      this.linkBtn.textContent = l.up ? '✂ 切断する' : '🔗 復旧する';
      box.innerHTML = row('流量', `${fmtNum(l.rt.pps)} pps`) + row('帯域使用率', fmtPct(l.rt.util)) + row('ドロップ / 秒', fmtNum(l.rt.dropLast));
    } else {
      const by = {};
      for (const n of w.nodes.values()) by[n.type] = (by[n.type] || 0) + 1;
      const down = [...w.nodes.values()].filter((n) => !n.rt.alive).length;
      box.innerHTML = row('ノード数', w.nodes.size) + row('リンク数', w.links.size) + row('停止中のノード', down) +
        row('飛行中のパケット', fmtNum(w.inflight.size)) + row('予定イベント数', fmtNum(w.heap.size)) +
        row('障害 (累計)', w.totals.crashes) + row('侵害 (累計)', w.totals.breach) + row('Raft 選挙 (累計)', w.totals.elections);
    }
  }
}

function drawSpark(cv, hist) {
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#5d6b85'; ctx.font = '10px sans-serif'; ctx.fillText('使用率 (60秒)', 4, 11);
  if (!hist.length) return;
  ctx.beginPath();
  hist.forEach((v, i) => { const x = (i / 59) * W, y = H - 2 - Math.min(1, v) * (H - 14); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.strokeStyle = '#58a6ff'; ctx.lineWidth = 1.5; ctx.stroke();
}
