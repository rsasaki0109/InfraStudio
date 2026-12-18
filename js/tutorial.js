// 操作しながら進むチュートリアル (DDoS ラボを題材に)
import { esc } from './util.js';

const DONE_KEY = 'infrastudio:tutorial:done';

const findFw = (w) => {
  const isp = w.byName('isp'), edge = w.byName('edge');
  if (!isp || !edge) return null;
  return [...w.nodes.values()].find((n) => n.type === 'firewall' && w.linkBetween(n.id, isp.id) && w.linkBetween(n.id, edge.id)) || null;
};
const fieldByLabel = (text) => [...document.querySelectorAll('#inspector .field')].find((f) => f.textContent.includes(text));

/** 各ステップ: title, body(HTML), targets(app) → [{el}|{world:{x,y}}], done(app) → bool, next: ボタンで進むか */
const STEPS = [
  {
    title: 'ようこそ InfraStudio へ 👋',
    body: `ここはネットワークやサーバを組み立てて、<b>攻撃・負荷・障害</b>を試せる実験室です。<br>
      これから <b>DDoS 攻撃からサービスを守る</b> 体験を 3 分ほどでやってみましょう。`,
    next: true,
  },
  {
    title: '画面の見方',
    body: `中央がネットワーク図です。流れる点がパケット (<span style="color:#4ea1ff">●</span>リクエスト <span style="color:#3ddc97">●</span>正常応答 <span style="color:#ff5d5d">●</span>エラー)。<br>
      左の 👥 <b>users</b> が正規ユーザ、右の 🖥 <b>web</b> が守るべきサーバです。<br>
      上の <b>成功率</b> が今のサービスの健康状態です。`,
    targets: () => [{ el: '#kpis' }, { node: 'users' }, { node: 'web' }],
    next: true,
  },
  {
    title: '攻撃が来ます…',
    body: `まもなく 💀 <b>botnet</b> が毎秒 3000 回のアクセス (<span style="color:#ff4fd8">●</span>ピンクの点) を送りつけてきます。<br>
      上の <b>成功率</b> がどうなるか見ていてください。`,
    targets: () => [{ node: 'botnet' }, { el: '#kpis' }],
    done: (app) => app.world.now > 15000 && app.world.byName('botnet')?.props.active,
  },
  {
    title: 'サービスがダウン！',
    body: `web のリングが真っ赤 = 処理しきれていません。成功率も大きく下がりました。<br>
      正規ユーザがサービスを使えない状態です。ここから守っていきましょう。`,
    targets: () => [{ node: 'web' }, { el: '#kpis' }],
    next: true,
  },
  {
    title: 'ファイアウォールを設置しよう',
    body: `左のパレットの <b>🧱 ファイアウォール</b> をドラッグして、<br>
      光っている <b>isp と edge の間の線の上</b> で離してください。<br>
      <span class="tut-dim">線の上に置くと、通信の経路に割り込みます。</span>`,
    targets: (app) => {
      const w = app.world, a = w.byName('isp'), b = w.byName('edge');
      const t = [{ el: () => [...document.querySelectorAll('.pal')].find((p) => p.textContent.includes('ファイアウォール')) }];
      if (a && b) t.push({ world: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, r: 26 });
      return t;
    },
    done: (app) => !!findFw(app.world),
  },
  {
    title: 'ファイアウォールを選択',
    body: `置いたファイアウォール (<b>fw1</b>) を <b>クリック</b> してください。右側に設定が表示されます。`,
    targets: (app) => { const f = findFw(app.world); return f ? [{ node: f.name }] : []; },
    done: (app) => { const f = findFw(app.world); return f && app.sel?.kind === 'node' && app.sel.id === f.id; },
  },
  {
    title: 'レート制限を設定',
    body: `右パネルの「<b>送信元IPごとのレート制限</b>」に <code>2</code> と入力して <b>Enter</b>。<br>
      <span class="tut-dim">1 つの IP から毎秒 2 回を超えるアクセスを遮断します。普通の人はそんなに速くアクセスしませんが、Bot は毎秒 10 回も送ってきます。</span>`,
    targets: () => [{ el: () => fieldByLabel('送信元IPごとのレート制限') }],
    done: (app) => (findFw(app.world)?.props.rateLimit || 0) > 0,
    enter: () => { const f = fieldByLabel('送信元IPごとのレート制限'); f?.scrollIntoView({ block: 'center' }); },
  },
  {
    title: '回復を待とう',
    body: `ファイアウォールでピンクの点が止まるようになりました (右上のバッジ ⛔ が遮断数)。<br>
      上の <b>成功率が 95% 以上</b> に戻るのを待ちましょう。<span class="tut-dim">（速度を 5x にすると早く進みます）</span>`,
    targets: (app) => { const f = findFw(app.world); return [{ el: '#kpis' }, ...(f ? [{ node: f.name }] : [])]; },
    done: (app) => (app.world.stats(5).sr ?? 0) >= 0.95,
  },
  {
    title: '🎉 防御成功！',
    body: `サービスが復活しました。下の <b>🎯 ミッション</b> でゴールの達成状況を確認できます。<br><br>
      <b>次はこれを試してみよう:</b>
      <ul><li>botnet をクリックして「Bot数」を <code>5000</code> に → レート制限が効かなくなる？ 🛡 WAF の「Bot チャレンジ」で対抗</li>
      <li>上のプルダウンから別のラボ (負荷試験・障害復旧・Raft など) へ</li>
      <li>📈 メトリクス タブでグラフを見る / ⌨ コンソールで <code>help</code></li></ul>`,
    targets: () => [{ el: '#labSelect' }, { el: '#tabs' }],
    finish: true,
  },
];

export class Tutorial {
  constructor(app) {
    this.app = app;
    this.i = -1;
    this.box = document.createElement('div');
    this.box.id = 'tut';
    this.box.hidden = true;
    document.body.appendChild(this.box);
    this.rings = [];
    this.timer = null;
  }
  static shouldAutoStart() { try { return !localStorage.getItem(DONE_KEY); } catch { return false; } }

  start() {
    const app = this.app;
    app.startLabById('ddos');
    app.setSpeed(1);
    app.setPlaying(true);
    app.setTab('mission');
    this.go(0);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 150);
  }
  stop(done) {
    clearInterval(this.timer);
    this.timer = null;
    this.i = -1;
    this.box.hidden = true;
    this.clearRings();
    try { localStorage.setItem(DONE_KEY, done ? 'done' : 'skipped'); } catch { /* ignore */ }
  }
  go(i) {
    this.i = i;
    const s = STEPS[i];
    s.enter?.(this.app);
    const btn = s.finish ? '<button class="tut-primary" data-a="end">はじめる 🚀</button>'
      : s.next ? '<button class="tut-primary" data-a="next">次へ →</button>'
      : '<span class="tut-wait">⏳ 操作すると自動で進みます</span>';
    this.box.innerHTML = `<div class="tut-head"><span class="tut-step">${i + 1} / ${STEPS.length}</span><b>${esc(s.title)}</b>
        ${s.finish ? '' : '<button class="tut-skip" data-a="skip" title="チュートリアルを終了">スキップ ✕</button>'}</div>
      <div class="tut-body">${s.body}</div>
      <div class="tut-foot">${i > 0 && !s.finish ? '<button data-a="back">← 戻る</button>' : '<span></span>'}${btn}</div>`;
    this.box.hidden = false;
    this.box.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => {
      const a = b.dataset.a;
      if (a === 'next') this.go(i + 1);
      else if (a === 'back') this.go(Math.max(0, i - 1));
      else if (a === 'skip') { this.stop(false); this.app.toast('チュートリアルは右上の「🎓」からいつでも再開できます'); }
      else if (a === 'end') this.stop(true);
    }));
    this.tick();
  }
  tick() {
    if (this.i < 0) return;
    const s = STEPS[this.i];
    if (s.done && s.done(this.app)) { this.go(this.i + 1); return; }
    this.place(s.targets ? s.targets(this.app) : []);
  }
  clearRings() { this.rings.forEach((r) => r.remove()); this.rings = []; }
  rectOf(t) {
    if (t.el) {
      const el = typeof t.el === 'function' ? t.el() : document.querySelector(t.el);
      if (!el || !el.offsetParent) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left - 4, y: r.top - 4, w: r.width + 8, h: r.height + 8 };
    }
    const v = this.app.view, cv = document.querySelector('#cv').getBoundingClientRect();
    let p = t.world, rad = (t.r || 34);
    if (t.node) { const n = this.app.world.byName(t.node); if (!n) return null; p = n; rad = 34; }
    const x = cv.left + v.ox + p.x * v.k, y = cv.top + v.oy + p.y * v.k, r = rad * Math.max(0.6, v.k);
    return { x: x - r, y: y - r, w: 2 * r, h: 2 * r, round: true };
  }
  place(targets) {
    const rects = targets.map((t) => this.rectOf(t)).filter(Boolean);
    while (this.rings.length < rects.length) { const d = document.createElement('div'); d.className = 'tut-ring'; document.body.appendChild(d); this.rings.push(d); }
    while (this.rings.length > rects.length) this.rings.pop().remove();
    rects.forEach((r, k) => Object.assign(this.rings[k].style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', borderRadius: r.round ? '50%' : '8px' }));
    // 吹き出しはキャンバス右下寄り (ターゲットと重ならない位置) に置く
    const cv = document.querySelector('#stage').getBoundingClientRect();
    const bw = this.box.offsetWidth, bh = this.box.offsetHeight;
    const cands = [
      { x: cv.right - bw - 12, y: cv.bottom - bh - 30 },
      { x: cv.right - bw - 12, y: cv.top + 50 },
      { x: cv.left + 12, y: cv.bottom - bh - 30 },
      { x: cv.left + 12, y: cv.top + 50 },
    ];
    const hit = (c) => rects.some((r) => c.x < r.x + r.w && c.x + bw > r.x && c.y < r.y + r.h && c.y + bh > r.y);
    const c = cands.find((c) => !hit(c)) || cands[0];
    this.box.style.left = Math.max(4, c.x) + 'px';
    this.box.style.top = Math.max(4, c.y) + 'px';
  }
}
