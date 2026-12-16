// 実験ラボ (シナリオ) の定義
// goal: { text, hold: 連続で満たすべき秒数, check(w) }  ※ 一度達成すると達成済みのまま
// timeline: { at: 秒, msg, run(w) }

const sr = (w, s = 5) => w.stats(s).sr;
const N = (w, name) => w.byName(name);
const L = (w, name) => [...w.links.values()].find((l) => l.name === name);
const histSum = (w, key, from, to) => w.history.filter((h) => h.t > from && h.t <= to).reduce((a, h) => a + h[key], 0);

function mk(w) {
  return {
    n: (type, name, x, y, props = {}) => w.addNode(type, x, y, { name, props }),
    l: (a, b, o = {}) => w.addLink(a.id, b.id, o),
  };
}

export const LABS = [
  // ------------------------------------------------------------------
  {
    id: 'sandbox', cat: '🧪 フリー', title: 'フリー実験室：3層 Web アプリ',
    desc: `<p>ユーザ → ルータ → ロードバランサ → Webサーバ×2 → DB という典型的な 3 層構成です。
      自由に部品を追加・削除・接続して挙動を観察しましょう。</p>
      <ul><li>ノードをクリックすると右パネルで設定を変更できます (処理時間・ワーカー数・障害注入など)</li>
      <li><b>Shift + ドラッグ</b> (または「🔗接続」ツール) でノード同士をリンク</li>
      <li>部品をリンクの上にドロップすると、そのリンクの途中に挿入されます</li></ul>`,
    build(w) {
      const { n, l } = mk(w);
      const users = n('client', 'users', -60, 0, { target: 'lb', rps: 150, users: 500 });
      const gw = n('router', 'gw', 110, 0);
      const lb = n('lb', 'lb', 270, 0);
      const w1 = n('web', 'web1', 440, -90, { upstream: 'db' });
      const w2 = n('web', 'web2', 440, 90, { upstream: 'db' });
      const db = n('db', 'db', 620, 0);
      l(users, gw, { lat: 15, bw: 50000 }); l(gw, lb, { bw: 50000 }); l(lb, w1); l(lb, w2); l(w1, db); l(w2, db);
    },
    goals: [
      { text: '成功率 99% 以上を 20 秒維持する', hold: 20, check: (w) => sr(w) >= 0.99 },
      { text: 'Web サーバを 1 台停止させても成功率 95% 以上を保つ (10秒)', hold: 10, check: (w) => [...w.nodes.values()].some((n) => n.type === 'web' && !n.rt.alive) && sr(w) >= 0.95 },
      { text: '負荷を 1000 req/s に上げても成功率 99%・p99 < 200ms (10秒)', hold: 10, check: (w) => { const s = w.stats(5); return s.rps >= 950 && s.sr >= 0.99 && s.p99 < 200; } },
    ],
    hints: ['users の「リクエスト/秒」を 1000 に上げると、どこがボトルネックになるでしょう？', 'Web サーバの「📦 スケールアウト」で同じサーバを増やせます。', 'DB の前にキャッシュを置くと DB の負荷が下がります。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'net101', cat: '🌐 ネットワーク', title: 'ネットワーク構築入門：拠点をつなげ',
    desc: `<p>拠点 A の PC から拠点 B のサーバ <b>srv</b> へ通信したいのですが、ルータ同士がつながっていません。</p>
      <ol><li><b>rt-a</b> と <b>rt-b</b> を <b>Shift + ドラッグ</b> で接続して通信を開通させましょう。</li>
      <li>下の「⌨ コンソール」で <code>ping srv</code> や <code>traceroute srv</code> を実行してみましょう。</li>
      <li><b>rt-c</b> を使って迂回路を作り、どのリンクが切れても通信が続く冗長構成にしましょう。</li>
      <li>リンクをクリックして「切断」し、経路が自動で切り替わる様子 (ルーティングの再収束) を観察しましょう。</li></ol>`,
    build(w) {
      const { n, l } = mk(w);
      const pc = n('client', 'pc-a', -60, 0, { target: 'srv', rps: 10, users: 1, timeoutMs: 1000 });
      const swa = n('switch', 'sw-a', 90, 0);
      const rta = n('router', 'rt-a', 240, 0);
      n('router', 'rt-c', 400, -160);
      const rtb = n('router', 'rt-b', 560, 0);
      const swb = n('switch', 'sw-b', 710, 0);
      const srv = n('web', 'srv', 860, 0, { upstream: '' });
      l(pc, swa, { lat: 1 }); l(swa, rta, { lat: 1 }); l(rtb, swb, { lat: 1 }); l(swb, srv, { lat: 1 });
    },
    goals: [
      { text: 'rt-a と rt-b を接続し、srv への通信を成功させる (成功率95%・5秒)', hold: 5, check: (w) => sr(w) >= 0.95 },
      { text: 'コンソールで ping と traceroute を実行する', hold: 1, check: (w) => w.totals.pings > 0 && w.totals.traceroutes > 0 },
      { text: 'rt-c を使い rt-a〜rt-b 間を冗長化する (どのリンク1本が切れても到達可能)', hold: 1, check: (w) => { const a = N(w, 'rt-a'), b = N(w, 'rt-b'); return a && b && w.linkRedundant(a.id, b.id); } },
      { text: 'リンクを 1 本切断した状態で成功率 90% 以上を保つ (10秒)', hold: 10, check: (w) => [...w.links.values()].some((l) => !l.up) && sr(w) >= 0.9 },
    ],
    hints: ['リンクをクリックすると遅延・帯域・パケットロスを設定できます。', 'ルーティングは「遅延の合計が最小の経路」を選びます。迂回路の遅延を大きくすると予備経路になります。', '画面右の設定 (何も選択していない状態) で「ルーティング収束時間」を変えると、切断時の瞬断の長さが変わります。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'ddos', cat: '⚔ サイバー攻防', title: 'DDoS 攻撃からサービスを守れ',
    desc: `<p>10 秒後、<b>botnet</b> (300 台の Bot) が Web サーバに 3000 req/s の HTTP フラッド攻撃を仕掛けてきます。
      Web サーバの処理能力は約 800 req/s しかありません。</p>
      <p>正規ユーザ (<b>users</b>) への影響を抑えつつ攻撃を遮断しましょう。</p>
      <ul><li>パレットから <b>ファイアウォール</b> や <b>WAF</b> を <b>isp⇔edge のリンク上にドロップ</b>すると経路に挿入できます</li>
      <li>FW の「送信元IPごとのレート制限」は有効？ Bot が 5000 台に増えたら？</li></ul>`,
    build(w) {
      const { n, l } = mk(w);
      const users = n('client', 'users', -60, 130, { target: 'web', rps: 80, users: 200 });
      const bot = n('attacker', 'botnet', -60, -130, { target: 'web', attack: 'httpflood', rate: 3000, bots: 300, active: false });
      const isp = n('router', 'isp', 130, 0);
      const edge = n('router', 'edge', 360, 0);
      const web = n('web', 'web', 560, 0, { workers: 16, serviceMs: 20, queueLimit: 200, upstream: '' });
      l(users, isp, { lat: 10, bw: 50000 }); l(bot, isp, { lat: 10, bw: 50000 });
      l(isp, edge, { lat: 5, bw: 20000, name: 'uplink' }); l(edge, web, { lat: 1, bw: 20000 });
    },
    timeline: [{ at: 10, msg: '🔥 botnet が HTTP フラッド攻撃を開始しました (3000 req/s)', run: (w) => { N(w, 'botnet').props.active = true; } }],
    goals: [
      { text: '攻撃中も正規ユーザの成功率 95% 以上を 20 秒維持', hold: 20, check: (w) => N(w, 'botnet')?.props.active && sr(w) >= 0.95 },
      { text: '攻撃トラフィックの 75% 以上を遮断する (10秒)', hold: 10, check: (w) => (w.stats(5).atkBlockRate ?? 0) >= 0.75 },
      { text: '【上級】Bot 数を 5000 に増やしても成功率 95% を維持 (10秒)', hold: 10, check: (w) => { const b = N(w, 'botnet'); return b && b.props.active && b.props.bots >= 5000 && sr(w) >= 0.95; } },
    ],
    hints: ['正規ユーザは 200 人で 1 人あたり約 0.4 req/s、Bot は 1 台あたり約 10 req/s です。IP 単位のレート制限をいくつにすべき？', 'Bot 数が増えると 1 台あたりのレートが下がり、IP 単位の制限をすり抜けます。WAF の「Bot チャレンジ」を試しましょう。', '「メトリクス」タブのドロップ理由で、正規通信を誤って遮断していないか確認できます。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'intrusion', cat: '⚔ サイバー攻防', title: '侵入を阻止せよ：スキャン→総当たり→SQLi',
    desc: `<p>攻撃者 <b>hacker</b> が段階的に攻撃してきます。Web サーバは脆弱性だらけ (未パッチの SQLi、弱いパスワード、SSH 公開) です。</p>
      <ul><li>5 秒〜: ポートスキャン (偵察)</li><li>20 秒〜: SSH (22番) へのパスワード総当たり</li><li>45 秒〜: SQL インジェクション</li></ul>
      <p>IDS / ファイアウォール / WAF を配置し、設定を工夫して侵害ゼロを目指しましょう。サーバの脆弱性を直接直す (パッチ適用) のも正攻法です。</p>`,
    build(w) {
      const { n, l } = mk(w);
      const users = n('client', 'users', -60, 130, { target: 'web', rps: 30, users: 100 });
      const hk = n('attacker', 'hacker', -60, -130, { target: 'web', attack: 'portscan', rate: 200, active: false, port: 22 });
      const isp = n('router', 'isp', 120, 0);
      const edge = n('router', 'edge', 340, 0);
      const web = n('web', 'web', 520, 0, { upstream: 'db', upstreamRatio: 0.5, vulnerable: true, weakPassword: true });
      const db = n('db', 'db', 700, 0);
      l(users, isp, { lat: 10 }); l(hk, isp, { lat: 10 }); l(isp, edge, { lat: 5 }); l(edge, web, { lat: 1 }); l(web, db, { lat: 1 });
    },
    timeline: [
      { at: 5, msg: '🔍 hacker がポートスキャンを開始', run: (w) => Object.assign(N(w, 'hacker').props, { attack: 'portscan', rate: 200, active: true }) },
      { at: 20, msg: '🔑 hacker が SSH (22番) へのパスワード総当たりを開始', run: (w) => Object.assign(N(w, 'hacker').props, { attack: 'bruteforce', rate: 40, port: 22, active: true }) },
      { at: 45, msg: '💉 hacker が SQL インジェクションを開始', run: (w) => Object.assign(N(w, 'hacker').props, { attack: 'sqli', rate: 20, active: true }) },
    ],
    goals: [
      { text: 'IDS でポートスキャンを検知する', hold: 1, check: (w) => (w.totals.alerts.scan || 0) > 0 },
      { text: '総当たりフェーズ (20〜45秒) を侵害ゼロで乗り切る', hold: 1, check: (w) => w.now >= 46000 && histSum(w, 'breach', 20, 46) === 0 },
      { text: 'SQLi フェーズ (45〜70秒) を侵害ゼロで乗り切る', hold: 1, check: (w) => w.now >= 71000 && histSum(w, 'breach', 45, 71) === 0 },
      { text: '正規ユーザの成功率 95% 以上を維持 (15秒)', hold: 15, check: (w) => sr(w, 10) >= 0.95 },
    ],
    hints: ['IDS を isp⇔edge のリンク上にドロップして挿入。モードを「IPS」にすると攻撃元を自動遮断します。', 'SSH をインターネットに公開する必要はありません。FW ルール: deny port=22', 'WAF は SQLi のシグネチャを検知して遮断します。', 'Web サーバの「SQLインジェクション脆弱性あり」のチェックを外す＝パッチ適用です。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'loadtest', cat: '📈 負荷試験', title: '負荷試験：1000 req/s に耐えろ',
    desc: `<p>負荷生成器 <b>loadgen</b> が 90 秒かけて 1200 req/s までリクエストを増やします。現状の構成 (Web×1, DB×1) では途中で破綻します。</p>
      <p>「📈 メトリクス」タブでスループット・レイテンシを観察し、ボトルネックを見つけて解消しましょう。</p>
      <ul><li>Web サーバの「📦 スケールアウト」で台数を増やせます (LB が自動で振り分け)</li>
      <li>キャッシュを Web と DB の間に入れるには、Web の「上流」をキャッシュに、キャッシュの「上流」を DB に設定します</li></ul>`,
    build(w) {
      const { n, l } = mk(w);
      const lg = n('client', 'loadgen', -80, 0, { target: 'lb', rps: 1200, pattern: 'ramp', rampSec: 90, users: 1000, timeoutMs: 2000 });
      const gw = n('router', 'gw', 80, 0);
      const lb = n('lb', 'lb', 240, 0, { algorithm: 'leastconn' });
      const web = n('web', 'web1', 420, 0, { workers: 8, serviceMs: 15, upstream: 'db', upstreamRatio: 0.8 });
      const db = n('db', 'db', 620, 0, { workers: 8, serviceMs: 10, queueLimit: 200 });
      l(lg, gw, { lat: 5, bw: 50000 }); l(gw, lb, { lat: 1, bw: 50000 }); l(lb, web, { lat: 1 }); l(web, db, { lat: 1 });
    },
    goals: [
      { text: '500 req/s を成功率 99% で処理する (10秒)', hold: 10, check: (w) => { const s = w.stats(5); return s.rps >= 480 && s.sr >= 0.99; } },
      { text: '1000 req/s を成功率 99%・p99 < 300ms で処理する (15秒)', hold: 15, check: (w) => { const s = w.stats(5); return s.rps >= 950 && s.sr >= 0.99 && s.p99 < 300; } },
      { text: 'DB の使用率 60% 未満で 1000 req/s を達成する (10秒)', hold: 10, check: (w) => { const s = w.stats(5); return s.rps >= 950 && s.sr >= 0.99 && [...w.nodes.values()].filter((n) => n.type === 'db').every((n) => n.rt.last.util < 0.6); } },
    ],
    hints: ['Web サーバは上流 (DB) の応答を待つ間もワーカーを占有します。DB が遅くなると Web も詰まります。', 'ノードの周りのリングは使用率です。赤いノードがボトルネック。', 'リセット (⟲) で負荷のランプアップを最初からやり直せます。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'failover', cat: '🔥 障害復旧', title: '障害復旧：可用性を守れ',
    desc: `<p>Web サーバ 3 台構成のサービスに、次々と障害が発生します。</p>
      <ul><li>15 秒: web2 がハードウェア障害で停止</li><li>40 秒: LB と web3 の間のケーブルが断線</li><li>65 秒: web1 がカーネルパニック</li></ul>
      <p>ロードバランサのヘルスチェックは<b>無効</b>になっています。冗長化・ヘルスチェック・自動再起動・リトライを駆使して可用性を守りましょう。</p>`,
    build(w) {
      const { n, l } = mk(w);
      const users = n('client', 'users', -80, 0, { target: 'lb', rps: 200, users: 500, timeoutMs: 1500 });
      const gw = n('router', 'gw', 80, 0);
      const lb = n('lb', 'lb', 240, 0, { healthCheck: false });
      const ws = [-110, 0, 110].map((y, i) => n('web', 'web' + (i + 1), 420, y, { workers: 8, serviceMs: 20, upstream: 'db', upstreamRatio: 0.5 }));
      const db = n('db', 'db', 600, 0, { workers: 16, serviceMs: 5 });
      l(users, gw, { lat: 5, bw: 50000 }); l(gw, lb, { lat: 1, bw: 50000 });
      ws.forEach((x, i) => { l(lb, x, { lat: 1, name: 'lb-web' + (i + 1) }); l(x, db, { lat: 1 }); });
    },
    timeline: [
      { at: 15, msg: '💥 web2 でハードウェア障害が発生', run: (w) => w.crash(N(w, 'web2'), 'ハードウェア障害') },
      { at: 40, msg: '✂ lb⇔web3 のケーブルが断線', run: (w) => { const l = L(w, 'lb-web3'); if (l) w.setLinkUp(l, false); } },
      { at: 65, msg: '💥 web1 でカーネルパニック', run: (w) => w.crash(N(w, 'web1'), 'カーネルパニック') },
    ],
    goals: [
      { text: 'web2 停止中も成功率 98% 以上を 10 秒維持', hold: 10, check: (w) => { const x = N(w, 'web2'); return x && !x.rt.alive && sr(w) >= 0.98; } },
      { text: 'web2 を復旧させる (手動または自動再起動)', hold: 1, check: (w) => w.now > 16000 && N(w, 'web2')?.rt.alive },
      { text: '90 秒経過時点で直近 30 秒の可用性 99% 以上', hold: 1, check: (w) => w.now >= 90000 && w.stats(30).sr >= 0.99 },
    ],
    hints: ['LB の「ヘルスチェック」を ON にすると、故障したサーバが自動でプールから外れます。', 'Web サーバの「自動再起動」を設定すると、障害から自動で回復します (supervisor / k8s の再起動ポリシー相当)。', 'LB の「失敗時に別のバックエンドへリトライ」で、ヘルスチェックが検知するまでの間のエラーも減らせます。', '「📦 スケールアウト」でサーバを増やして冗長度を上げるのも有効です。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'raft', cat: '🧩 分散システム', title: '分散合意 Raft：リーダー選出とネットワーク分断',
    desc: `<p>5 台の Raft ノードが 2 つのデータセンター (DC-A: r1,r2 / DC-B: r3,r4,r5) に分かれて分散 KV ストアを構成しています。
      ノード上の <b>★L</b> がリーダー、<b>t</b> は term (任期) です。オレンジ色の点が Raft のメッセージ (ハートビート・投票・ログ複製) です。</p>
      <ul><li>8 秒: 現在のリーダーに障害 → 新リーダーの選挙</li><li>30 秒: DC 間回線 (wan) が切断 → ネットワーク分断</li><li>55 秒: 回線復旧 → ログの整合</li></ul>
      <p>コンソールで <code>raft</code> と打つとクラスタの状態を表示できます。速度を 0.25x などに落として観察するのがおすすめです。</p>`,
    build(w) {
      const { n, l } = mk(w);
      const swa = n('switch', 'sw-a', 0, 0);
      const swb = n('switch', 'sw-b', 330, 0);
      const r1 = n('raft', 'r1', -150, -90, { autoRestartMs: 8000 });
      const r2 = n('raft', 'r2', -150, 90, { autoRestartMs: 8000 });
      const r3 = n('raft', 'r3', 480, -130, { autoRestartMs: 8000 });
      const r4 = n('raft', 'r4', 520, 0, { autoRestartMs: 8000 });
      const r5 = n('raft', 'r5', 480, 130, { autoRestartMs: 8000 });
      const app = n('client', 'app', 330, 190, { target: 'r4', rps: 20, users: 10, writeRatio: 0.7 });
      l(r1, swa, { lat: 1 }); l(r2, swa, { lat: 1 });
      l(swa, swb, { lat: 15, name: 'wan' });
      l(r3, swb, { lat: 1 }); l(r4, swb, { lat: 1 }); l(r5, swb, { lat: 1 }); l(app, swb, { lat: 2 });
    },
    timeline: [
      { at: 8, msg: '💥 現在のリーダーに障害が発生', run: (w) => { const ld = [...w.nodes.values()].find((n) => n.type === 'raft' && n.rt.alive && n.rt.role === 'leader'); if (ld) w.crash(ld, 'リーダー障害'); } },
      { at: 30, msg: '✂ DC 間回線 (wan) が切断 — ネットワーク分断', run: (w) => { const l = L(w, 'wan'); if (l) w.setLinkUp(l, false); } },
      { at: 55, msg: '🔗 DC 間回線 (wan) が復旧', run: (w) => { const l = L(w, 'wan'); if (l) w.setLinkUp(l, true); } },
    ],
    goals: [
      { text: '最初のリーダーが選出される', hold: 1, check: (w) => [...w.nodes.values()].some((n) => n.type === 'raft' && n.rt.alive && n.rt.role === 'leader') },
      { text: 'リーダー障害後、新しいリーダーが選ばれる', hold: 1, check: (w) => w.now > 8000 && w.totals.leaderChanges >= 2 },
      { text: '分断中も多数派 (DC-B) 側で書き込みが成功し続ける (成功率90%・5秒)', hold: 5, check: (w) => { const l = L(w, 'wan'); return l && !l.up && sr(w) >= 0.9; } },
      { text: '分断回復後、全ノードの commitIndex が一致する', hold: 1, check: (w) => { const l = L(w, 'wan'); const rs = [...w.nodes.values()].filter((n) => n.type === 'raft'); return w.now > 55000 && l && l.up && rs.every((n) => n.rt.alive && n.rt.commit === rs[0].rt.commit && n.rt.commit > 0); } },
    ],
    hints: ['ノード数を 4 台にすると過半数は 3 台。2:2 に分断されるとどうなる？ (ノードを削除して試そう)', '選挙タイムアウトを全ノード同じ値 (最小=最大) にすると、票割れが起きやすくなります。', 'コンソール: partition r1,r2 r3,r4,r5 で論理的な分断、heal で解消できます。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'cascade', cat: '🔥 障害復旧', title: 'カスケード障害：リトライの嵐',
    desc: `<p>Web → キャッシュ → DB の構成です。平常時はキャッシュが 90% のリクエストを返すので DB は余裕があります。</p>
      <p>20 秒後、メンテナンスでキャッシュが再起動されます。キャッシュが空 (コールド) になると DB に負荷が殺到し、
      さらにクライアントの<b>即時リトライ (3回・待ちなし)</b> が負荷を増幅させ、システム全体が崩壊します (メタステーブル障害)。</p>
      <p>キャッシュ再起動後も成功率を保てる構成・設定を見つけましょう。</p>`,
    build(w) {
      const { n, l } = mk(w);
      const users = n('client', 'users', -80, 0, { target: 'lb', rps: 400, users: 2000, timeoutMs: 1000, retries: 3, retryBackoffMs: 0 });
      const gw = n('router', 'gw', 80, 0);
      const lb = n('lb', 'lb', 240, 0);
      const w1 = n('web', 'web1', 400, -90, { workers: 32, serviceMs: 5, queueLimit: 500, upstream: 'cache', upstreamRatio: 1 });
      const w2 = n('web', 'web2', 400, 90, { workers: 32, serviceMs: 5, queueLimit: 500, upstream: 'cache', upstreamRatio: 1 });
      const cache = n('cache', 'cache', 570, 0, { hitRatio: 0.9, warmupMs: 30000, upstream: 'db', autoRestartMs: 2000 });
      const db = n('db', 'db', 740, 0, { workers: 4, serviceMs: 10, queueLimit: 1000 });
      l(users, gw, { lat: 5, bw: 50000 }); l(gw, lb, { lat: 1, bw: 50000 }); l(lb, w1); l(lb, w2); l(w1, cache); l(w2, cache); l(cache, db);
      cache.props.warmupMs = 30000;
    },
    timeline: [{ at: 20, msg: '🔄 メンテナンスのためキャッシュを再起動します', run: (w) => w.crash(N(w, 'cache'), 'メンテナンス再起動') }],
    goals: [
      { text: 'キャッシュ再起動後 (20秒〜) も成功率 95% 以上を 40 秒維持', hold: 40, check: (w) => w.now > 21000 && sr(w) >= 0.95 },
      { text: 'DB の待ち行列を 100 未満に保つ (障害後 30 秒間)', hold: 30, check: (w) => w.now > 21000 && (N(w, 'db')?.rt.queue?.length ?? 999) < 100 },
    ],
    hints: ['リトライ回数を減らす / リトライ待ち (指数バックオフ) を入れると負荷の増幅が抑えられます。', 'DB の「待ち行列の上限」を小さくすると、待たせるより早く失敗させる (fail fast) ことになります。どちらが良い？', 'キャッシュの「ウォームアップ時間」を 0 にする＝永続化/事前ウォームアップ。キャッシュを複製して冗長化も。', '「メトリクス」タブの送信数 (リトライ含む) と成功数の差に注目。'],
  },
  // ------------------------------------------------------------------
  {
    id: 'empty', cat: '🧪 フリー', title: '白紙から作る',
    desc: `<p>空のキャンバスです。左のパレットから部品をドラッグして、自由にシステムを組み立てましょう。</p>
      <ol><li>クライアント・ルータ・Web サーバを配置</li><li>Shift + ドラッグで接続</li><li>クライアントの「宛先」に Web サーバを指定</li></ol>`,
    build() {},
    goals: [],
    hints: [],
  },
];
