/* ============================================================
   VALIDATE — nothing that arrives from another player, or from saved
   data, is used as it came. Every field is checked, clamped or replaced,
   so a hand-made message can neither break a round nor put markup in the
   page. Each clean… returns a new object, or null if it is unusable.
   ============================================================ */
import { THEMES, DIFFICULTY, LIES, STROKE_CAP } from './config.js';

const FAR = 4000;                                  // yards; nothing in a hole is further out than this
const MAX_PATH = 6000;                             // numbers in a replayed shot
const MAX_IMG = 400000;                            // characters in an avatar picture
const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

export const num = (v, lo, hi, or = lo) => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or;
export const int = (v, lo, hi, or = lo) => Math.round(num(v, lo, hi, or));
export const cleanName = v => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069]/g, '').trim().slice(0, 16) || 'Player';
export const cleanPid = v => typeof v === 'string' && /^[a-z0-9]{4,24}$/i.test(v) ? v : null;
const cleanAvatar = v => typeof v === 'string' ? v.slice(0, 16) : 'golf';
// a picture is either in the message itself or on the game's own storage, so nobody
// can make other players' browsers call an address of their choosing
export function cleanAvatarImg(v){
  if (typeof v !== 'string' || v.length > MAX_IMG) return null;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(v)) return v;
  if (/^https:\/\/esogrnjilzxcmvgpieib\.supabase\.co\/storage\/[\w\-./%]+(\?[\w\-=&%.]*)?$/.test(v)) return v;
  return null;
}
export function cleanPlayer(r){
  const pid = cleanPid(r && r.pid);
  return pid && { pid, name: cleanName(r.name), avatar: cleanAvatar(r.avatar), avatarImg: cleanAvatarImg(r.avatarImg) };
}
export function cleanRoster(list, max = 4){
  const out = [];
  for (const r of Array.isArray(list) ? list.slice(0, max) : []){
    const p = cleanPlayer(r);
    if (p && !out.some(q => q.pid === p.pid)) out.push(p);
  }
  return out;
}
const cleanBall = b => b && [b.x, b.y, b.z].every(Number.isFinite)
  ? { x: num(b.x, -FAR, FAR), y: num(b.y, -FAR, FAR), z: num(b.z, -FAR, FAR) } : null;

export function cleanStart(m){
  if (!m || !own(THEMES, m.theme) || !own(DIFFICULTY, m.diff) || !Number.isFinite(m.seed)) return null;
  const roster = cleanRoster(m.roster);
  if (roster.length < 2) return null;
  return { seed: int(m.seed, -2147483648, 2147483647), theme: m.theme, diff: m.diff, holes: m.holes === 18 ? 18 : 9, roster };
}
export function cleanShot(m){
  const p = m && m.path;
  if (!Array.isArray(p) || p.length < 6 || p.length > MAX_PATH || p.length % 3) return null;
  if (!p.every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= FAR)) return null;
  return { hole: int(m.hole, 0, 17, -1), path: p, dt: num(m.dt, 1 / 240, 0.2, 1 / 30) };
}
export function cleanState(m, holes){
  const ball = m && cleanBall(m.ball);
  if (!ball) return null;
  const card = (list, lo, hi, empty) => Array.from({ length: holes }, (_, i) => {
    const v = Array.isArray(list) ? list[i] : null;
    return typeof v === 'number' && Number.isFinite(v) ? int(v, lo, hi) : empty;
  });
  const holed = m.holed === true, hole = int(m.hole, 0, 17, -1), strokes = int(m.strokes, 0, STROKE_CAP + 2, 0);
  const scores = card(m.scores, 1, STROKE_CAP + 2, null);
  if (holed && hole >= 0 && hole < holes && scores[hole] === null) scores[hole] = Math.max(1, strokes);
  return { hole, ball, lie: own(LIES, m.lie) ? m.lie : 'rough', strokes, holed, scores, putts: card(m.putts, 0, STROKE_CAP, 0) };
}

/* Settings from this browser's storage: same treatment, since older versions and other pages can write there. */
export function cleanSettings(raw, d){
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: own(THEMES, s.theme) ? s.theme : d.theme,
    holes: s.holes === 18 ? 18 : 9,
    diff: own(DIFFICULTY, s.diff) ? s.diff : d.diff,
    format: s.format === 'scramble' ? 'scramble' : 'stroke',
    names: Array.isArray(s.names) ? s.names.slice(0, 4).map(n => String(n == null ? '' : n).slice(0, 16)) : [],
    sound: s.sound !== false,
    quality: s.quality === 'low' ? 'low' : 'high'
  };
}
// an unguessable id, unlike Math.random()
export function randId(n, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'){
  const b = crypto.getRandomValues(new Uint32Array(n));
  return Array.from(b, v => alphabet[v % alphabet.length]).join('');
}
export const DEV = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || new URLSearchParams(location.search).has('dev');
