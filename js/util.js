// 汎用ユーティリティ

/** 二分ヒープ (離散事象シミュレーションのイベントキュー) */
export class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  peek() { return this.a[0]; }
  push(e) {
    const a = this.a;
    a.push(e);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cmp(a[i], a[p]) >= 0) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && cmp(a[l], a[m]) < 0) m = l;
        if (r < a.length && cmp(a[r], a[m]) < 0) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}
function cmp(x, y) { return x.t - y.t || x.s - y.s; }

export const expRand = (mean) => -Math.log(1 - Math.random()) * mean;
export const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** ソート済み配列のパーセンタイル */
export function pct(sorted, p) {
  if (!sorted || !sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

export function ipToInt(ip) {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

/** ip が パターン (単一IP or CIDR) に一致するか */
export function ipMatch(ip, pat) {
  if (pat.includes('/')) {
    const [base, bits] = pat.split('/');
    const b = ipToInt(base), x = ipToInt(ip), n = Number(bits);
    if (b == null || x == null || !(n >= 0 && n <= 32)) return false;
    if (n === 0) return true;
    const mask = (0xffffffff << (32 - n)) >>> 0;
    return ((b & mask) >>> 0) === ((x & mask) >>> 0);
  }
  return ip === pat;
}

/** シードから決定的に「インターネット上のどこか」のIPを作る (Bot / ユーザの送信元) */
export function hashIp(seed) {
  let h = Math.imul(seed | 0, 2654435761) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b) >>> 0; h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b) >>> 0; h ^= h >>> 16;
  let a = 11 + ((h & 0xff) % 212);
  if (a === 127 || a === 10 || a === 100 || a === 172 || a === 192) a = 45;
  return `${a}.${(h >>> 8) & 255}.${(h >>> 16) & 255}.${1 + ((h >>> 24) % 254)}`;
}

export function fmtMs(v) {
  if (v == null) return '—';
  if (v < 10) return v.toFixed(1) + 'ms';
  if (v < 10000) return Math.round(v) + 'ms';
  return (v / 1000).toFixed(1) + 's';
}
export function fmtPct(v) {
  if (v == null) return '—';
  return (v * 100).toFixed(v >= 0.995 && v < 1 ? 2 : 1) + '%';
}
export function fmtNum(v) {
  if (v == null) return '—';
  if (v >= 10000) return (v / 1000).toFixed(1) + 'k';
  return String(Math.round(v));
}
export function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
}
export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
