// autocut.js — 긴 영상 한 개를 '장면 전환 근처'에서 약 3초 컷으로 자동 분할합니다. (v15d)
//
// 왜 필요한가 (2026-11-29 예나님 지적):
//   13.2초짜리 동영상 1개를 올리고 [⚡ 릴스 자동 만들기]를 누르면 클립이 1개뿐이라
//   자막·효과음도 1개만 생겼습니다. 이제 4.5초 이상 긴 영상은 먼저 2~3초 컷으로 나누고
//   나뉜 컷 수만큼 자막·나레이션·효과음이 1:1로 들어갑니다.
//
// 규칙
//   · 대상: 영상 클립 중 '지금 보이는 길이'가 4.5초 이상인 것만. (이미 잘게 나뉜 클립은 그대로)
//   · 컷 길이: 목표 3초, 최소 2.0초 ~ 최대 3.8초.
//     13.2초 → 5컷(2.64초씩), 18초 → 6컷(3초씩).
//   · 자르는 지점: 프레임 변화(장면 전환)가 뚜렷하면 그 근처, 잔잔하면 균등 분할.
//   · 나뉜 뒷조각은 transition='cut' + splitCont=true — 이어지는 장면이라 페이드를 넣지 않습니다.
import { state, getAsset, clipDur, persist, mixDirty, totalDuration } from './state.js';
import { seekVideo } from './media.js';
import { uid } from './util.js';
import { cleanNarrationTrack } from './narration.js';

export const AUTO_CUT = {
  trigger: 4.5,   // 이 길이 이상인 영상을 나눕니다
  target: 3.0,    // 목표 컷 길이(초)
  min: 2.0,       // 컷 최소 길이
  max: 3.8,       // 컷 최대 길이
  step: 0.22,     // 장면 변화를 재는 간격(초)
  maxSamples: 72, // 한 클립에서 보는 프레임 수 상한(느린 폰 배려)
};

const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * 이 길이를 몇 컷으로, 각 컷을 몇 초로 나눌지 정합니다.
 * @param {number} dur 클립의 '보이는' 길이(초)
 * @param {number[]} sceneTimes 장면 전환 후보(클립 시작 기준 초)
 * @returns {number[]} 컷 길이 배열 (나누지 않으면 빈 배열)
 */
export function planCuts(dur, sceneTimes = []) {
  const d = Number(dur) || 0;
  const { trigger, target, min, max } = AUTO_CUT;
  if (d < trigger) return [];

  let k = Math.round(d / target);
  // 목표(3초)보다 조금 길게 떨어지면 한 컷 더 나눠 2.5~3초대로 (13.2초 → 5컷)
  if (k >= 2 && d / k > 3.1 && d / (k + 1) >= 2.5) k += 1;
  k = Math.max(k, Math.ceil(d / max - 1e-6));
  k = Math.min(k, Math.floor(d / min + 1e-6));
  if (k < 2) return [];

  const scenes = (sceneTimes || [])
    .map((t) => Number(t))
    .filter((t) => Number.isFinite(t) && t > 0.2 && t < d - 0.2)
    .sort((a, b) => a - b);

  const lengths = [];
  let consumed = 0;
  for (let i = 0; i < k - 1; i++) {
    const rest = k - i - 1;                 // 이 컷 뒤에 남는 컷 수
    const remaining = d - consumed;
    // 남은 컷들이 min~max를 지킬 수 있는 범위 안에서만 고릅니다.
    const lo = Math.max(min, remaining - rest * max);
    const hi = Math.min(max, remaining - rest * min);
    const ideal = clamp(remaining / (rest + 1), lo, hi);
    let pick = ideal;
    if (scenes.length) {
      const cands = scenes
        .map((t) => t - consumed)
        .filter((len) => len >= lo - 1e-6 && len <= hi + 1e-6);
      if (cands.length) {
        // 이상적인 길이와 가장 가까운 장면 전환 (1초 넘게 벌어지면 균등 분할 유지)
        const best = cands.reduce((a, b) => (Math.abs(b - ideal) < Math.abs(a - ideal) ? b : a));
        if (Math.abs(best - ideal) <= 1.0) pick = best;
      }
    }
    const len = r3(clamp(pick, lo, hi));
    lengths.push(len);
    consumed += len;
  }
  const last = r3(d - consumed);
  if (lengths.length && (last < min - 0.05 || last > max + 0.05)) {
    // 마지막 컷이 범위를 벗어나면 균등 분할로 되돌립니다(안전장치).
    return Array.from({ length: k }, (_, i) => r3(i === k - 1 ? d - r3((d / k) * (k - 1)) : d / k));
  }
  lengths.push(last);
  return lengths;
}

/** 장면 분석용 전용 video 요소 (미리보기가 쓰는 요소를 건드리지 않습니다) */
async function openVideo(assetId) {
  const a = getAsset(assetId);
  if (!a || !a.url) return null;
  const v = document.createElement('video');
  v.preload = 'auto';
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.src = a.url;
  const ok = await new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (done) return; done = true; resolve(r); };
    v.addEventListener('loadeddata', () => finish(true), { once: true });
    v.addEventListener('error', () => finish(false), { once: true });
    try { v.load(); } catch (e) { finish(false); }
    setTimeout(() => finish(v.readyState >= 2), 4000);
  });
  if (ok) return v;
  try { v.removeAttribute('src'); v.load(); } catch (e) { /* 무시 */ }
  return null;
}

/**
 * 클립 안에서 '화면이 크게 바뀌는' 지점(장면 전환)을 찾습니다.
 * @returns {Promise<number[]>} 클립 시작 기준 초 (오름차순)
 */
export async function detectSceneTimes(clip) {
  if (!clip || clip.kind !== 'video') return [];
  const d = clipDur(clip);
  if (d < AUTO_CUT.trigger) return [];
  const v = await openVideo(clip.assetId);
  if (!v) return [];
  const speed = Math.max(0.1, Number(clip.speed) || 1);
  const tin = Math.max(0, Number(clip.trimIn) || 0);
  const n = clamp(Math.round(d / AUTO_CUT.step), 8, AUTO_CUT.maxSamples);
  const W = 32;
  const H = 18;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  let ctx = null;
  try { ctx = canvas.getContext('2d', { willReadFrequently: true }); } catch (e) { ctx = null; }
  if (!ctx) return [];

  const diffs = [];
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const off = (d * i) / n;
    await seekVideo(v, tin + off * speed);
    if (!v.videoWidth) break;
    try { ctx.drawImage(v, 0, 0, W, H); } catch (e) { break; }
    let px = null;
    try { px = ctx.getImageData(0, 0, W, H).data; } catch (e) { break; }
    const gray = new Float32Array(W * H);
    for (let p = 0, q = 0; p < px.length; p += 4, q++) {
      gray[q] = (px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114) / 255;
    }
    if (prev) {
      let sum = 0;
      for (let q = 0; q < gray.length; q++) sum += Math.abs(gray[q] - prev[q]);
      diffs.push({ t: off, v: sum / gray.length });
    }
    prev = gray;
  }
  try { v.removeAttribute('src'); v.load(); } catch (e) { /* 무시 */ }
  if (diffs.length < 4) return [];

  const sorted = diffs.map((x) => x.v).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  const gate = Math.max(0.055, median * 3.2);
  const peaks = [];
  for (let i = 0; i < diffs.length; i++) {
    const cur = diffs[i];
    if (cur.v < gate) continue;
    const before = diffs[i - 1] ? diffs[i - 1].v : 0;
    const after = diffs[i + 1] ? diffs[i + 1].v : 0;
    if (cur.v >= before && cur.v >= after) peaks.push(cur);
  }
  // 0.6초 안쪽으로 몰린 후보는 가장 큰 것만 남깁니다.
  const out = [];
  for (const p of peaks) {
    const last = out[out.length - 1];
    if (last && p.t - last.t < 0.6) {
      if (p.v > last.v) out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
  return out.map((p) => r3(p.t));
}

/** 한 클립을 정해진 길이들로 잘라 새 클립 배열을 만듭니다. */
function sliceClip(clip, lengths) {
  const speed = Math.max(0.1, Number(clip.speed) || 1);
  const tin0 = Math.max(0, Number(clip.trimIn) || 0);
  const pieces = [];
  let off = 0;
  lengths.forEach((len, i) => {
    const piece = i === 0
      ? clip
      : { ...JSON.parse(JSON.stringify(clip)), id: uid('clip'), transition: 'cut', splitCont: true };
    piece.trimIn = r3(tin0 + off * speed);
    piece.trimOut = r3(tin0 + (off + len) * speed);
    if (i > 0) { piece.splitCont = true; piece.transition = 'cut'; }
    pieces.push(piece);
    off += len;
  });
  return pieces;
}

/**
 * 긴 영상 클립을 자동으로 2~3초 컷으로 나눕니다.
 *  · 자막·나레이션은 이어서 만들어지므로 여기서는 클립만 나눕니다.
 * @returns {Promise<{split:number, added:number, from:number, cuts:number, scenes:number}>}
 */
export async function autoSplitLongClips({ onStatus = () => {}, detect = true } = {}) {
  const p = state.project;
  const clips = (p && p.clips) || [];
  const longOnes = clips.filter((c) => c && c.kind === 'video' && clipDur(c) >= AUTO_CUT.trigger);
  if (!longOnes.length) return { split: 0, added: 0, from: clips.length, cuts: clips.length, scenes: 0 };

  const out = [];
  let split = 0;
  let added = 0;
  let scenes = 0;
  let seq = 0;
  for (const c of clips) {
    if (!c || c.kind !== 'video' || clipDur(c) < AUTO_CUT.trigger) { out.push(c); continue; }
    seq += 1;
    let cands = [];
    if (detect && longOnes.length <= 6) {
      try {
        onStatus(`긴 영상 ${seq}/${longOnes.length}의 장면 전환을 찾는 중…`);
        cands = await detectSceneTimes(c);
        scenes += cands.length;
      } catch (e) { cands = []; }
    }
    const lens = planCuts(clipDur(c), cands);
    if (lens.length < 2) { out.push(c); continue; }
    out.push(...sliceClip(c, lens));
    split += 1;
    added += lens.length - 1;
  }
  if (!added) return { split: 0, added: 0, from: clips.length, cuts: clips.length, scenes };

  const hadVoice = ((p.audio && p.audio.voice) || []).length > 0;
  p.clips = out;
  state.sel.clip = clamp(Number(state.sel.clip) || 0, 0, out.length - 1);
  // 컷이 바뀌면 예전 자막 칸과 1:1로 묶여 있던 음성은 짝을 잃습니다 — 정리하고 새 자막에 다시 붙입니다.
  if (hadVoice) {
    try { cleanNarrationTrack({ forget: false }); } catch (e) { /* 무시 */ }
  }
  ensureSegmentsShape();
  mixDirty();
  persist();
  return { split, added, from: clips.length, cuts: out.length, scenes, hadVoice };
}

/** 컷 수와 자막 칸 수가 어긋난 채 남지 않도록, 자막이 비어 있으면 컷 경계로 다시 잡습니다. */
function ensureSegmentsShape() {
  const p = state.project;
  if (!p) return;
  const clips = p.clips || [];
  const segs = p.segments || [];
  if (!clips.length) return;
  if (segs.length === clips.length) return;
  if (segs.some((s) => String(s.subtitle || '').trim())) return; // 사람이 쓴 자막은 건드리지 않습니다
  let t = 0;
  p.segments = clips.map((c) => {
    const start = Math.round(t * 100) / 100;
    t += clipDur(c);
    return {
      id: uid('seg'),
      start,
      end: Math.round(t * 100) / 100,
      title: '', badge: '', subtitle: '', pos: {},
    };
  });
}

/** 현재 프로젝트에서 자동 분할 대상이 되는 클립 수 (상태 문구용) */
export function longClipCount() {
  const p = state.project;
  return ((p && p.clips) || []).filter((c) => c && c.kind === 'video' && clipDur(c) >= AUTO_CUT.trigger).length;
}

export { totalDuration };
