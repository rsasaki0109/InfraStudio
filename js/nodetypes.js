// ノード種別の定義と振る舞い
import { expRand, randInt, ipMatch, hashIp, fmtMs, fmtPct, pct } from './util.js';

/** 応答系のパケット (ステートフルFWなどは素通しする) */
export const RESP_KINDS = new Set(['resp', 'hc-ok', 'icmp-reply', 'icmp-ttl', 'synack', 'rst']);
/** LB のバックエンドになりうる種別 */
export const SERVER_TYPES = new Set(['web', 'cache', 'db', 'raft']);

export function portSet(node) {
  const c = node.rt._ports;
  if (c && c.src === node.props.ports) return c.set;
  const set = new Set(String(node.props.ports || '').split(/[\s,]+/).map(Number).filter((n) => n > 0));
  node.rt._ports = { src: node.props.ports, set };
  return set;
}
export function httpPort(node) {
  const s = portSet(node);
  if (s.has(80)) return 80;
  const first = [...s][0];
  return first || 80;
}

// ---------------------------------------------------------------- 共通スキーマ
const F_PPS = { k: 'pps', l: '処理能力 (パケット/秒)', t: 'num', min: 100, max: 10000000, step: 100 };
const S_SERVER = [
  { k: 'workers', l: 'ワーカー数 (同時処理数)', t: 'num', min: 1, max: 64, step: 1 },
  { k: 'serviceMs', l: '平均処理時間 (ms)', t: 'num', min: 0.1, max: 10000, step: 0.5 },
  { k: 'queueLimit', l: '待ち行列の上限 (超過で503)', t: 'num', min: 1, max: 10000, step: 1 },
  { k: 'ports', l: '開放ポート', t: 'text' },
  { k: 'synBacklog', l: 'SYNバックログ (半開接続の上限)', t: 'num', min: 1, max: 100000, step: 1 },
  { k: 'crashOnOverload', l: '過負荷が3秒続くとクラッシュ (OOM)', t: 'bool' },
  { k: 'autoRestartMs', l: '自動再起動 (ms, 0=無効)', t: 'num', min: 0, max: 600000, step: 500 },
];
const S_UPSTREAM = [
  { k: 'upstream', l: '上流 (依存先)', t: 'node', types: ['cache', 'db', 'web', 'lb', 'raft'] },
  { k: 'upstreamTimeoutMs', l: '上流タイムアウト (ms)', t: 'num', min: 10, max: 60000, step: 10 },
];

// ---------------------------------------------------------------- サーバ共通コア
// ワーカー + 待ち行列モデル。上流呼び出し中はワーカーを占有する (同期I/O)。
const Server = {
  forwards: false,
  init(sim, node) {
    Object.assign(node.rt, {
      queue: [], busy: 0, halfOpen: 0, pending: new Map(), overload: 0,
      bf: 0, bfThreshold: randInt(150, 400), pwned: false, startT: sim.now,
    });
  },
  receive(sim, node, pkt) {
    const p = node.props, rt = node.rt;
    switch (pkt.kind) {
      case 'syn': {
        if (!portSet(node).has(pkt.port)) { if (!pkt.spoofed) sim.reply(node, pkt, 'rst'); return; }
        if (rt.halfOpen >= p.synBacklog) { sim.drop(node, pkt, 'SYNバックログ満杯'); return; }
        rt.halfOpen++;
        sim.at(3000, () => { if (node.rt === rt) rt.halfOpen--; });
        if (!pkt.spoofed) sim.reply(node, pkt, 'synack');
        return;
      }
      case 'hc':
        if (rt.queue.length < p.queueLimit) sim.reply(node, pkt, 'hc-ok');
        return;
      case 'resp': case 'rst': {
        const job = rt.pending.get(pkt.corr);
        if (job) {
          rt.pending.delete(pkt.corr);
          finish(sim, node, job, pkt.kind === 'resp' && pkt.status < 400 ? 200 : 502);
        }
        return;
      }
      case 'http': {
        if (!portSet(node).has(pkt.port)) { sim.reply(node, pkt, 'rst'); return; }
        if (rt.halfOpen >= p.synBacklog) { sim.drop(node, pkt, '接続不可 (SYNバックログ枯渇)'); return; }
        if (rt.queue.length >= p.queueLimit) {
          rt.m.rej++;
          sim.reason('待ち行列あふれ (503)');
          sim.reply(node, pkt, 'resp', { status: 503 });
          return;
        }
        rt.queue.push(pkt);
        pump(sim, node);
      }
    }
  },
  sample(sim, node, dt) {
    const rt = node.rt, p = node.props;
    rt.utilSum += Math.min(1, rt.busy / p.workers);
    rt.utilN++;
    if (p.crashOnOverload && rt.queue.length >= p.queueLimit * 0.9) {
      rt.overload += dt;
      if (rt.overload >= 3000) sim.crash(node, '過負荷が続きメモリ枯渇 (OOM Killer)');
    } else rt.overload = Math.max(0, rt.overload - dt);
  },
  util(node) { const rt = node.rt; return rt.utilN ? rt.utilSum / rt.utilN : 0; },
  badge(node) { const q = node.rt.queue ? node.rt.queue.length : 0; return q > 0 ? 'Q' + q : null; },
  stats(sim, node) {
    const rt = node.rt;
    return [
      ['処理中', `${rt.busy} / ${node.props.workers}`],
      ['待ち行列', `${rt.queue.length} / ${node.props.queueLimit}`],
      ['半開接続 (SYN)', `${rt.halfOpen} / ${node.props.synBacklog}`],
      ['上流待ち', rt.pending.size],
    ];
  },
};

function pump(sim, node) {
  const rt = node.rt, p = node.props;
  while (rt.busy < p.workers && rt.queue.length) {
    const pkt = rt.queue.shift();
    rt.busy++;
    sim.at(expRand(p.serviceMs), () => { if (node.rt === rt) work(sim, node, pkt); });
  }
}

function work(sim, node, pkt) {
  const p = node.props, rt = node.rt, pay = pkt.payload || {};
  let status = 200;
  if (pay.attack === 'sqli') {
    if (p.vulnerable) sim.breach(node, 'SQLインジェクション成功 — 顧客データが流出');
    else status = 400;
  } else if (pay.attack === 'bruteforce') {
    status = 401;
    if (p.weakPassword) {
      rt.bf++;
      if (rt.bf >= rt.bfThreshold) {
        status = 200;
        if (!rt.pwned) { rt.pwned = true; sim.breach(node, `総当たり攻撃でパスワード突破 (${rt.bf}回目) — サーバ乗っ取り`); }
      }
    }
  }
  const T = TYPES[node.type];
  if (status === 200 && T.needsUpstream && T.needsUpstream(sim, node, pkt)) {
    const up = sim.byName(p.upstream);
    if (up && up !== node) {
      const sub = sim.send(node, up.id, 'http', { port: httpPort(up), payload: { path: '/query', method: pay.method, k: pay.k, v: pay.v } });
      rt.pending.set(sub.id, pkt);
      sim.at(p.upstreamTimeoutMs, () => {
        if (node.rt === rt && rt.pending.has(sub.id)) {
          rt.pending.delete(sub.id);
          sim.reason('上流タイムアウト (504)');
          finish(sim, node, pkt, 504);
        }
      });
      return;
    }
  }
  finish(sim, node, pkt, status);
}

function finish(sim, node, pkt, status) {
  const rt = node.rt;
  rt.busy--;
  rt.m.proc++;
  sim.reply(node, pkt, 'resp', { status });
  pump(sim, node);
}

function effHit(sim, node) {
  const p = node.props;
  const warm = p.warmupMs > 0 ? Math.min(1, (sim.now - node.rt.startT) / p.warmupMs) : 1;
  return p.hitRatio * warm;
}

// ---------------------------------------------------------------- ファイアウォール
function parseRules(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const s = line.replace(/#.*/, '').trim();
    if (!s) continue;
    const t = s.split(/\s+/);
    const a = t[0].toLowerCase();
    if (!['allow', 'permit', 'accept', 'deny', 'drop', 'block', 'reject'].includes(a)) continue;
    const conds = [];
    for (const tok of t.slice(1)) {
      const m = tok.match(/^(\w+)=(.+)$/);
      if (m) conds.push([m[1].toLowerCase(), m[2]]);
    }
    out.push({ action: ['allow', 'permit', 'accept'].includes(a) ? 'allow' : 'deny', conds });
  }
  return out;
}
function addrMatch(sim, v, ip) {
  if (v === 'any' || v === '*') return true;
  if (/^\d/.test(v)) return ipMatch(ip, v);
  const n = sim.byName(v);
  return !!n && n.ip === ip;
}
function portMatch(v, port) {
  if (v === '*' || v === 'any') return true;
  return v.split(',').some((t) => {
    if (t.includes('-')) { const [a, b] = t.split('-').map(Number); return port >= a && port <= b; }
    return Number(t) === port;
  });
}
const protoOf = (kind) => (kind.startsWith('icmp') ? 'icmp' : 'tcp');
function ruleMatch(sim, r, pkt) {
  for (const [k, v] of r.conds) {
    if (k === 'src' && !addrMatch(sim, v, pkt.srcIp)) return false;
    if (k === 'dst' && !addrMatch(sim, v, pkt.dstIp)) return false;
    if (k === 'port' && !portMatch(v, pkt.port)) return false;
    if (k === 'proto' && protoOf(pkt.kind) !== v.toLowerCase()) return false;
    if (k === 'kind' && pkt.kind !== v) return false;
  }
  return true;
}
function getRules(node) {
  const c = node.rt._rules;
  if (c && c.src === node.props.rules) return c.rules;
  const rules = parseRules(node.props.rules);
  node.rt._rules = { src: node.props.rules, rules };
  return rules;
}

// ---------------------------------------------------------------- ロードバランサ
function lbBackends(sim, node) {
  const p = node.props;
  if (p.backends && p.backends.trim()) return p.backends.split(/[\s,]+/).map((n) => sim.byName(n)).filter(Boolean);
  return sim.neighbors(node.id).filter((n) => SERVER_TYPES.has(n.type)).sort((a, b) => a.name.localeCompare(b.name));
}
function lbDispatch(sim, node, e) {
  const rt = node.rt, p = node.props;
  let list = lbBackends(sim, node).filter((b) => !e.tried.has(b.id));
  if (p.healthCheck) list = list.filter((b) => rt.health.get(b.id)?.up !== false);
  if (!list.length) { sim.reason('LB: 利用可能なバックエンドなし (503)'); sim.reply(node, e.pkt, 'resp', { status: 503 }); return; }
  let b;
  if (p.algorithm === 'leastconn') b = list.reduce((m, x) => ((rt.active.get(x.id) || 0) < (rt.active.get(m.id) || 0) ? x : m));
  else if (p.algorithm === 'random') b = list[Math.floor(Math.random() * list.length)];
  else b = list[rt.rr++ % list.length];
  e.tried.add(b.id);
  rt.active.set(b.id, (rt.active.get(b.id) || 0) + 1);
  const sub = sim.send(node, b.id, 'http', { port: httpPort(b), payload: e.pkt.payload });
  rt.pending.set(sub.id, { e, b: b.id });
  if (sub.dropped) {
    // 経路なし等で即座に送れなかった = 接続失敗 (即時エラー)
    rt.pending.delete(sub.id);
    rt.active.set(b.id, Math.max(0, (rt.active.get(b.id) || 1) - 1));
    if (p.retry && !e.retried) { e.retried = true; lbDispatch(sim, node, e); }
    else sim.reply(node, e.pkt, 'resp', { status: 502 });
    return;
  }
  sim.at(p.backendTimeoutMs, () => {
    if (node.rt === rt && rt.pending.has(sub.id)) {
      rt.pending.delete(sub.id);
      rt.active.set(b.id, Math.max(0, (rt.active.get(b.id) || 1) - 1));
      if (p.retry && !e.retried) { e.retried = true; lbDispatch(sim, node, e); }
      else { sim.reason('LB: バックエンドタイムアウト (504)'); sim.reply(node, e.pkt, 'resp', { status: 504 }); }
    }
  });
}
function lbHealth(sim, node) {
  const rt = node.rt;
  const wait = Math.min(node.props.hcIntervalMs * 0.9, 1000);
  for (const b of lbBackends(sim, node)) {
    const pk = sim.send(node, b.id, 'hc', { port: httpPort(b) });
    rt.hcPend.set(pk.id, b.id);
    sim.at(wait, () => {
      if (node.rt === rt && rt.hcPend.has(pk.id)) { rt.hcPend.delete(pk.id); hcResult(sim, node, b.id, false); }
    });
  }
}
function hcResult(sim, node, bid, ok) {
  const rt = node.rt;
  let h = rt.health.get(bid);
  if (!h) { h = { up: true, fails: 0, oks: 0 }; rt.health.set(bid, h); }
  const name = sim.nodes.get(bid)?.name;
  if (ok) {
    h.fails = 0; h.oks++;
    if (!h.up && h.oks >= 2) { h.up = true; sim.log('ok', `⚖ ${node.name}: ${name} をプールに戻しました (ヘルスチェック成功)`); }
  } else {
    h.oks = 0; h.fails++;
    if (h.up && h.fails >= node.props.hcFails) { h.up = false; sim.log('warn', `⚖ ${node.name}: ${name} をプールから除外 (ヘルスチェック失敗)`); }
  }
}

// ---------------------------------------------------------------- クライアント
function clientRate(sim, node) {
  const p = node.props, t = (sim.now - node.rt.t0) / 1000;
  switch (p.pattern) {
    case 'ramp': return p.rps * Math.min(1, t / Math.max(1, p.rampSec));
    case 'spike': return t > 5 && t % 30 < 5 ? p.rps * 5 : p.rps;
    case 'wave': return p.rps * (0.55 + 0.45 * Math.sin((2 * Math.PI * t) / 60));
    default: return p.rps;
  }
}
function clientIssue(sim, node, attempt, q0) {
  const p = node.props, rt = node.rt;
  const tgt = sim.byName(p.target);
  if (!tgt || tgt === node) { sim.logOnce('nt' + node.id, 15000, 'warn', `👥 ${node.name}: 宛先 (target) が未設定または見つかりません`); return; }
  const q = q0 || { t0: sim.now, attempt: 0, method: Math.random() < p.writeRatio ? 'PUT' : 'GET', k: 'key' + randInt(1, 50), v: randInt(1, 9999) };
  q.attempt = attempt;
  const users = Math.max(1, p.users | 0);
  const srcIp = users > 1 ? hashIp(node.id * 100003 + Math.floor(Math.random() * users)) : node.ip;
  const pkt = sim.send(node, tgt.id, 'http', { port: 80, srcIp, payload: { path: p.path || '/', method: q.method, k: q.k, v: q.v } });
  sim.mc.sent++;
  if (attempt > 0) sim.mc.retries++;
  rt.pending.set(pkt.id, q);
  sim.at(p.timeoutMs, () => {
    if (node.rt === rt && rt.pending.get(pkt.id) === q) {
      rt.pending.delete(pkt.id);
      clientFail(sim, node, q, 'timeout');
    }
  });
}
function clientFail(sim, node, q, why) {
  const p = node.props, rt = node.rt;
  if (q.attempt < p.retries) {
    const d = p.retryBackoffMs * Math.pow(2, q.attempt);
    sim.at(d, () => { if (node.rt === rt && p.running) clientIssue(sim, node, q.attempt + 1, q); });
    return;
  }
  sim.mc.err++;
  if (why === 'timeout') { sim.mc.to++; sim.reason('クライアント: タイムアウト'); }
  rt.m.cdone++;
}

// ---------------------------------------------------------------- 攻撃者
const ATK_NAMES = { httpflood: 'HTTPフラッド (DDoS)', synflood: 'SYNフラッド', portscan: 'ポートスキャン', bruteforce: 'パスワード総当たり', sqli: 'SQLインジェクション' };
function atkIssue(sim, node) {
  const p = node.props, rt = node.rt;
  const tgt = sim.byName(p.target);
  if (!tgt || tgt === node) { sim.logOnce('nt' + node.id, 15000, 'warn', `💀 ${node.name}: 標的 (target) が未設定です`); return; }
  if (rt.mode !== p.attack) {
    rt.mode = p.attack; rt.scan = 1; rt.scanDone = false; rt.open.clear();
    sim.log('warn', `💀 ${node.name}: ${ATK_NAMES[p.attack]} を開始 → ${tgt.name}`);
  }
  switch (p.attack) {
    case 'httpflood': {
      const b = Math.floor(Math.random() * Math.max(1, p.bots));
      sim.send(node, tgt.id, 'http', { port: 80, srcIp: hashIp(node.id * 100003 + 50000 + b), mal: true, payload: { path: '/', method: 'GET', bot: true } });
      break;
    }
    case 'synflood':
      sim.send(node, tgt.id, 'syn', { port: 80, srcIp: hashIp((Math.random() * 2e9) | 0), mal: true, spoofed: true });
      break;
    case 'portscan':
      if (rt.scan > 1024) {
        if (!rt.scanDone) {
          rt.scanDone = true;
          sim.log('warn', `💀 ${node.name}: ポートスキャン完了 — 開放ポート: ${[...rt.open].sort((a, b) => a - b).join(', ') || 'なし'}`);
        }
        return;
      }
      sim.send(node, tgt.id, 'syn', { port: rt.scan++, mal: true });
      break;
    case 'bruteforce':
      sim.send(node, tgt.id, 'http', { port: p.port, mal: true, payload: { path: '/login', method: 'POST', attack: 'bruteforce' } });
      break;
    case 'sqli':
      sim.send(node, tgt.id, 'http', { port: 80, mal: true, payload: { path: "/search?q=' OR 1=1 --", method: 'GET', attack: 'sqli' } });
      break;
  }
  sim.mc.atk++;
}

// ---------------------------------------------------------------- Raft
function raftPeers(sim, node) {
  const out = [];
  for (const n of sim.nodes.values()) if (n.type === 'raft' && n !== node && n.props.cluster === node.props.cluster) out.push(n);
  return out;
}
const quorum = (sim, node) => Math.floor((raftPeers(sim, node).length + 1) / 2) + 1;
const rsend = (sim, node, to, msg) => sim.send(node, to, 'raft', { port: 7000, payload: msg });
const lastIdx = (node) => node.persist.log.length;
const lastTerm = (node) => { const l = node.persist.log; return l.length ? l[l.length - 1].term : 0; };

function raftTimer(sim, node) {
  const rt = node.rt, p = node.props;
  const tok = ++rt.tok;
  sim.at(p.electionMinMs + Math.random() * Math.max(0, p.electionMaxMs - p.electionMinMs), () => {
    if (node.rt !== rt || rt.tok !== tok) return;
    if (rt.role !== 'leader') raftElect(sim, node);
  });
}
function raftElect(sim, node) {
  const rt = node.rt, ps = node.persist;
  ps.term++;
  ps.votedFor = node.id;
  rt.role = 'candidate';
  rt.leaderId = null;
  rt.votes = new Set([node.id]);
  sim.totals.elections++;
  if (rt.votes.size >= quorum(sim, node)) { raftLead(sim, node); return; }
  for (const pe of raftPeers(sim, node)) rsend(sim, node, pe.id, { t: 'RV', term: ps.term, li: lastIdx(node), lt: lastTerm(node) });
  raftTimer(sim, node);
}
function raftStepDown(sim, node, term) {
  const rt = node.rt, ps = node.persist;
  if (term > ps.term) { ps.term = term; ps.votedFor = null; }
  if (rt.role !== 'follower') {
    const was = rt.role;
    rt.role = 'follower';
    rt.hbTok++;
    if (was === 'leader') {
      for (const req of rt.waiting.values()) sim.reply(node, req, 'resp', { status: 503 });
      rt.waiting.clear();
      sim.log('info', `🗳 ${node.name}: より新しい term を検知しリーダーを降格 (term ${ps.term})`);
    }
    raftTimer(sim, node);
  }
}
function raftLead(sim, node) {
  const rt = node.rt, ps = node.persist;
  rt.role = 'leader';
  rt.leaderId = node.id;
  rt.tok++;
  rt.next = new Map();
  rt.match = new Map();
  for (const pe of raftPeers(sim, node)) { rt.next.set(pe.id, ps.log.length + 1); rt.match.set(pe.id, 0); }
  ps.log.push({ term: ps.term, cmd: null }); // no-op エントリ
  sim.totals.leaderChanges++;
  sim.log('ok', `🗳 ${node.name} がリーダーに選出されました (term ${ps.term}, 得票 ${rt.votes.size})`);
  raftAdvance(sim, node);
  const hb = ++rt.hbTok;
  const beat = () => {
    if (node.rt !== rt || rt.hbTok !== hb || rt.role !== 'leader') return;
    for (const pe of raftPeers(sim, node)) raftSendAE(sim, node, pe.id);
    sim.at(node.props.heartbeatMs, beat);
  };
  beat();
}
function raftSendAE(sim, node, pid) {
  const rt = node.rt, ps = node.persist;
  if (!rt.next.has(pid)) { rt.next.set(pid, ps.log.length + 1); rt.match.set(pid, 0); }
  const ni = rt.next.get(pid);
  const prev = ni - 1;
  rsend(sim, node, pid, { t: 'AE', term: ps.term, pi: prev, pt: prev > 0 ? ps.log[prev - 1].term : 0, e: ps.log.slice(prev, prev + 64), c: rt.commit });
}
function raftAdvance(sim, node) {
  const rt = node.rt, ps = node.persist;
  const q = quorum(sim, node);
  for (let N = ps.log.length; N > rt.commit; N--) {
    if (ps.log[N - 1].term !== ps.term) break;
    let c = 1;
    for (const v of rt.match.values()) if (v >= N) c++;
    if (c >= q) { rt.commit = N; raftApply(sim, node); break; }
  }
}
function raftApply(sim, node) {
  const rt = node.rt, ps = node.persist;
  while (rt.applied < rt.commit) {
    rt.applied++;
    const e = ps.log[rt.applied - 1];
    if (e && e.cmd) rt.kv[e.cmd.k] = e.cmd.v;
    const req = rt.waiting.get(rt.applied);
    if (req) { rt.waiting.delete(rt.applied); sim.reply(node, req, 'resp', { status: 200 }); }
  }
}
function raftMsg(sim, node, pkt) {
  const m = pkt.payload, rt = node.rt, ps = node.persist, from = pkt.src;
  if (m.term > ps.term) raftStepDown(sim, node, m.term);
  switch (m.t) {
    case 'RV': {
      const upToDate = m.lt > lastTerm(node) || (m.lt === lastTerm(node) && m.li >= lastIdx(node));
      const grant = m.term === ps.term && (ps.votedFor == null || ps.votedFor === from) && upToDate;
      if (grant) { ps.votedFor = from; raftTimer(sim, node); }
      rsend(sim, node, from, { t: 'RVR', term: ps.term, g: grant });
      break;
    }
    case 'RVR':
      if (rt.role === 'candidate' && m.term === ps.term && m.g) {
        rt.votes.add(from);
        if (rt.votes.size >= quorum(sim, node)) raftLead(sim, node);
      }
      break;
    case 'AE': {
      if (m.term < ps.term) { rsend(sim, node, from, { t: 'AER', term: ps.term, ok: false, ni: 0 }); break; }
      if (rt.role !== 'follower') { rt.role = 'follower'; rt.hbTok++; }
      rt.leaderId = from;
      raftTimer(sim, node);
      if (m.pi > ps.log.length || (m.pi > 0 && ps.log[m.pi - 1].term !== m.pt)) {
        rsend(sim, node, from, { t: 'AER', term: ps.term, ok: false, ni: m.pi > ps.log.length ? ps.log.length + 1 : m.pi });
        break;
      }
      for (let i = 0; i < m.e.length; i++) {
        const idx = m.pi + 1 + i;
        const ex = ps.log[idx - 1];
        if (ex && ex.term !== m.e[i].term) ps.log.length = idx - 1;
        if (!ps.log[idx - 1]) ps.log.push(m.e[i]);
      }
      const mi = m.pi + m.e.length;
      if (m.c > rt.commit) { rt.commit = Math.min(m.c, mi); raftApply(sim, node); }
      rsend(sim, node, from, { t: 'AER', term: ps.term, ok: true, mi });
      break;
    }
    case 'AER':
      if (rt.role === 'leader' && m.term === ps.term) {
        if (m.ok) {
          if (m.mi > (rt.match.get(from) || 0)) rt.match.set(from, m.mi);
          rt.next.set(from, m.mi + 1);
          raftAdvance(sim, node);
        } else if (m.ni) rt.next.set(from, Math.max(1, Math.min((rt.next.get(from) || 1) - 1, m.ni)));
      }
      break;
  }
}
function raftClient(sim, node, pkt) {
  const rt = node.rt, ps = node.persist, pay = pkt.payload || {};
  if (rt.role === 'leader') {
    if (pay.method === 'PUT') {
      ps.log.push({ term: ps.term, cmd: { k: pay.k || 'x', v: pay.v ?? 0 } });
      rt.waiting.set(ps.log.length, pkt);
      raftAdvance(sim, node);
    } else sim.reply(node, pkt, 'resp', { status: 200 });
    return;
  }
  if (rt.leaderId != null && rt.leaderId !== node.id && !pay.fwd) {
    const sub = sim.send(node, rt.leaderId, 'http', { port: 80, payload: { ...pay, fwd: true } });
    rt.proxy.set(sub.id, pkt);
    sim.at(5000, () => rt.proxy.delete(sub.id));
    return;
  }
  sim.reason('Raft: リーダー不明 (503)');
  sim.reply(node, pkt, 'resp', { status: 503 });
}
export function raftPut(sim, node, k, v) {
  const ps = node.persist;
  ps.log.push({ term: ps.term, cmd: { k, v } });
  raftAdvance(sim, node);
}

// ================================================================ 種別定義
export const TYPES = {
  // ---- トラフィック
  client: {
    label: 'クライアント', icon: '👥', color: '#3ddc97', cat: 'traffic', prefix: 'users', forwards: false,
    desc: '正規ユーザ群。宛先へ HTTP リクエストを送り、成功率・レイテンシを計測します。負荷試験の負荷生成器にもなります。',
    defaults: { running: true, target: '', rps: 50, pattern: 'constant', rampSec: 60, users: 100, path: '/', writeRatio: 0.3, timeoutMs: 2000, retries: 0, retryBackoffMs: 100 },
    schema: [
      { k: 'running', l: 'トラフィック送信', t: 'bool' },
      { k: 'target', l: '宛先', t: 'node' },
      { k: 'rps', l: 'リクエスト/秒', t: 'num', min: 0, max: 20000, step: 10 },
      { k: 'pattern', l: '負荷パターン', t: 'select', opts: [['constant', '一定'], ['ramp', 'ランプアップ (徐々に増加)'], ['spike', 'スパイク (30秒毎に5倍)'], ['wave', '波 (60秒周期)']] },
      { k: 'rampSec', l: 'ランプアップ時間 (秒)', t: 'num', min: 1, max: 3600 },
      { k: 'users', l: 'ユーザ数 (送信元IPの数)', t: 'num', min: 1, max: 1000000 },
      { k: 'writeRatio', l: '書き込み (PUT) の割合', t: 'ratio' },
      { k: 'timeoutMs', l: 'タイムアウト (ms)', t: 'num', min: 10, max: 60000, step: 10 },
      { k: 'retries', l: 'リトライ回数', t: 'num', min: 0, max: 10 },
      { k: 'retryBackoffMs', l: 'リトライ待ち (ms, 指数バックオフ)', t: 'num', min: 0, max: 60000, step: 10 },
    ],
    init(sim, node) {
      const rt = node.rt;
      Object.assign(rt, { pending: new Map(), t0: sim.now });
      const step = () => {
        if (node.rt !== rt) return;
        const rate = node.props.running ? clientRate(sim, node) : 0;
        if (rate <= 0) { sim.at(100, step); return; }
        clientIssue(sim, node, 0, null);
        sim.at(expRand(1000 / rate), step);
      };
      sim.at(Math.random() * 50, step);
    },
    receive(sim, node, pkt) {
      if (pkt.kind !== 'resp' && pkt.kind !== 'rst') return;
      const rt = node.rt, q = rt.pending.get(pkt.corr);
      if (!q) return;
      rt.pending.delete(pkt.corr);
      const st = pkt.kind === 'resp' ? pkt.status : 0;
      if (st >= 200 && st < 400) {
        const lat = sim.now - q.t0;
        sim.mc.ok++; sim.mc.lat.push(lat);
        rt.m.cok++; rt.m.cdone++; rt.m.lat.push(lat);
      } else clientFail(sim, node, q, st === 0 ? 'rst' : 'http' + st);
    },
    util() { return 0; },
    badge(node) { const l = node.rt.last; return l && l.cdone ? fmtPct(l.cok / l.cdone) : null; },
    stats(sim, node) {
      const l = node.rt.last || {};
      return [
        ['現在のレート', `${clientRate(sim, node).toFixed(0)} req/s`],
        ['成功率 (直近1秒)', l.cdone ? fmtPct(l.cok / l.cdone) : '—'],
        ['p99 レイテンシ', fmtMs(l.p99)],
        ['応答待ち', node.rt.pending ? node.rt.pending.size : 0],
      ];
    },
  },

  attacker: {
    label: '攻撃者', icon: '💀', color: '#ff4f6d', cat: 'traffic', prefix: 'attacker', forwards: false,
    desc: 'サイバー攻撃のシミュレータ。DDoS / SYNフラッド / ポートスキャン / 総当たり / SQLインジェクションを実行できます。',
    defaults: { active: false, attack: 'httpflood', target: '', rate: 1000, bots: 200, port: 22 },
    schema: [
      { k: 'active', l: '攻撃を実行', t: 'bool' },
      { k: 'attack', l: '攻撃手法', t: 'select', opts: Object.entries(ATK_NAMES) },
      { k: 'target', l: '標的', t: 'node' },
      { k: 'rate', l: '攻撃レート (pps)', t: 'num', min: 1, max: 20000, step: 10 },
      { k: 'bots', l: 'Bot数 (HTTPフラッド)', t: 'num', min: 1, max: 1000000 },
      { k: 'port', l: '総当たり対象ポート', t: 'num', min: 1, max: 65535 },
    ],
    init(sim, node) {
      const rt = node.rt;
      Object.assign(rt, { scan: 1, scanDone: false, open: new Set(), mode: '' });
      const step = () => {
        if (node.rt !== rt) return;
        if (!node.props.active) { sim.at(100, step); return; }
        atkIssue(sim, node);
        sim.at(expRand(1000 / Math.max(1, node.props.rate)), step);
      };
      sim.at(Math.random() * 50, step);
    },
    receive(sim, node, pkt) {
      const rt = node.rt;
      if (pkt.kind === 'synack' && !rt.open.has(pkt.port)) {
        rt.open.add(pkt.port);
        sim.log('warn', `💀 ${node.name}: 開いているポートを発見 → ${pkt.port}`);
      }
    },
    util() { return 0; },
    badge(node) { return node.props.active ? '⚔ 攻撃中' : null; },
    stats(sim, node) {
      return [['攻撃手法', ATK_NAMES[node.props.attack]], ['発見した開放ポート', [...(node.rt.open || [])].join(', ') || '—']];
    },
  },

  // ---- ネットワーク
  router: {
    label: 'ルータ', icon: '🔀', color: '#7ee787', cat: 'net', prefix: 'rt', forwards: true,
    desc: 'L3 ルータ。最短経路 (リンク遅延の合計が最小) でパケットを転送します。TTL を減算し traceroute に応答します。',
    defaults: { pps: 50000 },
    schema: [F_PPS],
  },
  switch: {
    label: 'スイッチ', icon: '🔌', color: '#56d4dd', cat: 'net', prefix: 'sw', forwards: true,
    desc: 'L2 スイッチ。高速にパケットを転送する集線装置です。',
    defaults: { pps: 200000 },
    schema: [F_PPS],
  },
  lb: {
    label: 'ロードバランサ', icon: '⚖', color: '#58a6ff', cat: 'net', prefix: 'lb', forwards: false,
    desc: 'L7 ロードバランサ。リクエストをバックエンドへ分散します。ヘルスチェックで故障ノードを自動除外できます。',
    defaults: { algorithm: 'roundrobin', backends: '', healthCheck: true, hcIntervalMs: 1000, hcFails: 2, backendTimeoutMs: 2000, retry: false, pps: 50000, ports: '80,443' },
    schema: [
      { k: 'algorithm', l: '分散アルゴリズム', t: 'select', opts: [['roundrobin', 'ラウンドロビン'], ['leastconn', '最小接続数'], ['random', 'ランダム']] },
      { k: 'backends', l: 'バックエンド (カンマ区切り / 空=隣接サーバ全て)', t: 'text' },
      { k: 'healthCheck', l: 'ヘルスチェック', t: 'bool' },
      { k: 'hcIntervalMs', l: 'ヘルスチェック間隔 (ms)', t: 'num', min: 100, max: 60000, step: 100 },
      { k: 'hcFails', l: '除外までの連続失敗回数', t: 'num', min: 1, max: 20 },
      { k: 'backendTimeoutMs', l: 'バックエンドタイムアウト (ms)', t: 'num', min: 10, max: 60000, step: 10 },
      { k: 'retry', l: '失敗時に別のバックエンドへリトライ', t: 'bool' },
      F_PPS,
    ],
    init(sim, node) {
      const rt = node.rt;
      Object.assign(rt, { rr: 0, pending: new Map(), health: new Map(), active: new Map(), hcPend: new Map() });
      const loop = () => {
        if (node.rt !== rt) return;
        if (node.props.healthCheck) lbHealth(sim, node);
        sim.at(Math.max(100, node.props.hcIntervalMs), loop);
      };
      sim.at(Math.random() * 200, loop);
    },
    receive(sim, node, pkt) {
      const rt = node.rt;
      if (pkt.kind === 'http') { lbDispatch(sim, node, { pkt, tried: new Set() }); return; }
      if (pkt.kind === 'resp' || pkt.kind === 'rst') {
        const ent = rt.pending.get(pkt.corr);
        if (!ent) return;
        rt.pending.delete(pkt.corr);
        rt.active.set(ent.b, Math.max(0, (rt.active.get(ent.b) || 1) - 1));
        rt.m.proc++;
        const st = pkt.kind === 'resp' ? pkt.status : 502;
        if (st >= 500 && node.props.retry && !ent.e.retried) { ent.e.retried = true; lbDispatch(sim, node, ent.e); return; }
        sim.reply(node, ent.e.pkt, 'resp', { status: st });
        return;
      }
      if (pkt.kind === 'hc-ok') {
        const b = rt.hcPend.get(pkt.corr);
        if (b != null) { rt.hcPend.delete(pkt.corr); hcResult(sim, node, b, true); }
      }
    },
    badge(node) {
      if (!node.props.healthCheck) return 'HC off';
      let down = 0;
      for (const h of node.rt.health?.values() || []) if (!h.up) down++;
      return down ? `${down}台除外` : null;
    },
    stats(sim, node) {
      const rt = node.rt;
      const rows = [['処理中リクエスト', rt.pending ? rt.pending.size : 0]];
      for (const b of lbBackends(sim, node)) {
        const h = rt.health?.get(b.id);
        const st = !node.props.healthCheck ? '— (HC無効)' : h && !h.up ? '✖ 除外中' : '✔ 正常';
        rows.push([`→ ${b.name}`, `${st} / 接続 ${rt.active?.get(b.id) || 0}`]);
      }
      return rows;
    },
  },

  // ---- セキュリティ
  firewall: {
    label: 'ファイアウォール', icon: '🧱', color: '#ff8c42', cat: 'sec', prefix: 'fw', forwards: true,
    desc: 'パケットフィルタ。ルール (上から順に評価) と送信元IPごとのレート制限で通信を遮断します。戻りの通信は自動で許可 (ステートフル)。',
    defaults: { rules: '# 上から順に評価し、最初に一致したルールを適用\n# 書式: allow|deny [src=IP/CIDR/名前] [dst=...] [port=22|80,443|1-1024] [proto=tcp|icmp]\n# 例: deny port=22\n', rateLimit: 0, globalLimit: 0, synProxy: false, pps: 40000 },
    schema: [
      { k: 'rules', l: 'ルール', t: 'textarea' },
      { k: 'rateLimit', l: '送信元IPごとのレート制限 (pps, 0=無効)', t: 'num', min: 0, max: 1000000 },
      { k: 'globalLimit', l: '全体のレート制限 (pps, 0=無効)', t: 'num', min: 0, max: 10000000 },
      { k: 'synProxy', l: 'SYNプロキシ (SYN Cookie) で偽装SYNを吸収', t: 'bool' },
      F_PPS,
    ],
    init(sim, node) { Object.assign(node.rt, { rl: new Map() }); },
    inspect(sim, node, pkt) {
      if (RESP_KINDS.has(pkt.kind)) return true;
      const rt = node.rt, p = node.props;
      for (const r of getRules(node)) {
        if (ruleMatch(sim, r, pkt)) {
          if (r.action !== 'allow') { sim.block(node, pkt, 'FW: ルールで遮断'); return false; }
          break;
        }
      }
      if (p.synProxy && pkt.kind === 'syn' && pkt.spoofed) { sim.block(node, pkt, 'FW: SYNプロキシで吸収'); return false; }
      // トークンバケット (バースト = 1秒分)
      if (p.rateLimit > 0 && pkt.kind !== 'raft' && pkt.kind !== 'hc') {
        if (rt.rl.size > 50000) rt.rl.clear();
        let b = rt.rl.get(pkt.srcIp);
        if (!b) { b = { tok: p.rateLimit, t: sim.now }; rt.rl.set(pkt.srcIp, b); }
        b.tok = Math.min(p.rateLimit, b.tok + ((sim.now - b.t) * p.rateLimit) / 1000);
        b.t = sim.now;
        if (b.tok < 1) { sim.block(node, pkt, 'FW: レート制限 (IP単位)'); return false; }
        b.tok -= 1;
      }
      if (p.globalLimit > 0) {
        const cap = Math.max(1, p.globalLimit / 10);
        rt.gtok = Math.min(cap, (rt.gtok ?? cap) + ((sim.now - (rt.gt ?? sim.now)) * p.globalLimit) / 1000);
        rt.gt = sim.now;
        if (rt.gtok < 1) { sim.block(node, pkt, 'FW: レート制限 (全体)'); return false; }
        rt.gtok -= 1;
      }
      return true;
    },
    badge(node) { const b = node.rt.last?.blk; return b ? `⛔${b}/s` : null; },
    stats(sim, node) { return [['ルール数', getRules(node).length], ['遮断 (直近1秒)', node.rt.last?.blk || 0]]; },
  },
  waf: {
    label: 'WAF', icon: '🛡', color: '#f778ba', cat: 'sec', prefix: 'waf', forwards: true,
    desc: 'Web Application Firewall。HTTP の中身を検査し SQLインジェクション等をブロック。ログイン試行制限や Bot チャレンジも可能です。',
    defaults: { mode: 'block', detectRate: 0.95, loginLimit: 0, botChallenge: false, challengeMs: 30, pps: 30000 },
    schema: [
      { k: 'mode', l: 'モード', t: 'select', opts: [['block', '遮断'], ['detect', '検知のみ']] },
      { k: 'detectRate', l: '攻撃シグネチャの検出率', t: 'ratio' },
      { k: 'loginLimit', l: 'ログイン試行の上限 (IP毎/10秒, 0=無効)', t: 'num', min: 0, max: 100000 },
      { k: 'botChallenge', l: 'Bot チャレンジ (JSチャレンジ)', t: 'bool' },
      { k: 'challengeMs', l: 'チャレンジによる追加遅延 (ms)', t: 'num', min: 0, max: 5000 },
      F_PPS,
    ],
    init(sim, node) { Object.assign(node.rt, { login: new Map(), loginWin: -1 }); },
    inspect(sim, node, pkt) {
      if (pkt.kind !== 'http') return true;
      const p = node.props, rt = node.rt, pay = pkt.payload || {};
      if ((pay.attack === 'sqli' || pay.attack === 'xss') && Math.random() < p.detectRate) {
        sim.alert(node, 'waf', `WAF: ${pay.attack.toUpperCase()} を検知 (src ${pkt.srcIp})`);
        if (p.mode === 'block') { sim.block(node, pkt, 'WAF: 攻撃シグネチャ'); return false; }
      }
      if (p.loginLimit > 0 && (pay.path === '/login' || pkt.port === 22)) {
        const w = Math.floor(sim.now / 10000);
        if (w !== rt.loginWin) { rt.loginWin = w; rt.login.clear(); }
        const n = (rt.login.get(pkt.srcIp) || 0) + 1;
        rt.login.set(pkt.srcIp, n);
        if (n > p.loginLimit && p.mode === 'block') { sim.block(node, pkt, 'WAF: ログイン試行制限'); return false; }
      }
      if (p.botChallenge) {
        if (pay.bot && Math.random() < 0.97) { sim.block(node, pkt, 'WAF: Botチャレンジ失敗'); return false; }
        return p.challengeMs;
      }
      return true;
    },
    badge(node) { const b = node.rt.last?.blk; return b ? `⛔${b}/s` : null; },
    stats(sim, node) { return [['遮断 (直近1秒)', node.rt.last?.blk || 0], ['アラート (直近1秒)', node.rt.last?.alerts || 0]]; },
  },
  ids: {
    label: 'IDS / IPS', icon: '👁', color: '#e3b341', cat: 'sec', prefix: 'ids', forwards: true,
    desc: '侵入検知システム。スキャン・フラッド・総当たり・SQLi を検知してアラートを出します。IPS モードでは攻撃元IPを自動遮断します。',
    defaults: { mode: 'ids', floodPps: 100, scanPorts: 15, loginPer10s: 20, ddosPps: 1500, blockSec: 60, pps: 40000 },
    schema: [
      { k: 'mode', l: 'モード', t: 'select', opts: [['ids', 'IDS (検知のみ)'], ['ips', 'IPS (検知して自動遮断)']] },
      { k: 'floodPps', l: 'フラッド判定 (IP毎 pps)', t: 'num', min: 1, max: 1000000 },
      { k: 'scanPorts', l: 'スキャン判定 (10秒内の異なるポート数)', t: 'num', min: 2, max: 65535 },
      { k: 'loginPer10s', l: '総当たり判定 (IP毎 10秒内のログイン数)', t: 'num', min: 1, max: 100000 },
      { k: 'ddosPps', l: 'DDoS 判定 (全体 pps)', t: 'num', min: 1, max: 10000000 },
      { k: 'blockSec', l: 'IPS 遮断時間 (秒)', t: 'num', min: 1, max: 86400 },
      F_PPS,
    ],
    init(sim, node) { Object.assign(node.rt, { src: new Map(), sec: -1, tot: 0, blockList: new Map() }); },
    inspect(sim, node, pkt) {
      if (RESP_KINDS.has(pkt.kind) || pkt.kind === 'raft' || pkt.kind === 'hc') return true;
      const rt = node.rt, p = node.props, now = sim.now;
      const bl = rt.blockList.get(pkt.srcIp);
      if (bl) {
        if (bl > now) { sim.block(node, pkt, 'IPS: ブロックリスト'); return false; }
        rt.blockList.delete(pkt.srcIp);
      }
      const sec = Math.floor(now / 1000);
      if (sec !== rt.sec) {
        rt.sec = sec; rt.tot = 0;
        if (rt.src.size > 20000) rt.src.clear();
        for (const s of rt.src.values()) s.pps = 0;
      }
      const w10 = Math.floor(now / 10000);
      let s = rt.src.get(pkt.srcIp);
      if (!s) { s = { pps: 0, ports: new Set(), w: w10, logins: 0 }; rt.src.set(pkt.srcIp, s); }
      if (s.w !== w10) { s.w = w10; s.ports.clear(); s.logins = 0; }
      s.pps++; rt.tot++;
      s.ports.add(pkt.port);
      const pay = pkt.payload || {};
      let hit = null;
      if (s.ports.size >= p.scanPorts) hit = ['scan', 'ポートスキャン'];
      else if (s.pps >= p.floodPps) hit = ['flood', 'フラッド攻撃'];
      if ((pay.path === '/login' || pkt.port === 22) && ++s.logins >= p.loginPer10s) hit = ['bruteforce', 'パスワード総当たり'];
      if (pay.attack === 'sqli' && Math.random() < 0.8) hit = ['sqli', 'SQLインジェクション'];
      if (rt.tot === p.ddosPps) sim.alert(node, 'ddos', `IDS: 異常な大量トラフィック (${p.ddosPps}+ pps) — 分散型 DDoS の可能性`);
      if (hit) {
        sim.alert(node, hit[0], `IDS: ${hit[1]}を検知 (src ${pkt.srcIp})`);
        if (p.mode === 'ips') {
          if (!rt.blockList.has(pkt.srcIp)) sim.logOnce('ipsb' + node.id, 2000, 'info', `👁 ${node.name}: ${pkt.srcIp} を ${p.blockSec}秒間 遮断`);
          rt.blockList.set(pkt.srcIp, now + p.blockSec * 1000);
          sim.block(node, pkt, 'IPS: 自動遮断');
          return false;
        }
      }
      return true;
    },
    badge(node) { const a = node.rt.last?.alerts; return a ? `⚠${a}` : null; },
    stats(sim, node) {
      return [['アラート (直近1秒)', node.rt.last?.alerts || 0], ['遮断中のIP数', node.rt.blockList ? node.rt.blockList.size : 0], ['遮断 (直近1秒)', node.rt.last?.blk || 0]];
    },
  },

  // ---- サーバ
  web: {
    ...Server,
    label: 'Webサーバ', icon: '🖥', color: '#4ea1ff', cat: 'server', prefix: 'web',
    desc: 'アプリケーションサーバ。ワーカーが待ち行列から順にリクエストを処理し、必要に応じて上流 (DB/キャッシュ) を呼び出します。',
    defaults: { workers: 8, serviceMs: 15, queueLimit: 200, ports: '80,443,22', synBacklog: 512, crashOnOverload: false, autoRestartMs: 0, upstream: '', upstreamRatio: 0.8, upstreamTimeoutMs: 1000, vulnerable: false, weakPassword: false },
    schema: [
      ...S_SERVER, ...S_UPSTREAM,
      { k: 'upstreamRatio', l: '上流を呼び出す割合', t: 'ratio' },
      { k: 'vulnerable', l: '⚠ SQLインジェクション脆弱性あり (未パッチ)', t: 'bool' },
      { k: 'weakPassword', l: '⚠ 弱いパスワード (総当たりで突破される)', t: 'bool' },
    ],
    needsUpstream(sim, node, pkt) { return !!node.props.upstream && (pkt.payload?.attack === 'sqli' || Math.random() < node.props.upstreamRatio); },
  },
  cache: {
    ...Server,
    label: 'キャッシュ', icon: '⚡', color: '#ffd166', cat: 'server', prefix: 'cache',
    desc: 'インメモリキャッシュ。ヒットすれば高速に応答し、ミス時のみ上流 (DB) へ問い合わせます。再起動直後は空 (コールド) です。',
    defaults: { workers: 32, serviceMs: 0.5, queueLimit: 1000, ports: '6379', synBacklog: 4096, crashOnOverload: false, autoRestartMs: 0, upstream: '', upstreamTimeoutMs: 1000, hitRatio: 0.9, warmupMs: 20000 },
    schema: [
      ...S_SERVER, ...S_UPSTREAM,
      { k: 'hitRatio', l: 'キャッシュヒット率 (温まった後)', t: 'ratio' },
      { k: 'warmupMs', l: 'ウォームアップ時間 (ms, 0=即座に温まる)', t: 'num', min: 0, max: 600000, step: 1000 },
    ],
    needsUpstream(sim, node) { return Math.random() >= effHit(sim, node); },
    stats(sim, node) { return [...Server.stats(sim, node), ['現在のヒット率', fmtPct(effHit(sim, node))]]; },
  },
  db: {
    ...Server,
    label: 'データベース', icon: '🗄', color: '#b392f0', cat: 'server', prefix: 'db',
    desc: 'データベース。処理が重く、全体のボトルネックになりやすい部品です。',
    defaults: { workers: 8, serviceMs: 10, queueLimit: 200, ports: '5432', synBacklog: 1024, crashOnOverload: false, autoRestartMs: 0 },
    schema: S_SERVER,
  },
  raft: {
    label: 'Raft ノード', icon: '🗳', color: '#ffa94d', cat: 'server', prefix: 'r', forwards: false,
    desc: 'Raft 合意アルゴリズムで動く分散KVストアのノード。同じクラスタ名のノード同士でリーダー選出とログ複製を行います。',
    defaults: { cluster: 'kv', electionMinMs: 150, electionMaxMs: 300, heartbeatMs: 50, ports: '7000,80', autoRestartMs: 0 },
    schema: [
      { k: 'cluster', l: 'クラスタ名', t: 'text' },
      { k: 'electionMinMs', l: '選挙タイムアウト 最小 (ms)', t: 'num', min: 10, max: 60000, step: 10 },
      { k: 'electionMaxMs', l: '選挙タイムアウト 最大 (ms)', t: 'num', min: 10, max: 60000, step: 10 },
      { k: 'heartbeatMs', l: 'ハートビート間隔 (ms)', t: 'num', min: 5, max: 60000, step: 5 },
      { k: 'autoRestartMs', l: '自動再起動 (ms, 0=無効)', t: 'num', min: 0, max: 600000, step: 500 },
    ],
    init(sim, node) {
      if (!node.persist) node.persist = { term: 0, votedFor: null, log: [] };
      Object.assign(node.rt, { role: 'follower', leaderId: null, commit: 0, applied: 0, kv: {}, votes: new Set(), next: new Map(), match: new Map(), tok: 0, hbTok: 0, waiting: new Map(), proxy: new Map() });
      raftTimer(sim, node);
    },
    receive(sim, node, pkt) {
      const rt = node.rt;
      switch (pkt.kind) {
        case 'raft': raftMsg(sim, node, pkt); break;
        case 'http': raftClient(sim, node, pkt); break;
        case 'hc': sim.reply(node, pkt, 'hc-ok'); break;
        case 'resp': {
          const orig = rt.proxy.get(pkt.corr);
          if (orig) { rt.proxy.delete(pkt.corr); sim.reply(node, orig, 'resp', { status: pkt.status }); }
          break;
        }
      }
    },
    util(node) { return node.rt.role === 'leader' ? 0.3 : 0.05; },
    badge(node) { const r = node.rt; return (r.role === 'leader' ? '★L' : r.role === 'candidate' ? 'C' : 'F') + ' t' + node.persist.term; },
    stats(sim, node) {
      const rt = node.rt, ps = node.persist || { log: [] };
      const roles = { leader: '★ リーダー', candidate: '候補者', follower: 'フォロワー' };
      return [
        ['役割', roles[rt.role] || '—'], ['term', ps.term], ['認識しているリーダー', sim.nodes.get(rt.leaderId)?.name || '不明'],
        ['ログ長 / commitIndex', `${ps.log.length} / ${rt.commit}`], ['KV のキー数', rt.kv ? Object.keys(rt.kv).length : 0],
      ];
    },
  },
};

export const CATEGORIES = [
  ['traffic', 'トラフィック'],
  ['net', 'ネットワーク'],
  ['sec', 'セキュリティ'],
  ['server', 'サーバ / ストレージ'],
];
