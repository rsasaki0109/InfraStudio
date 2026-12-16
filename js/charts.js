// シンプルな折れ線チャート (Canvas)

/**
 * @param {HTMLCanvasElement} cv
 * @param {{title:string, unit?:string, series:{label:string,color:string,data:(number|null)[]}[], fmt?:(v:number)=>string}} o
 */
export function drawChart(cv, o) {
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pad = { l: 44, r: 8, t: 22, b: 18 };
  const n = Math.max(...o.series.map((s) => s.data.length), 2);
  let max = 0;
  for (const s of o.series) for (const v of s.data) if (v != null && v > max) max = v;
  max = niceMax(max || 1);
  const fmt = o.fmt || ((v) => (v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k' : String(Math.round(v))));
  // タイトルと凡例
  ctx.font = '600 12px system-ui, sans-serif'; ctx.fillStyle = '#c9d4e6'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText(o.title, 8, 11);
  let lx = W - 6;
  ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'right';
  for (let i = o.series.length - 1; i >= 0; i--) {
    const s = o.series[i];
    const last = [...s.data].reverse().find((v) => v != null);
    const txt = `${s.label} ${last != null ? fmt(last) : '—'}${o.unit || ''}`;
    ctx.fillStyle = s.color; ctx.fillText(txt, lx, 11);
    lx -= ctx.measureText(txt).width + 12;
  }
  // 軸
  const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
  ctx.strokeStyle = '#1f2836'; ctx.lineWidth = 1; ctx.fillStyle = '#5d6b85'; ctx.font = '10px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + ph - (ph * i) / 4;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(fmt((max * i) / 4), pad.l - 4, y);
  }
  ctx.textAlign = 'left'; ctx.fillText(`-${n}s`, pad.l, H - 7);
  ctx.textAlign = 'right'; ctx.fillText('now', W - pad.r, H - 7);
  // 系列
  for (const s of o.series) {
    ctx.beginPath();
    let started = false;
    s.data.forEach((v, i) => {
      if (v == null) { started = false; return; }
      const x = pad.l + (pw * (i + (n - s.data.length))) / (n - 1);
      const y = pad.t + ph - (ph * Math.min(v, max)) / max;
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = s.color; ctx.lineWidth = 1.6; ctx.stroke();
  }
}

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}
