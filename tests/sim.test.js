// エンジンのヘッドレステスト: node tests/sim.test.js
import { World } from '../js/sim.js';
import { LABS } from '../js/scenarios.js';

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✖ ') + msg); if (!cond) failed++; };

function runLab(id, secs, tweak) {
  const lab = LABS.find((l) => l.id === id);
  const w = new World();
  lab.build(w);
  w.resetRuntime();
  for (const e of lab.timeline || []) w.schedule(e.at * 1000, () => e.run(w));
  const goals = lab.goals.map((g) => ({ ...g, streak: 0, done: false }));
  w.onRoll = () => { for (const g of goals) { if (g.done) continue; g.streak = g.check(w) ? g.streak + 1 : 0; if (g.streak >= g.hold) g.done = true; } };
  tweak?.(w);
  const t0 = Date.now();
  for (let t = 0; t < secs * 1000; t += 100) w.runUntil(t + 100);
  return { w, goals, ms: Date.now() - t0 };
}
const sum = (r) => { const s = r.w.stats(5); return `sr=${s.sr?.toFixed(3)} rps=${s.rps.toFixed(0)} p99=${s.p99?.toFixed(0)} breach=${r.w.totals.breach} (${r.ms}ms)`; };

console.log('sandbox');
let r = runLab('sandbox', 30); console.log('  ' + sum(r));
ok(r.goals[0].done, 'sandbox: 平常時は成功率99%');

console.log('net101');
r = runLab('net101', 10); ok(r.w.stats(5).sr === 0 || r.w.stats(5).sr === null, 'net101: 未接続なら通信不可 ' + sum(r));
r = runLab('net101', 30, (w) => { const a = w.byName('rt-a'), b = w.byName('rt-b'), c = w.byName('rt-c'); w.addLink(a.id, b.id); w.addLink(a.id, c.id, { lat: 10 }); w.addLink(c.id, b.id, { lat: 10 }); w.schedule(12000, () => w.setLinkUp(w.linkBetween(a.id, b.id), false)); });
console.log('  ' + sum(r)); ok(r.goals[0].done && r.goals[2].done && r.goals[3].done, 'net101: 接続+冗長化+切断耐性');

console.log('ddos');
r = runLab('ddos', 40); console.log('  無防備: ' + sum(r)); ok(r.w.stats(5).sr < 0.9, 'ddos: 無防備だと正規ユーザが失敗する');
r = runLab('ddos', 45, (w) => { const isp = w.byName('isp'), edge = w.byName('edge'); const fw = w.addNode('firewall', 250, 0); w.removeLink(w.linkBetween(isp.id, edge.id).id); w.addLink(isp.id, fw.id); w.addLink(fw.id, edge.id); fw.props.rateLimit = 2; });
console.log('  FWレート制限: ' + sum(r) + ' atkBlock=' + r.w.stats(5).atkBlockRate?.toFixed(2)); ok(r.goals[0].done && r.goals[1].done, 'ddos: レート制限で防御');
r = runLab('ddos', 45, (w) => { const isp = w.byName('isp'), edge = w.byName('edge'); const f = w.addNode('waf', 250, 0, { props: { botChallenge: true } }); w.removeLink(w.linkBetween(isp.id, edge.id).id); w.addLink(isp.id, f.id); w.addLink(f.id, edge.id); w.byName('botnet').props.bots = 5000; });
console.log('  WAFチャレンジ: ' + sum(r)); ok(r.goals[2].done, 'ddos: Bot5000でもWAFで防御');

console.log('intrusion');
r = runLab('intrusion', 75); console.log('  無防備: ' + sum(r)); ok(r.w.totals.breach > 0, 'intrusion: 無防備だと侵害される');
r = runLab('intrusion', 75, (w) => { const isp = w.byName('isp'), edge = w.byName('edge'); const ids = w.addNode('ids', 230, 0, { props: { mode: 'ips' } }); w.removeLink(w.linkBetween(isp.id, edge.id).id); w.addLink(isp.id, ids.id); w.addLink(ids.id, edge.id); w.byName('web').props.vulnerable = false; });
console.log('  IPS+パッチ: ' + sum(r) + ' alerts=' + JSON.stringify(r.w.totals.alerts)); ok(r.goals.every((g) => g.done), 'intrusion: IPS+パッチで全ゴール ' + r.goals.map((g) => g.done ? 'o' : 'x').join(''));

console.log('loadtest');
r = runLab('loadtest', 95); console.log('  そのまま: ' + sum(r)); ok(!r.goals[1].done, 'loadtest: 初期構成では1000rps未達');
r = runLab('loadtest', 100, (w) => { const web = w.byName('web1'); for (let i = 0; i < 4; i++) w.cloneNode(web); const db = w.byName('db'); db.props.workers = 16; });
console.log('  スケール後: ' + sum(r)); ok(r.goals[0].done && r.goals[1].done, 'loadtest: スケールアウトで達成');

console.log('failover');
r = runLab('failover', 92); console.log('  そのまま: ' + sum(r)); ok(!r.goals[0].done, 'failover: HC無効だとエラー');
r = runLab('failover', 92, (w) => { const lb = w.byName('lb'); lb.props.healthCheck = true; lb.props.retry = true; for (const n of w.nodes.values()) if (n.type === 'web') n.props.autoRestartMs = 20000; });
console.log('  対策後: ' + sum(r)); ok(r.goals.every((g) => g.done), 'failover: 対策で全ゴール ' + r.goals.map((g) => g.done ? 'o' : 'x').join(''));

console.log('raft');
r = runLab('raft', 70); console.log('  ' + sum(r) + ' elections=' + r.w.totals.elections + ' leaderChanges=' + r.w.totals.leaderChanges);
for (const n of r.w.nodes.values()) if (n.type === 'raft') console.log(`    ${n.name} ${n.rt.role} term=${n.persist.term} log=${n.persist.log.length} commit=${n.rt.commit}`);
ok(r.goals.every((g) => g.done), 'raft: 全ゴール ' + r.goals.map((g) => g.done ? 'o' : 'x').join(''));

console.log('cascade');
r = runLab('cascade', 65); console.log('  そのまま: ' + sum(r) + ' dbq=' + r.w.byName('db').rt.queue.length); ok(!r.goals[0].done, 'cascade: 何もしないと崩壊');
r = runLab('cascade', 65, (w) => { const u = w.byName('users'); u.props.retries = 1; u.props.retryBackoffMs = 200; const db = w.byName('db'); db.props.workers = 12; w.byName('cache').props.warmupMs = 0; });
console.log('  対策後: ' + sum(r)); ok(r.goals.every((g) => g.done), 'cascade: 対策で全ゴール ' + r.goals.map((g) => g.done ? 'o' : 'x').join(''));

console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
