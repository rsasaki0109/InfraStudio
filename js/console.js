// コンソール (ping / traceroute / 障害注入コマンドなど)
import { TYPES, raftPut } from './nodetypes.js';
import { fmtPct, fmtMs } from './util.js';

const HELP = `コマンド一覧  ( [from <ノード>] で送信元を指定。省略時は選択中ノードか最初のクライアント )
  ping <宛先> [-c 回数] [from <送信元>]   ICMP Echo で疎通確認
  traceroute <宛先> [from <送信元>]       経路上のルータを表示
  route <ノード>                          ルーティング表を表示
  nodes                                   ノード一覧
  kill <ノード> / revive <ノード> / restart <ノード>
  cut <ノードA> <ノードB> / restore <ノードA> <ノードB>     リンクの切断・復旧
  partition <a,b,...> <c,d,...>           論理的なネットワーク分断 (heal で解消)
  heal                                    分断を解消し、切断中のリンクも全て復旧
  load <クライアント> <rps>               負荷を変更
  attack <攻撃者> <手法> [rate]           httpflood|synflood|portscan|bruteforce|sqli
  attack stop <攻撃者>
  raft                                    Raft クラスタの状態
  raft put <key> <value>                  リーダーに書き込み
  chaos on|off                            Chaos Monkey
  stats                                   直近10秒の統計
  speed <倍率> / pause / play / clear`;

export class Console {
  constructor(app, out, input) {
    this.app = app; this.out = out; this.input = input;
    this.hist = []; this.hi = 0;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const line = input.value.trim();
        input.value = '';
        if (line) { this.hist.push(line); this.hi = this.hist.length; this.exec(line); }
      } else if (e.key === 'ArrowUp') { if (this.hi > 0) input.value = this.hist[--this.hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { this.hi = Math.min(this.hist.length, this.hi + 1); input.value = this.hist[this.hi] || ''; e.preventDefault(); }
    });
    this.print('InfraStudio コンソール — help でコマンド一覧', 'dim');
  }
  get w() { return this.app.world; }
  print(text, cls) {
    const d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = text;
    this.out.appendChild(d);
    while (this.out.childNodes.length > 600) this.out.firstChild.remove();
    this.out.scrollTop = this.out.scrollHeight;
  }
  node(name) {
    const n = this.w.byName(name);
    if (!n) this.print(`ノード "${name}" が見つかりません`, 'err');
    return n;
  }
  defaultSrc() {
    const s = this.app.sel;
    if (s?.kind === 'node') { const n = this.w.nodes.get(s.id); if (n && !TYPES[n.type].forwards) return n; }
    return [...this.w.nodes.values()].find((n) => n.type === 'client') || [...this.w.nodes.values()][0];
  }
  parseFrom(args) {
    const i = args.indexOf('from');
    if (i >= 0) { const n = this.node(args[i + 1]); args.splice(i, 2); return n; }
    return this.defaultSrc();
  }
  warnPaused() { if (!this.app.playing) this.print('(シミュレーションが一時停止中です。▶ で再生すると結果が表示されます)', 'dim'); }

  exec(line) {
    this.print('$ ' + line, 'cmd');
    const args = line.split(/\s+/);
    const cmd = args.shift().toLowerCase();
    const w = this.w;
    try {
      switch (cmd) {
        case 'help': case '?': this.print(HELP); break;
        case 'clear': this.out.innerHTML = ''; break;
        case 'nodes':
          for (const n of w.nodes.values()) this.print(`${n.rt.alive ? '●' : '✕'} ${n.name.padEnd(10)} ${TYPES[n.type].label.padEnd(10)} ${n.ip.padEnd(15)} 使用率 ${fmtPct(n.rt.last.util)}`);
          break;
        case 'ping': {
          const src = this.parseFrom(args);
          let count = 4;
          const ci = args.indexOf('-c');
          if (ci >= 0) { count = Math.max(1, Math.min(100, Number(args[ci + 1]) || 4)); args.splice(ci, 2); }
          const dst = this.node(args[0]);
          if (src && dst) this.ping(src, dst, count);
          break;
        }
        case 'traceroute': case 'tracert': case 'tr': {
          const src = this.parseFrom(args);
          const dst = this.node(args[0]);
          if (src && dst) this.trace(src, dst);
          break;
        }
        case 'route': {
          const n = this.node(args[0] || this.defaultSrc()?.name);
          if (!n) break;
          this.print(`${n.name} のルーティング表 (宛先 → 次ホップ):`);
          const tbl = w.routes.get(n.id);
          if (!tbl || !tbl.size) { this.print('  (経路なし)'); break; }
          for (const [dst, nh] of tbl) this.print(`  ${w.nodes.get(dst).name.padEnd(10)} → ${w.nodes.get(nh).name}`);
          break;
        }
        case 'kill': { const n = this.node(args[0]); if (n) w.crash(n, 'コンソールから停止'); break; }
        case 'revive': { const n = this.node(args[0]); if (n) w.revive(n); break; }
        case 'restart': { const n = this.node(args[0]); if (n) w.restart(n); break; }
        case 'cut': case 'restore': {
          const a = this.node(args[0]), b = this.node(args[1]);
          if (!a || !b) break;
          const l = w.linkBetween(a.id, b.id);
          if (!l) { this.print('その2ノード間にリンクはありません', 'err'); break; }
          w.setLinkUp(l, cmd === 'restore');
          break;
        }
        case 'partition': {
          if (args.length < 2) { this.print('使い方: partition r1,r2 r3,r4,r5', 'err'); break; }
          const groups = args.map((g) => g.split(',').filter(Boolean).map((x) => this.w.byName(x)));
          if (groups.some((g) => g.some((n) => !n))) { this.print('不明なノードが含まれています', 'err'); break; }
          w.setPartition(groups.map((g) => g.map((n) => n.id)));
          break;
        }
        case 'heal':
          if (w.partition) w.setPartition(null);
          for (const l of w.links.values()) if (!l.up) w.setLinkUp(l, true);
          break;
        case 'load': {
          const n = this.node(args[0]);
          if (n && n.type === 'client') { n.props.rps = Number(args[1]) || 0; this.print(`${n.name}: ${n.props.rps} req/s`, 'ok'); this.app.refresh(); }
          break;
        }
        case 'attack': {
          if (args[0] === 'stop') { const n = this.node(args[1]); if (n) n.props.active = false; this.app.refresh(); break; }
          const n = this.node(args[0]);
          if (!n || n.type !== 'attacker') { this.print('攻撃者ノードを指定してください', 'err'); break; }
          const kinds = ['httpflood', 'synflood', 'portscan', 'bruteforce', 'sqli'];
          if (args[1] && !kinds.includes(args[1])) { this.print('手法: ' + kinds.join(' | '), 'err'); break; }
          if (args[1]) n.props.attack = args[1];
          if (args[2]) n.props.rate = Number(args[2]) || n.props.rate;
          n.props.active = true;
          this.app.refresh();
          break;
        }
        case 'raft': {
          const rs = [...w.nodes.values()].filter((n) => n.type === 'raft');
          if (!rs.length) { this.print('Raft ノードがありません', 'err'); break; }
          if (args[0] === 'put') {
            const ld = rs.find((n) => n.rt.alive && n.rt.role === 'leader');
            if (!ld) { this.print('リーダーがいません (選挙中かクォーラム不足)', 'err'); break; }
            raftPut(w, ld, args[1] || 'key', args[2] ?? '1');
            this.print(`${ld.name} (リーダー) のログに追記しました。過半数に複製されるとコミットされます。`, 'ok');
            break;
          }
          this.print('ノード   役割        term  ログ長  commit  KV');
          for (const n of rs) {
            const role = !n.rt.alive ? '停止' : n.rt.role === 'leader' ? '★リーダー' : n.rt.role === 'candidate' ? '候補者' : 'フォロワー';
            this.print(`${n.name.padEnd(8)} ${role.padEnd(10)} ${String(n.persist?.term ?? '-').padStart(4)}  ${String(n.persist?.log.length ?? '-').padStart(6)}  ${String(n.rt.commit ?? '-').padStart(6)}  ${n.rt.kv ? Object.keys(n.rt.kv).length : '-'}`);
          }
          break;
        }
        case 'chaos': w.settings.chaos = args[0] !== 'off'; this.print('Chaos Monkey: ' + (w.settings.chaos ? 'ON' : 'OFF'), 'ok'); this.app.refresh(); break;
        case 'stats': {
          const s = w.stats(10);
          this.print(`直近10秒: 送信 ${s.sent} / 成功 ${s.ok} / 失敗 ${s.err} (タイムアウト ${s.to}) / リトライ ${s.retries}`);
          this.print(`成功率 ${fmtPct(s.sr)} / 成功 ${s.rps.toFixed(1)} req/s / p50 ${fmtMs(s.p50)} / p99 ${fmtMs(s.p99)}`);
          this.print(`攻撃 ${s.atk} パケット (遮断率 ${fmtPct(s.atkBlockRate)}) / 侵害 ${s.breach}`);
          break;
        }
        case 'speed': this.app.setSpeed(Number(args[0]) || 1); break;
        case 'pause': this.app.setPlaying(false); break;
        case 'play': this.app.setPlaying(true); break;
        default: this.print(`不明なコマンド: ${cmd} (help で一覧)`, 'err');
      }
    } catch (e) {
      this.print('エラー: ' + e.message, 'err');
    }
  }

  ping(src, dst, count) {
    const w = this.w;
    w.totals.pings++;
    this.print(`PING ${dst.name} (${dst.ip}) from ${src.name} (${src.ip})`);
    this.warnPaused();
    let i = 0, okN = 0;
    const rtts = [];
    const send = () => {
      if (i >= count) return;
      const seq = ++i;
      const pk = w.send(src, dst.id, 'icmp-echo', {});
      const t0 = w.now;
      let done = false;
      const end = () => {
        if (seq === count) this.print(`--- ${dst.name} ping 統計: ${count} 送信, ${okN} 受信, ${Math.round((1 - okN / count) * 100)}% ロス${rtts.length ? `, rtt 平均 ${(rtts.reduce((a, b) => a + b, 0) / rtts.length).toFixed(1)} ms` : ''}`, okN ? 'ok' : 'err');
      };
      w.probes.set(pk.id, (r) => {
        if (done) return;
        done = true; w.probes.delete(pk.id);
        if (r.kind === 'icmp-reply') { okN++; rtts.push(w.now - t0); this.print(`  応答 from ${dst.ip}: seq=${seq} ttl=${r.ttl} time=${(w.now - t0).toFixed(1)} ms`); }
        else this.print(`  seq=${seq}: ${r.payload?.hop} で TTL 超過`, 'err');
        end();
      });
      w.at(2000, () => { if (!done) { done = true; w.probes.delete(pk.id); this.print(`  seq=${seq}: タイムアウト`, 'err'); end(); } });
      w.at(1000, send);
    };
    send();
  }

  trace(src, dst) {
    const w = this.w;
    w.totals.traceroutes++;
    this.print(`traceroute to ${dst.name} (${dst.ip}) from ${src.name}, 最大 15 ホップ`);
    this.warnPaused();
    const res = [];
    let printed = 0, finished = false;
    const ids = [];
    const flush = () => {
      while (!finished && res[printed + 1]) {
        printed++;
        const r = res[printed];
        if (r.timeout) this.print(`  ${String(printed).padStart(2)}  * * *`);
        else this.print(`  ${String(printed).padStart(2)}  ${r.name.padEnd(10)} (${r.ip})  ${r.rtt.toFixed(1)} ms`, r.reached ? 'ok' : undefined);
        if (r.reached || printed >= 15) { finished = true; ids.forEach((id) => w.probes.delete(id)); }
      }
    };
    for (let ttl = 1; ttl <= 15; ttl++) {
      const pk = w.send(src, dst.id, 'icmp-echo', { ttl });
      const t0 = w.now;
      ids.push(pk.id);
      w.probes.set(pk.id, (r) => {
        if (res[ttl]) return;
        const reached = r.kind === 'icmp-reply';
        const hop = reached ? dst : w.byName(r.payload?.hop);
        res[ttl] = { name: hop?.name || '?', ip: hop?.ip || r.srcIp, rtt: w.now - t0, reached };
        flush();
      });
      w.at(2000, () => { if (!res[ttl]) { res[ttl] = { timeout: true }; flush(); } });
    }
  }
}
