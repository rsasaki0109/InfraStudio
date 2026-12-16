// キャンバス描画とマウス操作
import { TYPES } from './nodetypes.js';
import { clamp } from './util.js';

const R = 22;
export const KIND_COLORS = [
  ['http', '#4ea1ff', 'HTTP リクエスト'],
  ['resp', '#3ddc97', '正常応答'],
  ['err', '#ff5d5d', 'エラー応答'],
  ['mal', '#ff4fd8', '攻撃パケット'],
  ['raft', '#ffa94d', 'Raft メッセージ'],
  ['icmp', '#ffd166', 'ICMP (ping)'],
  ['syn', '#c792ea', 'SYN / SYN-ACK'],
  ['hc', '#6e7a91', 'ヘルスチェック'],
];
const KC = Object.fromEntries(KIND_COLORS.map(([k, c]) => [k, c]));
function pktColor(p) {
  if (p.mal) return KC.mal;
  switch (p.kind) {
    case 'http': return KC.http;
    case 'resp': return p.status >= 400 ? KC.err : KC.resp;
    case 'rst': return KC.err;
    case 'raft': return KC.raft;
    case 'syn': case 'synack': return KC.syn;
    case 'hc': case 'hc-ok': return KC.hc;
    default: return KC.icmp;
  }
}
const utilColor = (u) => (u < 0.6 ? '#3ddc97' : u < 0.85 ? '#ffd166' : '#ff5d5d');
const GROUP_COLORS = ['#58a6ff', '#ff8c42', '#3ddc97', '#f778ba'];

export class View {
  constructor(cv, app) {
    this.cv = cv;
    this.ctx = cv.getContext('2d');
    this.app = app;
    this.k = 1; this.ox = 0; this.oy = 0;
    this.drag = null;
    this.mouse = null;
    this.bind();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(cv.parentElement);
  }
  get w() { return this.app.world; }

  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.W = r.width; this.H = r.height;
    this.cv.width = Math.max(1, Math.round(r.width * this.dpr));
    this.cv.height = Math.max(1, Math.round(r.height * this.dpr));
    if (!this.fitted && this.W > 0) { this.fit(); }
  }
  local(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  toWorld(p) { return { x: (p.x - this.ox) / this.k, y: (p.y - this.oy) / this.k }; }
  fit() {
    const ns = [...this.w.nodes.values()];
    if (!this.W) return;
    this.fitted = true;
    if (!ns.length) { this.k = 1; this.ox = this.W / 2; this.oy = this.H / 2; return; }
    const xs = ns.map((n) => n.x), ys = ns.map((n) => n.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    this.k = clamp(Math.min(this.W / (x1 - x0 + 200), this.H / (y1 - y0 + 170)), 0.3, 1.5);
    this.ox = this.W / 2 - ((x0 + x1) / 2) * this.k;
    this.oy = this.H / 2 - ((y0 + y1) / 2) * this.k + 6;
  }
  center() { return this.toWorld({ x: this.W / 2, y: this.H / 2 }); }
  nodeAt(p) {
    const ns = [...this.w.nodes.values()];
    for (let i = ns.length - 1; i >= 0; i--) if (Math.hypot(ns[i].x - p.x, ns[i].y - p.y) < R + 5) return ns[i];
    return null;
  }
  linkAt(p, tol = 7 / this.k, exclude) {
    let best = null, bd = tol;
    for (const l of this.w.links.values()) {
      if (exclude && (l.a === exclude.id || l.b === exclude.id)) continue;
      const a = this.w.nodes.get(l.a), b = this.w.nodes.get(l.b);
      const d = segDist(p, a, b);
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }

  /** リンクの上に置かれた (未接続の) ノードを、そのリンクの途中に挿入する */
  trySplice(node) {
    const w = this.w;
    if ((w.adj.get(node.id) || []).length) return false;
    const l = this.linkAt(node, 16, node);
    if (!l) return false;
    w.removeLink(l.id);
    const half = Math.max(0.5, l.lat / 2);
    w.addLink(l.a, node.id, { lat: half, bw: l.bw, buf: l.buf, name: l.name });
    w.addLink(node.id, l.b, { lat: half, bw: l.bw, buf: l.buf });
    this.app.toast(`${node.name} を ${w.nodes.get(l.a).name} ⇔ ${w.nodes.get(l.b).name} の間に挿入しました`);
    return true;
  }

  bind() {
    const cv = this.cv;
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      const s = this.local(e), p = this.toWorld(s);
      const n = e.button === 0 ? this.nodeAt(p) : null;
      if (n) {
        if (e.shiftKey || this.app.tool === 'link') this.drag = { mode: 'link', from: n, p };
        else this.drag = { mode: 'move', node: n, dx: p.x - n.x, dy: p.y - n.y, s, moved: false };
        this.app.select({ kind: 'node', id: n.id });
        return;
      }
      const l = e.button === 0 ? this.linkAt(p) : null;
      if (l) this.app.select({ kind: 'link', id: l.id });
      this.drag = { mode: 'pan', s, ox: this.ox, oy: this.oy, moved: false, hitLink: !!l };
    });
    cv.addEventListener('pointermove', (e) => {
      const s = this.local(e), p = this.toWorld(s);
      this.mouse = p;
      const d = this.drag;
      if (!d) { cv.style.cursor = this.nodeAt(p) ? (this.app.tool === 'link' ? 'crosshair' : 'pointer') : this.linkAt(p) ? 'pointer' : 'default'; return; }
      if (d.mode === 'move') {
        if (!d.moved && Math.hypot(s.x - d.s.x, s.y - d.s.y) < 3) return;
        d.moved = true;
        d.node.x = p.x - d.dx; d.node.y = p.y - d.dy;
      } else if (d.mode === 'pan') {
        if (Math.hypot(s.x - d.s.x, s.y - d.s.y) > 3) d.moved = true;
        this.ox = d.ox + (s.x - d.s.x); this.oy = d.oy + (s.y - d.s.y);
      } else if (d.mode === 'link') d.p = p;
    });
    const up = (e) => {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      const p = this.toWorld(this.local(e));
      if (d.mode === 'link') {
        const t = this.nodeAt(p);
        if (t && t !== d.from) {
          const l = this.w.addLink(d.from.id, t.id);
          if (l) { this.app.toast(`${d.from.name} ⇔ ${t.name} を接続しました`); this.app.select({ kind: 'link', id: l.id }); }
          else this.app.toast('既に接続されています');
        }
      } else if (d.mode === 'move' && d.moved) {
        this.trySplice(d.node);
        this.app.dirty();
      } else if (d.mode === 'pan' && !d.moved && !d.hitLink) this.app.select(null);
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', () => { this.drag = null; });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const s = this.local(e);
      const f = Math.exp(-e.deltaY * 0.0015);
      const k = clamp(this.k * f, 0.2, 3);
      this.ox = s.x - ((s.x - this.ox) * k) / this.k;
      this.oy = s.y - ((s.y - this.oy) * k) / this.k;
      this.k = k;
    }, { passive: false });
    cv.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    cv.addEventListener('drop', (e) => {
      e.preventDefault();
      const type = e.dataTransfer.getData('text/x-infra-type');
      if (!type || !TYPES[type]) return;
      const p = this.toWorld(this.local(e));
      this.app.addNode(type, p.x, p.y);
    });
  }

  draw() {
    const ctx = this.ctx, w = this.w, k = this.k, now = w.now;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    // グリッド
    if (k > 0.45) {
      const g = 40 * k;
      ctx.fillStyle = '#1b2433';
      for (let x = ((this.ox % g) + g) % g; x < this.W; x += g)
        for (let y = ((this.oy % g) + g) % g; y < this.H; y += g) ctx.fillRect(x, y, 1.5, 1.5);
    }
    ctx.setTransform(this.dpr * k, 0, 0, this.dpr * k, this.dpr * this.ox, this.dpr * this.oy);
    const sel = this.app.sel;

    // リンク
    for (const l of w.links.values()) {
      const a = w.nodes.get(l.a), b = w.nodes.get(l.b);
      const u = l.rt.util || 0;
      const isSel = sel && sel.kind === 'link' && sel.id === l.id;
      if (isSel) { ctx.strokeStyle = 'rgba(88,166,255,.35)'; ctx.lineWidth = 12; ctx.setLineDash([]); line(ctx, a, b); }
      ctx.strokeStyle = !l.up ? '#ff5d5d' : u > 0.85 ? '#ff5d5d' : u > 0.6 ? '#ffd166' : u > 0.05 ? '#3a8f6c' : '#33415c';
      ctx.lineWidth = 2 + Math.min(4, u * 4);
      ctx.setLineDash(!l.up ? [7, 6] : l.loss > 0 ? [3, 4] : []);
      line(ctx, a, b);
      ctx.setLineDash([]);
      if (!l.up) {
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        ctx.fillStyle = '#ff5d5d'; ctx.font = 'bold 16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('✂', mx, my);
      } else if (w.settings.labels && k > 0.55) {
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        let t = `${+l.lat.toFixed(2)}ms`;
        if (l.loss > 0) t += ` loss${+(l.loss * 100).toFixed(1)}%`;
        if (l.name) t = l.name + ' ' + t;
        ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillStyle = '#5d6b85'; ctx.fillText(t, mx, my - 4);
      }
    }

    // パケット
    if (w.settings.packets && w.inflight.size) {
      const n = w.inflight.size, step = n > 2500 ? Math.ceil(n / 2500) : 1;
      const groups = new Map();
      let i = 0;
      const r = 3 / Math.sqrt(k);
      for (const f of w.inflight) {
        if (step > 1 && i++ % step) continue;
        const span = f.t1 - f.t0;
        let fr = span > 0 ? (now - f.t0) / span : 1;
        if (fr < 0) fr = 0; else if (fr > 1) fr = 1;
        if (f.lost && fr > 0.5) continue;
        const a = w.nodes.get(f.from), b = w.nodes.get(f.to);
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
        const off = (f.from < f.to ? 3 : -3);
        const x = a.x + dx * fr - (dy / len) * off, y = a.y + dy * fr + (dx / len) * off;
        const c = pktColor(f.pkt);
        let arr = groups.get(c);
        if (!arr) groups.set(c, (arr = []));
        arr.push(x, y);
      }
      for (const [c, arr] of groups) {
        ctx.fillStyle = c;
        ctx.beginPath();
        for (let j = 0; j < arr.length; j += 2) { ctx.moveTo(arr[j] + r, arr[j + 1]); ctx.arc(arr[j], arr[j + 1], r, 0, Math.PI * 2); }
        ctx.fill();
      }
    }

    // 接続中のプレビュー
    if (this.drag && this.drag.mode === 'link') {
      ctx.strokeStyle = '#58a6ff'; ctx.lineWidth = 2; ctx.setLineDash([5, 5]);
      line(ctx, this.drag.from, this.drag.p); ctx.setLineDash([]);
    }
    // 移動中ノードの挿入先プレビュー
    if (this.drag && this.drag.mode === 'move' && this.drag.moved && !(w.adj.get(this.drag.node.id) || []).length) {
      const l = this.linkAt(this.drag.node, 16, this.drag.node);
      if (l) { ctx.strokeStyle = 'rgba(88,166,255,.6)'; ctx.lineWidth = 10; line(ctx, w.nodes.get(l.a), w.nodes.get(l.b)); }
    }

    // ノード
    const t = performance.now();
    for (const n of w.nodes.values()) {
      const T = TYPES[n.type], rt = n.rt, alive = rt.alive;
      const isSel = sel && sel.kind === 'node' && sel.id === n.id;
      if (n.type === 'attacker' && n.props.active && alive) {
        const pulse = 0.5 + 0.5 * Math.sin(t / 180);
        ctx.fillStyle = `rgba(255,79,109,${0.12 + 0.18 * pulse})`;
        circle(ctx, n.x, n.y, R + 10 + 4 * pulse); ctx.fill();
      }
      if (n.type === 'raft' && alive && rt.role === 'leader') {
        ctx.fillStyle = 'rgba(255,169,77,.18)'; circle(ctx, n.x, n.y, R + 11); ctx.fill();
      }
      const g = w.partition?.get(n.id);
      if (g != null) { ctx.strokeStyle = GROUP_COLORS[g % 4]; ctx.lineWidth = 3; ctx.setLineDash([4, 3]); circle(ctx, n.x, n.y, R + 13); ctx.stroke(); ctx.setLineDash([]); }
      circle(ctx, n.x, n.y, R);
      ctx.fillStyle = alive ? '#151c29' : '#1d1d1d'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = alive ? T.color : '#4a4a4a'; ctx.stroke();
      const u = clamp(rt.last.util || 0, 0, 1);
      if (alive && u > 0.01) {
        ctx.beginPath(); ctx.arc(n.x, n.y, R + 5, -Math.PI / 2, -Math.PI / 2 + u * Math.PI * 2);
        ctx.strokeStyle = utilColor(u); ctx.lineWidth = 3.5; ctx.stroke();
      }
      ctx.globalAlpha = alive ? 1 : 0.3;
      ctx.font = '19px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.fillText(T.icon, n.x, n.y + 1);
      ctx.globalAlpha = 1;
      if (!alive) { ctx.fillStyle = '#ff5d5d'; ctx.font = 'bold 26px sans-serif'; ctx.fillText('✕', n.x, n.y + 1); }
      ctx.textBaseline = 'alphabetic';
      ctx.font = '600 12px system-ui, sans-serif'; ctx.fillStyle = alive ? '#dfe6f3' : '#777';
      ctx.fillText(n.name, n.x, n.y + R + 17);
      if (w.settings.labels) { ctx.font = '10px ui-monospace, monospace'; ctx.fillStyle = '#5d6b85'; ctx.fillText(n.ip, n.x, n.y + R + 29); }
      const badge = alive ? T.badge?.(n) : '停止中';
      if (badge) pill(ctx, n.x + R - 4, n.y - R - 4, badge, alive ? T.color : '#ff5d5d');
      if (rt.breached) { ctx.font = '18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('☠', n.x - R, n.y - R); }
      if (isSel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]); circle(ctx, n.x, n.y, R + 9); ctx.stroke(); ctx.setLineDash([]); }
    }

    if (!w.nodes.size) {
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = '#5d6b85'; ctx.font = '15px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('← 左のパレットから部品をドラッグして配置しましょう', this.W / 2, this.H / 2);
    }
  }
}

function line(ctx, a, b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
function circle(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); }
function pill(ctx, x, y, text, color) {
  ctx.font = 'bold 10px system-ui, sans-serif';
  const w = ctx.measureText(text).width + 8;
  ctx.fillStyle = '#0d1117'; ctx.strokeStyle = color; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect(x - 4, y - 8, w, 15, 7); ctx.fill(); ctx.stroke();
  ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
  ctx.textAlign = 'center';
}
function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
