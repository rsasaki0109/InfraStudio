// 離散事象シミュレーションエンジン + トポロジモデル
import { Heap, pct } from './util.js';
import { TYPES, SERVER_TYPES } from './nodetypes.js';

const IP_POOLS = { client: '198.51.100.', attacker: '203.0.113.', net: '10.0.0.', sec: '10.0.0.', server: '10.0.1.', raft: '10.0.2.' };

function bucket() {
  return { sent: 0, ok: 0, err: 0, to: 0, retries: 0, lat: [], atk: 0, blocked: 0, atkBlocked: 0, legitBlocked: 0, breach: 0, drop: 0, alerts: 0, reasons: {} };
}
function nodeM() { return { rx: 0, proc: 0, drop: 0, blk: 0, rej: 0, alerts: 0, cok: 0, cdone: 0, lat: [] }; }
const EMPTY_LAST = { util: 0, rx: 0, proc: 0, drop: 0, blk: 0, rej: 0, alerts: 0, cok: 0, cdone: 0, p99: null, q: 0 };

export class World {
  constructor() {
    this.nodes = new Map();
    this.links = new Map();
    this.pair = new Map();
    this.adj = new Map();
    this.nextId = 1;
    this.pid = 1;
    this.version = 0;
    this.settings = { convergenceMs: 300, chaos: false, chaosEverySec: 20, chaosDownSec: 8, labels: true, packets: true };
    this.onRoll = null;
    this.resetRuntime();
  }

  // ============================================================ 構造の編集
  uniqueName(prefix) {
    const names = new Set([...this.nodes.values()].map((n) => n.name));
    for (let i = 1; ; i++) if (!names.has(prefix + i)) return prefix + i;
  }
  allocIp(type) {
    const T = TYPES[type];
    const pool = IP_POOLS[type] || IP_POOLS[T.cat] || '10.0.9.';
    const used = new Set([...this.nodes.values()].map((n) => n.ip));
    for (let i = 1; i < 255; i++) if (!used.has(pool + i)) return pool + i;
    for (let i = 1; i < 255; i++) if (!used.has('10.9.9.' + i)) return '10.9.9.' + i;
    return '10.255.255.254';
  }
  addNode(type, x, y, o = {}) {
    const T = TYPES[type];
    if (!T) throw new Error('unknown node type: ' + type);
    let id = o.id;
    if (id == null || this.nodes.has(id) || this.links.has(id)) id = this.nextId++;
    else this.nextId = Math.max(this.nextId, id + 1);
    const node = {
      id, type, x, y,
      name: o.name && !this.byName(o.name) ? o.name : this.uniqueName(T.prefix || type),
      ip: o.ip || this.allocIp(type),
      props: { ...structuredClone(T.defaults), ...(o.props || {}) },
    };
    this.nodes.set(id, node);
    this.adj.set(id, []);
    this.initNode(node);
    this.structureChanged();
    return node;
  }
  removeNode(id) {
    for (const l of [...this.links.values()]) if (l.a === id || l.b === id) this.removeLink(l.id, true);
    this.nodes.delete(id);
    this.adj.delete(id);
    this.structureChanged();
  }
  rename(node, name) {
    name = String(name).trim();
    if (!name || name === node.name) return false;
    const other = this.byName(name);
    if (other && other !== node) return false;
    const old = node.name;
    node.name = name;
    // 参照を追従させる
    for (const n of this.nodes.values()) {
      for (const k of ['target', 'upstream']) if (n.props[k] === old) n.props[k] = name;
      if (n.type === 'lb' && n.props.backends) n.props.backends = n.props.backends.split(/[\s,]+/).map((x) => (x === old ? name : x)).join(',');
    }
    this.version++;
    return true;
  }
  addLink(a, b, o = {}) {
    if (a === b || !this.nodes.has(a) || !this.nodes.has(b)) return null;
    const key = a < b ? a + '-' + b : b + '-' + a;
    if (this.pair.has(key)) return null;
    let id = o.id;
    if (id == null || this.nodes.has(id) || this.links.has(id)) id = this.nextId++;
    else this.nextId = Math.max(this.nextId, id + 1);
    const link = {
      id, a, b, name: o.name || '',
      lat: o.lat ?? 2, bw: o.bw ?? 10000, loss: o.loss ?? 0, jitter: o.jitter ?? 0, buf: o.buf ?? 50, up: o.up ?? true,
    };
    this.initLink(link);
    this.links.set(id, link);
    this.pair.set(key, link);
    this.adj.get(a).push({ link, other: b });
    this.adj.get(b).push({ link, other: a });
    this.structureChanged();
    return link;
  }
  removeLink(id, silent) {
    const l = this.links.get(id);
    if (!l) return;
    this.links.delete(id);
    this.pair.delete(l.a < l.b ? l.a + '-' + l.b : l.b + '-' + l.a);
    for (const end of [l.a, l.b]) {
      const arr = this.adj.get(end);
      if (arr) this.adj.set(end, arr.filter((e) => e.link !== l));
    }
    if (!silent) this.structureChanged();
  }
  linkBetween(a, b) { return this.pair.get(a < b ? a + '-' + b : b + '-' + a); }
  neighbors(id) { return (this.adj.get(id) || []).map((e) => this.nodes.get(e.other)); }
  byName(s) {
    if (s == null || s === '') return null;
    if (this._nameVer !== this.version) {
      this._names = new Map();
      for (const n of this.nodes.values()) { this._names.set(n.name, n); this._names.set(n.ip, n); }
      this._nameVer = this.version;
    }
    return this._names.get(String(s)) || (typeof s === 'number' ? this.nodes.get(s) : null);
  }
  setIp(node, ip) { node.ip = ip; this.version++; }
  structureChanged() { this.version++; this.computeRoutes(); }

  cloneNode(node) {
    let x = node.x, y = node.y + 80;
    const busy = (x, y) => [...this.nodes.values()].some((n) => Math.hypot(n.x - x, n.y - y) < 56);
    for (let i = 0; i < 20 && busy(x, y); i++) { y += 80; if (i === 5) { x += 90; y = node.y; } }
    const n = this.addNode(node.type, x, y, { props: structuredClone(node.props) });
    for (const { link, other } of [...(this.adj.get(node.id) || [])]) this.addLink(n.id, other, { lat: link.lat, bw: link.bw, buf: link.buf });
    for (const lb of this.nodes.values()) {
      if (lb.type !== 'lb' || !lb.props.backends) continue;
      const names = lb.props.backends.split(/[\s,]+/).filter(Boolean);
      if (names.includes(node.name)) { names.push(n.name); lb.props.backends = names.join(','); }
    }
    this.log('info', `📦 ${node.name} を複製して ${n.name} を追加 (スケールアウト)`);
    return n;
  }

  clear() {
    this.nodes.clear(); this.links.clear(); this.pair.clear(); this.adj.clear();
    this.nextId = 1;
    this.version++;
    this.resetRuntime();
  }
  toJSON() {
    return {
      v: 1,
      settings: { ...this.settings },
      nodes: [...this.nodes.values()].map((n) => ({ id: n.id, type: n.type, name: n.name, ip: n.ip, x: Math.round(n.x), y: Math.round(n.y), props: n.props })),
      links: [...this.links.values()].map((l) => ({ id: l.id, a: l.a, b: l.b, name: l.name, lat: l.lat, bw: l.bw, loss: l.loss, jitter: l.jitter, buf: l.buf, up: l.up })),
    };
  }
  load(j) {
    this.clear();
    Object.assign(this.settings, j.settings || {});
    for (const n of j.nodes || []) if (TYPES[n.type]) this.addNode(n.type, n.x, n.y, { id: n.id, name: n.name, ip: n.ip, props: n.props });
    for (const l of j.links || []) this.addLink(l.a, l.b, l);
    this.resetRuntime();
  }

  // ============================================================ ランタイム
  initNode(node) {
    node.rt = { alive: true, free: 0, m: nodeM(), utilSum: 0, utilN: 0, last: { ...EMPTY_LAST }, hist: [] };
    TYPES[node.type].init?.(this, node);
  }
  initLink(link) { link.rt = { free: [0, 0], cnt: 0, pps: 0, util: 0, drop: 0, dropLast: 0 }; }

  resetRuntime() {
    this.now = 0;
    this.heap = new Heap();
    this.seq = 0;
    this.inflight = new Set();
    this.history = [];
    this.mc = bucket();
    this.totals = { breach: 0, crashes: 0, elections: 0, leaderChanges: 0, alerts: {}, pings: 0, traceroutes: 0 };
    this.logs = [];
    this.logVer = 0;
    this.throttle = new Map();
    this.probes = new Map();
    this.partition = null;
    this.convPending = false;
    this.lastChaos = 0;
    this.lagging = false;
    for (const n of this.nodes.values()) { delete n.persist; this.initNode(n); }
    for (const l of this.links.values()) this.initLink(l);
    this.computeRoutes();
    this.every(1000, () => this.roll());
    this.every(100, () => this.sample(100));
    this.every(1000, () => this.chaosTick());
  }

  schedule(t, fn) { this.heap.push({ t, s: this.seq++, fn }); }
  at(d, fn) { this.schedule(this.now + Math.max(0, d), fn); }
  every(ms, fn) { const loop = () => { fn(); this.at(ms, loop); }; this.at(ms, loop); }

  /** 時刻 T までイベントを処理。処理が重すぎる場合は途中で打ち切る */
  runUntil(T, budget = 400000) {
    let n = 0;
    const h = this.heap;
    while (h.size && h.peek().t <= T) {
      const e = h.pop();
      this.now = e.t;
      e.fn();
      if (++n >= budget) { this.lagging = true; return n; }
    }
    this.lagging = false;
    this.now = T;
    return n;
  }

  // ============================================================ ルーティング
  /** 全ノードについて最短経路 (遅延の合計) の次ホップ表を作る。エンドポイントは中継しない。 */
  computeRoutes() {
    this.routes = new Map();
    const alive = (n) => n && n.rt && n.rt.alive;
    for (const s of this.nodes.values()) {
      const tbl = new Map();
      this.routes.set(s.id, tbl);
      if (!alive(s)) continue;
      const dist = new Map([[s.id, 0]]);
      const first = new Map();
      const done = new Set();
      for (;;) {
        let u = null, du = Infinity;
        for (const [id, d] of dist) if (!done.has(id) && d < du) { du = d; u = id; }
        if (u == null) break;
        done.add(u);
        const un = this.nodes.get(u);
        if (u !== s.id) {
          tbl.set(u, first.get(u));
          if (!TYPES[un.type].forwards) continue;
        }
        for (const { link, other } of this.adj.get(u) || []) {
          if (!link.up || done.has(other)) continue;
          if (!alive(this.nodes.get(other))) continue;
          const nd = du + link.lat + 0.01;
          if (nd < (dist.get(other) ?? Infinity)) {
            dist.set(other, nd);
            first.set(other, u === s.id ? other : first.get(u));
          }
        }
      }
    }
  }
  routesChanged(delayed) {
    const ms = this.settings.convergenceMs;
    if (delayed && ms > 0) {
      if (!this.convPending) {
        this.convPending = true;
        this.at(ms, () => { this.convPending = false; this.computeRoutes(); });
      }
    } else this.computeRoutes();
  }
  nextHop(a, b) { const m = this.routes.get(a); return m ? m.get(b) : undefined; }
  /** a→b の経路 (ノードID列) */
  path(a, b) {
    const out = [a];
    let cur = a;
    for (let i = 0; i < 64 && cur !== b; i++) {
      cur = this.nextHop(cur, b);
      if (cur == null) return null;
      out.push(cur);
    }
    return cur === b ? out : null;
  }
  /** a,b 間がリンク1本の切断に耐えるか (中継はフォワーダのみ) */
  linkRedundant(a, b) {
    const reach = (skip) => {
      const seen = new Set([a]), q = [a];
      while (q.length) {
        const u = q.shift();
        if (u === b) return true;
        if (u !== a && !TYPES[this.nodes.get(u).type].forwards) continue;
        for (const { link, other } of this.adj.get(u) || []) {
          if (link === skip || !link.up || seen.has(other)) continue;
          seen.add(other); q.push(other);
        }
      }
      return false;
    };
    if (!reach(null)) return false;
    for (const l of this.links.values()) if (l.up && !reach(l)) return false;
    return true;
  }

  // ============================================================ パケット
  send(node, dstId, kind, o = {}) {
    const dst = this.nodes.get(dstId);
    const pkt = {
      id: this.pid++, src: node.id, dst: dstId, srcIp: o.srcIp || node.ip, dstIp: o.dstIp || (dst ? dst.ip : ''),
      port: o.port || 0, kind, status: o.status || 0, payload: o.payload || null, corr: o.corr || 0,
      ttl: o.ttl || 64, mal: !!o.mal, spoofed: !!o.spoofed, t0: this.now,
    };
    this.forward(node, pkt);
    return pkt;
  }
  reply(node, req, kind, o = {}) {
    return this.send(node, req.src, kind, { ...o, corr: req.id, port: req.port, dstIp: req.srcIp });
  }
  forward(node, pkt) {
    if (pkt.dst === node.id) { this.at(0, () => this.deliverLocal(node, pkt)); return; }
    const nh = this.nextHop(node.id, pkt.dst);
    if (nh == null) { this.drop(node, pkt, '経路なし (no route)'); return; }
    const link = this.linkBetween(node.id, nh);
    if (!link) { this.drop(node, pkt, '経路なし (no route)'); return; }
    this.transmit(link, node.id, nh, pkt);
  }
  transmit(link, from, to, pkt) {
    const r = link.rt;
    if (!link.up) { r.drop++; this.drop(null, pkt, 'リンク断'); return; }
    const dir = from === link.a ? 0 : 1;
    const tx = 1000 / link.bw;
    const start = Math.max(this.now, r.free[dir]);
    if (start - this.now > link.buf) { r.drop++; this.drop(null, pkt, 'リンク輻輳 (帯域超過)'); return; }
    r.free[dir] = start + tx;
    r.cnt++;
    const arrive = start + tx + link.lat + (link.jitter ? Math.random() * link.jitter : 0);
    const lost = link.loss > 0 && Math.random() < link.loss;
    const f = { pkt, from, to, t0: start, t1: arrive, lost };
    this.inflight.add(f);
    this.schedule(lost ? (start + arrive) / 2 : arrive, () => {
      this.inflight.delete(f);
      if (lost) { r.drop++; this.drop(null, pkt, 'パケットロス'); return; }
      if (!link.up || !this.links.has(link.id)) { this.drop(null, pkt, 'リンク断'); return; }
      const n = this.nodes.get(to);
      if (n) this.deliver(n, pkt);
    });
  }
  deliver(node, pkt) {
    const rt = node.rt;
    if (!rt.alive) { this.drop(node, pkt, 'ノード停止中'); return; }
    if (this.partition) {
      const ga = this.partition.get(pkt.src), gb = this.partition.get(node.id);
      if (ga != null && gb != null && ga !== gb) { this.drop(node, pkt, 'ネットワーク分断'); return; }
    }
    const T = TYPES[node.type];
    rt.m.rx++;
    let delay = 0;
    const pps = node.props.pps;
    if (pps) {
      const start = Math.max(this.now, rt.free);
      if (start - this.now > 100) { this.drop(node, pkt, '処理能力超過 (' + T.label + ')'); return; }
      rt.free = start + 1000 / pps;
      delay = rt.free - this.now;
    }
    if (pkt.dst === node.id) {
      if (delay > 0.001) this.at(delay, () => { if (node.rt === rt) this.deliverLocal(node, pkt); });
      else this.deliverLocal(node, pkt);
      return;
    }
    if (!T.forwards) { this.drop(node, pkt, '転送不可 (エンドポイント)'); return; }
    if (--pkt.ttl <= 0) { this.send(node, pkt.src, 'icmp-ttl', { corr: pkt.id, payload: { hop: node.name } }); return; }
    if (T.inspect) {
      const v = T.inspect(this, node, pkt);
      if (v === false) return;
      if (typeof v === 'number') delay += v;
    }
    if (delay > 0.001) this.at(delay, () => { if (node.rt === rt) this.forward(node, pkt); });
    else this.forward(node, pkt);
  }
  deliverLocal(node, pkt) {
    if (!node.rt.alive) return;
    if (pkt.kind === 'icmp-echo') { this.reply(node, pkt, 'icmp-reply', { ttl: 64 }); return; }
    if ((pkt.kind === 'icmp-reply' || pkt.kind === 'icmp-ttl') && this.probes.has(pkt.corr)) { this.probes.get(pkt.corr)(pkt); return; }
    TYPES[node.type].receive?.(this, node, pkt);
  }

  // ============================================================ 計測・イベント
  reason(r) { this.mc.reasons[r] = (this.mc.reasons[r] || 0) + 1; }
  drop(node, pkt, reason) {
    if (pkt) pkt.dropped = true;
    this.mc.drop++;
    this.reason(reason);
    if (node) node.rt.m.drop++;
  }
  block(node, pkt, reason) {
    this.mc.blocked++;
    if (pkt.mal) this.mc.atkBlocked++; else this.mc.legitBlocked++;
    this.reason(reason + (pkt.mal ? '' : ' ※正規通信'));
    node.rt.m.blk++;
  }
  alert(node, type, msg) {
    this.totals.alerts[type] = (this.totals.alerts[type] || 0) + 1;
    this.mc.alerts++;
    node.rt.m.alerts++;
    this.logOnce('al:' + node.id + ':' + type, 3000, 'warn', '🚨 ' + msg);
  }
  breach(node, text) {
    this.mc.breach++;
    this.totals.breach++;
    if (this.totals.firstBreachT == null) this.totals.firstBreachT = this.now;
    node.rt.breached = (node.rt.breached || 0) + 1;
    this.logOnce('br:' + node.id + text, 4000, 'crit', `☠ 侵害発生 [${node.name}] ${text}`);
  }
  log(level, msg) {
    this.logs.push({ t: this.now, level, msg });
    if (this.logs.length > 500) this.logs.shift();
    this.logVer++;
  }
  logOnce(key, ms, level, msg) {
    const last = this.throttle.get(key);
    if (last != null && this.now - last < ms) return;
    this.throttle.set(key, this.now);
    this.log(level, msg);
  }

  crash(node, reason) {
    if (!node.rt.alive) return;
    const old = node.rt;
    node.rt = { alive: false, free: 0, m: nodeM(), utilSum: 0, utilN: 0, last: { ...EMPTY_LAST }, hist: old.hist, downSince: this.now };
    this.totals.crashes++;
    this.log('error', `💥 ${node.name} が停止 — ${reason}`);
    this.routesChanged(true);
    const ar = node.props.autoRestartMs;
    if (ar > 0) {
      const r = node.rt;
      this.at(ar, () => {
        if (node.rt === r && this.nodes.has(node.id)) { this.log('info', `🔄 ${node.name}: 自動再起動しました`); this.revive(node); }
      });
    }
  }
  revive(node) {
    if (node.rt.alive) return;
    const hist = node.rt.hist;
    this.initNode(node);
    node.rt.hist = hist;
    this.log('ok', `✅ ${node.name} が復旧`);
    this.routesChanged(false);
  }
  restart(node) {
    this.crash(node, '再起動');
    const r = node.rt;
    this.at(1500, () => { if (node.rt === r) this.revive(node); });
  }
  setLinkUp(link, up) {
    if (link.up === up) return;
    link.up = up;
    const a = this.nodes.get(link.a)?.name, b = this.nodes.get(link.b)?.name;
    this.log(up ? 'ok' : 'error', up ? `🔗 リンク ${a} ⇔ ${b} が復旧` : `✂ リンク ${a} ⇔ ${b} が切断`);
    this.version++;
    this.routesChanged(!up);
  }
  setPartition(groups) {
    if (!groups) { this.partition = null; this.log('ok', '🩹 ネットワーク分断を解消'); return; }
    this.partition = new Map();
    groups.forEach((g, i) => g.forEach((id) => this.partition.set(id, i)));
    this.log('error', `🧱 ネットワーク分断: ${groups.map((g) => '{' + g.map((id) => this.nodes.get(id)?.name).join(',') + '}').join(' | ')}`);
  }

  sample(dt) {
    for (const n of this.nodes.values()) if (n.rt.alive) TYPES[n.type].sample?.(this, n, dt);
  }
  roll() {
    const b = this.mc;
    b.lat.sort((x, y) => x - y);
    const h = {
      t: Math.round(this.now / 1000), sent: b.sent, ok: b.ok, err: b.err, to: b.to, retries: b.retries,
      p50: pct(b.lat, 0.5), p95: pct(b.lat, 0.95), p99: pct(b.lat, 0.99), lat: b.lat,
      atk: b.atk, blocked: b.blocked, atkBlocked: b.atkBlocked, legitBlocked: b.legitBlocked,
      breach: b.breach, drop: b.drop, alerts: b.alerts, reasons: b.reasons,
    };
    this.history.push(h);
    if (this.history.length > 900) this.history.shift();
    const old = this.history[this.history.length - 121];
    if (old) old.lat = null;
    for (const n of this.nodes.values()) {
      const T = TYPES[n.type], rt = n.rt, m = rt.m;
      const util = !rt.alive ? 0 : T.util ? T.util(n) : n.props.pps ? m.rx / n.props.pps : 0;
      m.lat.sort((x, y) => x - y);
      rt.last = { util, rx: m.rx, proc: m.proc, drop: m.drop, blk: m.blk, rej: m.rej, alerts: m.alerts, cok: m.cok, cdone: m.cdone, p99: pct(m.lat, 0.99), q: rt.queue ? rt.queue.length : 0 };
      rt.hist.push(util);
      if (rt.hist.length > 60) rt.hist.shift();
      rt.m = nodeM();
      rt.utilSum = 0; rt.utilN = 0;
    }
    for (const l of this.links.values()) {
      const r = l.rt;
      r.pps = r.cnt; r.util = r.cnt / l.bw; r.cnt = 0; r.dropLast = r.drop; r.drop = 0;
    }
    this.mc = bucket();
    this.onRoll?.(h);
  }
  /** 直近 sec 秒の集計 */
  stats(sec) {
    const hs = this.history.slice(-sec);
    const s = { n: hs.length, sent: 0, ok: 0, err: 0, to: 0, retries: 0, atk: 0, atkBlocked: 0, legitBlocked: 0, breach: 0 };
    const lat = [];
    for (const h of hs) {
      for (const k of ['sent', 'ok', 'err', 'to', 'retries', 'atk', 'atkBlocked', 'legitBlocked', 'breach']) s[k] += h[k];
      if (h.lat) for (const v of h.lat) lat.push(v);
    }
    lat.sort((a, b) => a - b);
    s.sr = s.ok + s.err ? s.ok / (s.ok + s.err) : null;
    s.rps = hs.length ? s.ok / hs.length : 0;
    s.p50 = pct(lat, 0.5);
    s.p99 = pct(lat, 0.99);
    s.atkBlockRate = s.atk ? s.atkBlocked / s.atk : null;
    return s;
  }
  chaosTick() {
    const s = this.settings;
    if (!s.chaos || this.now - this.lastChaos < s.chaosEverySec * 1000) return;
    this.lastChaos = this.now;
    const cands = [...this.nodes.values()].filter((n) => n.rt.alive && (SERVER_TYPES.has(n.type) || n.type === 'lb'));
    if (!cands.length) return;
    const v = cands[Math.floor(Math.random() * cands.length)];
    this.crash(v, '🐒 Chaos Monkey による強制停止');
    const r = v.rt;
    this.at(s.chaosDownSec * 1000, () => { if (v.rt === r && this.nodes.has(v.id)) this.revive(v); });
  }
}
