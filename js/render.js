// render.js — 9:16 프레임 합성 (미리보기·내보내기 공용)
import { state, getAsset, locate, clipDur, mosaicOf, kfOf, clipIsContain, totalDuration, segTimes } from './state.js';
import { videoFor, imageFor } from './media.js';
import { clamp, hexToRgba } from './util.js';
import { gradeOf, motionCam, transitionDur, easeOut, textAnimState, textAnimOf } from './fx.js';

export const DESIGN_W = 1080;
export const DESIGN_H = 1920;

// 담기(contain)일 때 사진이 들어갈 세로 띠 — 제목·배지 아래, 자막 위.
const SAFE_GAP = 26;          // 글자와 사진 사이 여백 (1080×1920 기준 px)
const MIN_BAND = 0.5;         // 띠가 화면 높이의 절반보다 작으면 글자를 피하지 않고 화면 전체에 맞춤
const SAME_ASPECT = 0.04;     // 9:16과 이만큼(4%) 안쪽이면 원래 비율 그대로 꽉 채움
// 글자가 화면 밖으로 넘치지 않게 — 좌우 여백(폭 맞춤 기준)과 위아래 최소 여백
export const TEXT_MARGIN_X = 60;   // 1080 기준 좌우 여백 → 글자 폭 상한 960px
const TEXT_EDGE_MIN = 16;     // 위아래 가장자리 최소 여백
let lastRects = [];
let guideOn = false;
let mosaicDragging = false;

/** 미리보기에서 모자이크 영역 가이드(점선)를 보여줄지 */
export function setMosaicGuide(v) { guideOn = !!v; }
export function getMosaicGuide() { return guideOn; }
/** 블러 박스를 끌고 있는 동안에는 가이드를 잠깐 보여 줍니다(내보내기에는 안 들어감). */
export function setMosaicDragging(v) {
  const next = !!v;
  if (next !== mosaicDragging) { mosaicDragging = next; }
}
export function isMosaicDragging() { return mosaicDragging; }

// 픽셀 모자이크용 임시 캔버스 (프레임마다 새로 만들지 않도록 재사용)
const scratch = document.createElement('canvas');
const sctx = scratch.getContext('2d');
// 희뿌연 블러 + 부드러운 가장자리 합성용 임시 캔버스
const soft = document.createElement('canvas');
const softCtx = soft.getContext('2d');

// ── 검은 프레임 제로 (v15e) ───────────────────────────────
//  왜 필요한가 (2026-11-29 예나님 녹화: 재생 중 영상이 깜빡이며 사라짐)
//   · <video> 는 seek 중이거나 디코딩을 기다리는 동안 readyState 가 2 아래로 떨어집니다.
//     그때 캔버스에 '미디어를 불러오는 중' 어두운 판을 그리면, 화면에서 영상이 0.5~1초 사라집니다.
//   · 이제는 그 순간에도 **직전에 성공적으로 그린 프레임을 그대로 유지**합니다(마지막 유효 프레임 캐시).
//     → 어떤 이유로 영상 엘리먼트가 준비되지 않아도 단 1프레임도 검게 비지 않습니다.
const frameCache = new Map();   // assetId -> { canvas, w, h, srcT, at }
const clipStills = new Map();   // clipId  -> { canvas, w, h, key }  (컷 전환 '나가는 컷' 마지막 화면)
const CACHE_W = 720;            // 캐시 해상도 상한(가로) — 0.3초 남짓 이어 그리는 용도라 충분합니다.
const CACHE_MIN_MS = 50;        // 캐시 갱신 최소 간격

export const frameStats = { renders: 0, fallback: 0, missing: 0, last: [] };
export function resetFrameStats() {
  frameStats.renders = 0; frameStats.fallback = 0; frameStats.missing = 0; frameStats.last = [];
}
function noteStat(kind, clip, t) {
  frameStats[kind]++;
  if (frameStats.last.length > 40) frameStats.last.shift();
  frameStats.last.push({ kind, clip: clip && clip.id, asset: clip && clip.assetId, t: Number(t) || 0 });
}

/** 그린 영상 프레임을 보관합니다(다음에 영상이 준비되지 않을 때 그대로 그립니다). */
function rememberFrame(assetId, v) {
  if (!assetId || !v || !v.videoWidth) return;
  const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let rec = frameCache.get(assetId);
  if (rec && now - rec.at < CACHE_MIN_MS) return;
  const vw = v.videoWidth, vh = v.videoHeight || 1;
  const w = Math.max(2, Math.min(CACHE_W, vw));
  const h = Math.max(2, Math.round(vh * (w / vw)));
  if (!rec || rec.canvas.width !== w || rec.canvas.height !== h) {
    const canvas = (rec && rec.canvas) || document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    rec = { canvas, w, h, srcT: -1, at: 0 };
    frameCache.set(assetId, rec);
  }
  const c2 = rec.canvas.getContext('2d', { alpha: false });
  try { c2.drawImage(v, 0, 0, w, h); } catch (e) { return; }
  rec.srcT = v.currentTime;
  rec.at = now;
}

/** 보관해 둔 마지막 유효 프레임(없으면 null). */
export function cachedFrame(assetId) {
  const rec = frameCache.get(assetId);
  return rec && rec.w ? rec : null;
}
export function forgetFrames(assetId) {
  if (assetId) frameCache.delete(assetId);
  else frameCache.clear();
}

/** 컷 전환에서 '나가는 컷'의 마지막 화면을 담아 둡니다(같은 원본을 나눈 컷끼리도 정확한 페이드). */
export function rememberClipStill(clip, source) {
  if (!clip || !source) return;
  const vw = source.videoWidth || source.naturalWidth || source.width || 0;
  const vh = source.videoHeight || source.naturalHeight || source.height || 0;
  if (!vw || !vh) return;
  const w = Math.max(2, Math.min(CACHE_W, vw));
  const h = Math.max(2, Math.round(vh * (w / vw)));
  let rec = clipStills.get(clip.id);
  const key = `${clip.assetId}:${Number(clip.trimOut) || 0}`;
  if (rec && rec.key === key) return;
  if (!rec) { rec = { canvas: document.createElement('canvas'), w: 0, h: 0, key: '' }; clipStills.set(clip.id, rec); }
  if (rec.w !== w || rec.h !== h) { rec.canvas.width = w; rec.canvas.height = h; rec.w = w; rec.h = h; }
  const c2 = rec.canvas.getContext('2d', { alpha: false });
  try { c2.drawImage(source, 0, 0, w, h); } catch (e) { return; }
  rec.key = key;
}

/** 컷의 전환용 스틸(트림이 바뀌었으면 무효). */
export function getClipStill(clip) {
  if (!clip) return null;
  const rec = clipStills.get(clip.id);
  if (!rec || !rec.w) return null;
  return rec.key === `${clip.assetId}:${Number(clip.trimOut) || 0}` ? rec : null;
}
export function clearClipStills() { clipStills.clear(); }

/** 재생 전에 확인한 한 프레임을 캐시에 담아 둡니다(디코딩 지연 대비). */
export function primeFrame(assetId, source) { rememberFrame(assetId, source); }

const MOSAIC_MIN_PX = 4;   // 이보다 작으면 픽셀화로 보지 않음
const FEATHER_RATIO = 0.22; // 가림 영역 가장자리에서 스며드는 폭 (짧은 변 기준)

/** 모자이크 설정(백분율)을 1080×1920 좌표계 사각형으로 바꿉니다. */
export function mosaicRect(m, designW = DESIGN_W, designH = DESIGN_H) {
  const w = clamp(Number(m && m.w != null ? m.w : 68), 1, 100) / 100 * designW;
  const h = clamp(Number(m && m.h != null ? m.h : 9), 1, 100) / 100 * designH;
  // 가로(x)·세로(y) 모두 중심 % 값입니다. 예전 저장본에 x가 없으면 50(가운데)으로 봅니다.
  const cx = clamp(Number(m && m.x != null ? m.x : 50), 0, 100) / 100 * designW;
  const cy = clamp(Number(m && m.y != null ? m.y : 78), 0, 100) / 100 * designH;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/**
 * 미리보기 캔버스에서 블러 박스를 집었는지 확인합니다.
 * 자막 가리기가 켜져 있고, 누른 지점이 지금 재생 위치의 블러 영역(여유 18px) 안이면
 * 값을 실제로 바꿀 대상(target: 프로젝트 기본값 또는 그 클립 설정)까지 돌려줍니다.
 */
export function mosaicHitInfo(x, y) {
  const p = state.project;
  if (!p || !(p.clips || []).length) return null;
  const loc = locate(state.time);
  const clip = (loc && loc.clip) || p.clips[0];
  const m = mosaicOf(clip);
  if (!m.on) return null;
  const r = mosaicRect(m);
  const pad = 18;
  if (x < r.x - pad || x > r.x + r.w + pad || y < r.y - pad || y > r.y + r.h + pad) return null;
  // 이 클립에 따로 저장한 설정이 있으면 그쪽을, 없으면 전체 기본값을 움직입니다.
  const target = clip && clip.mosaic ? clip.mosaic : p.mosaic;
  return { clipIndex: p.clips.indexOf(clip), clip, m, rect: r, target, perClip: !!(clip && clip.mosaic) };
}

/**
 * 가장자리가 서서히 사라지는 알파 마스크용 그라데이션.
 * span(전체 길이)의 양 끝 feather 폭만큼 부드럽게 0 → 1 → 0 으로 변합니다.
 */
function edgeMask(ctx, x0, y0, x1, y1, span, feather) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  const f = Math.min(Math.max(feather, 0.5), span / 2);
  const stop = (t, a) => g.addColorStop(clamp(t / span, 0, 1), `rgba(0,0,0,${a.toFixed(4)})`);
  const smooth = (k) => k * k * (3 - 2 * k);
  const N = 6;
  stop(0, 0);
  for (let i = 1; i <= N; i++) { const k = i / N; stop(f * k, smooth(k)); }
  for (let i = 1; i <= N; i++) { const k = i / N; stop(span - f + f * k, 1 - smooth(k)); }
  return g;
}

/**
 * 지금 그려져 있는 프레임의 일부 영역만 희뿌연 블러(+원하면 픽셀 모자이크)로 덮습니다.
 * 영역 경계가 칼같이 잘려 보이지 않도록 상하좌우 가장자리를 원본과 부드럽게 섞습니다.
 * 기존 영상·사진에 이미 박혀 있는 외국 자막을 가릴 때 사용합니다.
 */
export function applyMosaic(ctx, m, alpha = 1, designW = DESIGN_W, designH = DESIGN_H) {
  if (!m || !m.on) return;
  const canvas = ctx.canvas;
  if (!canvas || !canvas.width || !canvas.height) return;
  const r = mosaicRect(m, designW, designH);
  const step = clamp(Number(m.strength) || 0, 0, 80);
  const blur = clamp(Number(m.blur) || 0, 0, 40);
  const pixelate = step >= MOSAIC_MIN_PX;
  if (!pixelate && blur < 0.4) return;

  const sx = canvas.width / designW;   // 디자인 좌표 → 캔버스 픽셀
  const sy = canvas.height / designH;

  // 블러가 가장자리에서 잘리지 않도록 영역을 조금 넓게(bleed) 잡습니다.
  const bleed = Math.ceil(Math.max(blur * 1.6, 6));
  const ex = r.x - bleed, ey = r.y - bleed;
  const ew = r.w + bleed * 2, eh = r.h + bleed * 2;
  const tw = Math.max(1, Math.round(ew * sx));
  const th = Math.max(1, Math.round(eh * sy));

  // 1) 픽셀 모자이크를 원하면 작은 캔버스로 축소해 조각을 만듭니다.
  let src = { c: canvas, x: ex * sx, y: ey * sy, w: ew * sx, h: eh * sy };
  if (pixelate) {
    const bw = Math.max(1, Math.round(ew / step));
    const bh = Math.max(1, Math.round(eh / step));
    if (scratch.width !== bw || scratch.height !== bh) {
      scratch.width = bw;
      scratch.height = bh;
    }
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'source-over';
    sctx.globalAlpha = 1;
    sctx.filter = 'none';
    sctx.imageSmoothingEnabled = false;
    sctx.clearRect(0, 0, bw, bh);
    try { sctx.drawImage(canvas, ex * sx, ey * sy, ew * sx, eh * sy, 0, 0, bw, bh); } catch (e) { return; }
    src = { c: scratch, x: 0, y: 0, w: bw, h: bh };
  }

  // 2) 블러를 입혀 임시 캔버스에 담습니다.
  if (soft.width !== tw || soft.height !== th) {
    soft.width = tw;
    soft.height = th;
  }
  softCtx.setTransform(1, 0, 0, 1, 0, 0);
  softCtx.globalCompositeOperation = 'source-over';
  softCtx.globalAlpha = 1;
  softCtx.filter = 'none';
  softCtx.clearRect(0, 0, tw, th);
  softCtx.imageSmoothingEnabled = !pixelate || blur > 0;
  softCtx.imageSmoothingQuality = 'high';
  if (blur > 0) softCtx.filter = `blur(${(blur * sx).toFixed(2)}px)`;
  try { softCtx.drawImage(src.c, src.x, src.y, src.w, src.h, 0, 0, tw, th); } catch (e) { return; }
  softCtx.filter = 'none';

  // 3) 상하좌우 가장자리를 투명하게 깎아 원본과 자연스럽게 스며들게 합니다.
  const rx = bleed * sx, ry = bleed * sy, rw = r.w * sx, rh = r.h * sy;
  const feather = Math.min(r.w, r.h) * FEATHER_RATIO;
  const fx = Math.min(rw / 2, Math.max(1.5, feather * sx));
  const fy = Math.min(rh / 2, Math.max(1.5, feather * sy));
  softCtx.globalCompositeOperation = 'destination-in';
  softCtx.fillStyle = edgeMask(softCtx, rx, 0, rx + rw, 0, rw, fx);
  softCtx.fillRect(0, 0, tw, th);
  softCtx.fillStyle = edgeMask(softCtx, 0, ry, 0, ry + rh, rh, fy);
  softCtx.fillRect(0, 0, tw, th);
  softCtx.globalCompositeOperation = 'source-over';

  // 4) 본 캔버스에 합성합니다.
  ctx.save();
  // 바깥(전환 중)에서 준 투명도에 곱해 집니다 — 크로스 페이드 중 가림 영역만 진해지지 않게.
  ctx.globalAlpha = ctx.globalAlpha * clamp(alpha, 0, 1);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  try { ctx.drawImage(soft, 0, 0, tw, th, ex, ey, ew, eh); } catch (e) { /* 무시 */ }
  ctx.restore();
}

function drawMosaicGuide(ctx) {
  const p = state.project;
  if (!p) return;
  const loc = locate(state.time);
  const clip = (loc && loc.clip) || p.clips[0];
  const m = mosaicOf(clip);
  if (!m.on) return;
  const r = mosaicRect(m);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  ctx.save();
  // 가로·세로 위치 안내선 (은은하게)
  ctx.setLineDash([8, 14]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,216,77,.32)';
  ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, DESIGN_H); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(DESIGN_W, cy); ctx.stroke();
  // 영역 점선 박스
  ctx.setLineDash([18, 14]);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(255,216,77,.92)';
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  // 중심 핸들
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(255,216,77,.92)';
  ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2);
  ctx.fill();
  // 위치 라벨
  const xPct = Math.round(clamp(Number(m.x != null ? m.x : 50), 0, 100));
  const yPct = Math.round(clamp(Number(m.y != null ? m.y : 78), 0, 100));
  const label = `자막 가림 · 가로 ${xPct}% · 세로 ${yPct}%`;
  ctx.font = '700 30px "Noto Sans KR", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(label).width;
  const ly = Math.max(38, r.y - 34);
  ctx.fillStyle = 'rgba(10,13,18,.62)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(r.x, ly - 27, tw + 26, 54, 12);
  else ctx.rect(r.x, ly - 27, tw + 26, 54);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,216,77,.98)';
  ctx.fillText(label, r.x + 13, ly);
  ctx.restore();
}

export function prepareCtx(ctx, w, h) {
  ctx.setTransform(w / DESIGN_W, 0, 0, h / DESIGN_H, 0, 0);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, rr); return; }
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function filterString(adj) {
  const b = 1 + (adj?.brightness || 0) / 100;
  const c = 1 + (adj?.contrast || 0) / 100;
  const s = 1 + (adj?.saturate || 0) / 100;
  if (b === 1 && c === 1 && s === 1) return 'none';
  return `brightness(${b.toFixed(3)}) contrast(${c.toFixed(3)}) saturate(${s.toFixed(3)})`;
}

/**
 * 글자를 피한 세로 띠(제목·배지 아래 ~ 자막 위). 화면에 실제로 들어 있는 글자만 봅니다.
 * 띠가 너무 좁아지면(null) 화면 전체를 씁니다.
 */
function textSafeBand() {
  const p = state.project;
  if (!p) return null;
  const bandBottom = DESIGN_H - SAFE_GAP;
  let top = SAFE_GAP;
  let bottom = bandBottom;
  const blockBottom = (st, text, pos) => {
    const lines = String(text).split('\n').length;
    const h = st.size * 1.16 * lines + (st.bg && st.bg.on ? (st.bg.padY || 0) * 2 : 0);
    return pos.y + h / 2;
  };
  const blockTop = (st, text, pos) => {
    const lines = String(text).split('\n').length;
    const h = st.size * 1.16 * lines + (st.bg && st.bg.on ? (st.bg.padY || 0) * 2 : 0);
    return pos.y - h / 2;
  };
  let upper = 0;
  let lower = DESIGN_H;
  let hasUpper = false;
  let hasLower = false;
  for (const seg of p.segments || []) {
    for (const key of ['title', 'badge']) {
      const text = String(seg[key] || '').trim();
      if (!text) continue;
      const st = p.texts[key];
      const pos = (seg.pos && seg.pos[key]) || { x: st.x, y: st.y };
      upper = Math.max(upper, blockBottom(st, text, pos));
      hasUpper = true;
    }
    const sub = String(seg.subtitle || '').trim();
    if (sub) {
      const st = p.texts.subtitle;
      const pos = (seg.pos && seg.pos.subtitle) || { x: st.x, y: st.y };
      lower = Math.min(lower, blockTop(st, sub, pos));
      hasLower = true;
    }
  }
  if (hasUpper) top = Math.max(top, upper + SAFE_GAP);
  if (hasLower) bottom = Math.min(bottom, lower - SAFE_GAP);
  if (bottom - top < DESIGN_H * MIN_BAND) return null;
  return { top, bottom };
}

// 담기 여백용 흐린 배경 — 작게 그린 뒤 늘려서 부드럽게 번지게 합니다.
const bgCanvas = document.createElement('canvas');
const bgCtx = bgCanvas.getContext('2d');

function drawBlurBackdrop(ctx, src, alpha, filter = '') {
  const bw = 64, bh = 114;
  if (bgCanvas.width !== bw || bgCanvas.height !== bh) { bgCanvas.width = bw; bgCanvas.height = bh; }
  const sw = src.videoWidth || src.naturalWidth || src.width || 0;
  const sh = src.videoHeight || src.naturalHeight || src.height || 0;
  if (!sw || !sh) return;
  const k = Math.max(bw / sw, bh / sh);
  const dw = sw * k, dh = sh * k;
  bgCtx.setTransform(1, 0, 0, 1, 0, 0);
  bgCtx.globalAlpha = 1;
  bgCtx.imageSmoothingEnabled = true;
  bgCtx.imageSmoothingQuality = 'high';
  bgCtx.clearRect(0, 0, bw, bh);
  try { bgCtx.drawImage(src, (bw - dw) / 2, (bh - dh) / 2, dw, dh); } catch (e) { return; }

  ctx.save();
  ctx.globalAlpha = ctx.globalAlpha * clamp(alpha, 0, 1);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // 아주 작게 그린 그림을 크게 늘리면 그 자체로 흐려집니다 — 거기에 살짝만 더 번지게.
  if ('filter' in ctx) ctx.filter = `${filter ? filter + ' ' : ''}blur(12px)`;
  try { ctx.drawImage(bgCanvas, -DESIGN_W * 0.05, -DESIGN_H * 0.05, DESIGN_W * 1.1, DESIGN_H * 1.1); } catch (e) { /* 무시 */ }
  ctx.filter = 'none';
  // 원본이 살짝 도드라지도록 어둡게
  ctx.globalAlpha = ctx.globalAlpha * 0.32;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
  ctx.restore();
}

function drawPlaceholder(ctx, text) {
  ctx.save();
  ctx.fillStyle = '#161b22';
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
  ctx.fillStyle = '#5d6675';
  ctx.font = '600 40px "Noto Sans KR", "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text || '미디어를 불러오는 중…', DESIGN_W / 2, DESIGN_H / 2);
  ctx.restore();
}

function drawClip(ctx, clip, local, alpha, tr = null, still = null) {
  if (!clip) return;
  const asset = getAsset(clip.assetId);
  if (!asset && !still) { drawPlaceholder(ctx, '미디어를 찾을 수 없습니다'); return; }

  let src = null, sw = 0, sh = 0, live = false, fromCache = false;
  if (still && still.canvas) {
    src = still.canvas; sw = still.w; sh = still.h;
  } else if (clip.kind === 'video') {
    const v = videoFor(clip.assetId);
    // readyState 규칙: 보고 있는 순간 디코딩이 끝나 있지 않으면(seek 중·버퍼링) 쓰지 않습니다.
    if (v && v.readyState >= 2 && v.videoWidth) { src = v; sw = v.videoWidth; sh = v.videoHeight; live = true; }
  } else {
    const img = imageFor(clip.assetId);
    if (img && img.complete && img.naturalWidth) { src = img; sw = img.naturalWidth; sh = img.naturalHeight; }
  }
  // 영상이 아직 준비되지 않았으면 '직전에 그린 프레임'을 그대로 그립니다 — 검은 화면 금지.
  if (!src && clip.kind === 'video') {
    const cached = cachedFrame(clip.assetId);
    if (cached) { src = cached.canvas; sw = cached.w; sh = cached.h; fromCache = true; }
  }
  // 컷 전환(들어오는 컷) — 크로스 페이드 · 줌 · 슬라이드. q: 0(전환 시작) → 1(완전히 들어옴)
  const q = tr ? clamp(tr.q, 0, 1) : 1;
  const trIn = tr ? easeOut(q) : 1;
  const trAlpha = tr && tr.type !== 'slide' ? trIn : 1;
  const trZoom = tr && tr.type === 'zoom' ? 1 + 0.12 * (1 - trIn) : 1;
  const trDx = tr && tr.type === 'slide' ? (1 - trIn) * DESIGN_W : 0;

  if (!src) {
    // 한 프레임도 아직 못 그린 경우(첫 로딩). 재생 중이거나 내보내기·썸네일 캔버스에서는
    // 어두운 판을 덮지 않고 아무것도 그리지 않아 화면이 '사라지는' 느낌이 나지 않게 하고,
    // 미리보기에서 멈춰 있을 때만 안내 판을 보여 줍니다.
    const isPreview = ctx.canvas && ctx.canvas.id === 'preview';
    if (isPreview && !state.playing) drawPlaceholder(ctx, '미디어를 불러오는 중…');
    noteStat('missing', clip, local);
    return;
  }
  if (live) rememberFrame(clip.assetId, src);
  if (fromCache) noteStat('fallback', clip, local);

  const dur = clipDur(clip);
  const p = clamp(local / Math.max(0.01, dur), 0, 1);

  // 담기(Fit) — 가로·정사각 사진은 가로 폭을 꽉 채우고 위아래 남는 자리만 흐리게 채웁니다.
  const contain = clipIsContain(clip);
  const band = { top: 0, bottom: DESIGN_H };
  const bandH = DESIGN_H;
  const base = contain
    ? Math.min(DESIGN_W / sw, bandH / sh)
    : Math.max(DESIGN_W / sw, DESIGN_H / sh);
  let scale = base * ((clip.zoom || 100) / 100);
  let ox = ((clip.offsetX || 0) / 100) * DESIGN_W;
  let oy = ((clip.offsetY || 0) / 100) * DESIGN_H;

  // ◆ 키프레임 모션 — 켜져 있으면 시작(◆)→끝(◆) 값 사이를 부드럽게 보간합니다.
  // 이때는 기존 모션 효과·확대·위치 값 대신 키프레임이 우선합니다(충돌 방지).
  const kf = kfOf(clip);
  let cam = { zoom: 1, dx: 0, dy: 0 };
  if (kf.on) {
    const e = kf.ease ? p * p * (3 - 2 * p) : p; // 카메라처럼 천천히 출발·도착
    const z = kf.a.zoom + (kf.b.zoom - kf.a.zoom) * e;
    scale = base * (z / 100);
    ox = ((kf.a.x + (kf.b.x - kf.a.x) * e) / 100) * DESIGN_W;
    oy = ((kf.a.y + (kf.b.y - kf.a.y) * e) / 100) * DESIGN_H;
  } else {
    // v13 켄번즈 — 줌인/줌아웃/패닝/틸트. 이징이 걸린 카메라처럼 천천히 출발해 천천히 멈춥니다.
    cam = motionCam(clip.motion, p);
  }

  const dw = sw * scale, dh = sh * scale;
  const dx = (DESIGN_W - dw) / 2 + ox;
  const dy = contain
    ? band.top + (bandH - dh) / 2 + oy
    : (DESIGN_H - dh) / 2 + oy;

  // 색감 프리셋(전체) + 클립별 밝기·대비·채도를 한 번에 — 미리보기·MP4 모두 같은 필터.
  const grade = gradeOf(state.project);
  const fAdj = filterString(clip.adjust);
  const filter = [grade.filter, fAdj === 'none' ? '' : fAdj].filter(Boolean).join(' ');

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1) * trAlpha;
  if (trZoom !== 1 || trDx) {
    ctx.translate(DESIGN_W / 2 + trDx, DESIGN_H / 2);
    ctx.scale(trZoom, trZoom);
    ctx.translate(-DESIGN_W / 2, -DESIGN_H / 2);
  }
  // 카메라 모션 — 사진과 흐린 배경을 함께 움직여, 화면에 빈 곳이 드러나지 않습니다.
  ctx.save();
  if (cam.zoom !== 1 || cam.dx || cam.dy) {
    ctx.translate(DESIGN_W / 2 + cam.dx * DESIGN_W, DESIGN_H / 2 + cam.dy * DESIGN_H);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-DESIGN_W / 2, -DESIGN_H / 2);
  }

  // 사진이 화면을 다 못 채우면 그 자리를 같은 사진의 흐린 배경으로 채웁니다.
  if (contain && (dw < DESIGN_W - 1 || dh < DESIGN_H - 1)) drawBlurBackdrop(ctx, src, 1, grade.filter);

  if (filter && 'filter' in ctx) ctx.filter = filter;
  try { ctx.drawImage(src, dx, dy, dw, dh); } catch (e) { /* 프레임 미준비 */ }
  ctx.filter = 'none';
  ctx.restore();  // 카메라

  // 기존 자막 가리기 — 이 클립에 자막 가림이 켜져 있으면 영역만 희뿌연 블러(원하면 픽셀화) 처리
  const mosaic = mosaicOf(clip);
  if (mosaic.on) applyMosaic(ctx, mosaic, 1);
  ctx.restore();  // 전환
}

function drawTextBlock(ctx, st, text, x, y, opts0 = {}) {
  const lines = String(text).split('\n').filter((l, i, a) => !(a.length > 1 && l === '' && i === a.length - 1));
  if (!lines.length || !lines.some((l) => l.trim())) return null;
  const weight = st.weight || 800;
  const fontOf = (size) => `${weight} ${size}px "${st.font}", "Noto Sans KR", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // ◆ 폭 맞춤(줄 단위) — Enter로 나눈 2~3줄 제목은 '가장 긴 줄' 하나만 기준으로 폭을 맞춥니다.
  //   그래서 한 줄에 다 밀어 넣을 때처럼 글씨가 작아지지 않고, 줄마다 큼직하게 그려집니다.
  //   (늘리지는 않습니다 — 설정한 글자 크기가 화면 폭 안에 들어오면 그대로 씁니다)
  const maxLineW = DESIGN_W - TEXT_MARGIN_X * 2;
  let size = Math.max(8, Number(st.size) || 72);
  ctx.font = fontOf(size);
  let maxW = 0;
  for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
  if (maxW > maxLineW) {
    size = Math.max(8, size * (maxLineW / maxW));
    ctx.font = fontOf(size);
    maxW = 0;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
  }

  const lineH = size * 1.16;
  const bg = st.bg || {};
  const blockH = lineH * lines.length;
  const boxW = maxW + (bg.on ? (bg.padX || 0) * 2 : 0);
  const boxH = blockH + (bg.on ? (bg.padY || 0) * 2 : 0);
  // 위아래로 화면 밖까지 넘치지 않게 — 3줄 제목도 상단 여백 안에서 잘리지 않습니다.
  //  · bottomLimit: 바로 아래 배지와 겹치지 않게 제목의 아랫변을 미리 비워 둡니다.
  let cy = y;
  if (opts0.bottomLimit != null && cy + boxH / 2 > opts0.bottomLimit) cy = opts0.bottomLimit - boxH / 2;
  if (cy - boxH / 2 < TEXT_EDGE_MIN) cy = TEXT_EDGE_MIN + boxH / 2;
  if (cy + boxH / 2 > DESIGN_H - TEXT_EDGE_MIN) cy = DESIGN_H - TEXT_EDGE_MIN - boxH / 2;
  const left = x - boxW / 2;
  const top = cy - boxH / 2;

  if (bg.on) {
    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * clamp((bg.opacity ?? 70) / 100, 0, 1);
    ctx.fillStyle = bg.color || '#000';
    roundRect(ctx, left, top, boxW, boxH, bg.radius || 0);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  if (st.shadow && st.shadow.on) {
    ctx.shadowColor = hexToRgba(st.shadow.color || '#000000', clamp((st.shadow.opacity ?? 50) / 100, 0, 1));
    ctx.shadowBlur = st.shadow.blur || 0;
    ctx.shadowOffsetX = st.shadow.x || 0;
    ctx.shadowOffsetY = st.shadow.y || 0;
  }
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  lines.forEach((line, i) => {
    const ly = top + (bg.on ? (bg.padY || 0) : 0) + lineH * (i + 0.5);
    if (st.stroke && st.stroke.on && st.stroke.width > 0) {
      ctx.lineWidth = st.stroke.width * 2;
      ctx.strokeStyle = st.stroke.color || '#000';
      ctx.strokeText(line, x, ly);
    }
    ctx.fillStyle = st.color || '#fff';
    ctx.fillText(line, x, ly);
  });
  ctx.restore();

  return { x: left, y: top, w: boxW, h: boxH };
}

function drawTexts(ctx, t, opts = {}) {
  const p = state.project;
  if (!p) return;
  const track = opts.track !== false;
  if (track) lastRects = [];
  const alpha = clamp(opts.alpha == null ? 1 : opts.alpha, 0, 1);
  const animate = opts.animate !== false;
  const keys = ['title', 'badge', 'subtitle'];
  // 제목·배지는 자기 시간(seg.t[key])을 가질 수 있습니다 — 블록 하나만 움직이도록. (v15d)
  const active = p.segments.filter((s) => keys.some((k) => {
    if (!s[k] || !String(s[k]).trim()) return false;
    const tt = segTimes(s, k);
    return t >= tt.start - 0.0001 && t < tt.end - 0.0001;
  }));
  for (const seg of active) {
    for (const key of keys) {
      const text = seg[key];
      if (!text || !String(text).trim()) continue;
      const tt = segTimes(seg, key);
      if (t < tt.start - 0.0001 || t >= tt.end - 0.0001) continue;
      const st = p.texts[key];
      const pos = (seg.pos && seg.pos[key]) || { x: st.x, y: st.y };
      // 컷이 시작하면 글자가 살짝 떠오르며/톡 튀며 나타납니다(기본: 부드럽게 떠오르기).
      const anim = animate ? textAnimState(textAnimOf(p, key), t - tt.start) : { alpha: 1, s: 1, dy: 0 };
      const a = alpha * anim.alpha;
      if (a <= 0.002) continue;
      let rect = null;
      // 제목이 2~3줄일 때 바로 아래 배지와 겹치지 않도록 배지 윗변을 비워 둡니다.
      let bottomLimit = null;
      if (key === 'title') {
        const bText = String(seg.badge || '').trim();
        const bst = p.texts.badge;
        const bpos = (seg.pos && seg.pos.badge) || { x: bst.x, y: bst.y };
        // 제목이 배지 위에 있을 때만(기본 배치) 배지 윗변을 비웁니다.
        if (bText && pos.y <= bpos.y) {
          const bLines = bText.split('\n').filter((l) => l.trim()).length || 1;
          const bH = (bst.size || 40) * 1.16 * bLines + (bst.bg && bst.bg.on ? (bst.bg.padY || 0) * 2 : 0);
          bottomLimit = bpos.y - bH / 2 - 8;
        }
      }
      ctx.save();
      ctx.globalAlpha = a;
      if (anim.s !== 1 || anim.dy) {
        ctx.translate(pos.x, pos.y + anim.dy);
        ctx.scale(anim.s, anim.s);
        ctx.translate(-pos.x, -pos.y);
        rect = drawTextBlock(ctx, st, text, pos.x, pos.y, { bottomLimit });
        if (rect) {
          rect = {
            x: pos.x + (rect.x - pos.x) * anim.s,
            y: pos.y + anim.dy + (rect.y - pos.y) * anim.s,
            w: rect.w * anim.s,
            h: rect.h * anim.s,
          };
        }
      } else {
        rect = drawTextBlock(ctx, st, text, pos.x, pos.y, { bottomLimit });
      }
      ctx.restore();
      if (rect && track) lastRects.push({ ...rect, key, segId: seg.id });
    }
  }
}

/** 색감 프리셋의 분위기 — 시네마틱 비네트, 따뜻한 빛 번짐 (글자 아래·영상 위) */
function drawGradeOverlay(ctx, grade) {
  if (!grade || (!grade.vignette && !grade.warm)) return;
  if (grade.vignette > 0) {
    const r0 = Math.min(DESIGN_W, DESIGN_H) * 0.34;
    const r1 = Math.hypot(DESIGN_W, DESIGN_H) * 0.56;
    const g = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H / 2, r0, DESIGN_W / 2, DESIGN_H / 2, r1);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.62, `rgba(0,0,0,${(grade.vignette * 0.3).toFixed(3)})`);
    g.addColorStop(1, `rgba(0,0,0,${grade.vignette.toFixed(3)})`);
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
  }
  if (grade.warm > 0) {
    const g = ctx.createLinearGradient(0, 0, 0, DESIGN_H);
    g.addColorStop(0, `rgba(255,184,110,${(grade.warm * 0.16).toFixed(3)})`);
    g.addColorStop(0.5, 'rgba(255,184,110,0)');
    g.addColorStop(1, `rgba(96,48,14,${(grade.warm * 0.13).toFixed(3)})`);
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
  }
}

/**
 * 우측 상단 광고 고지 — 미리보기·MP4·썸네일이 모두 이 함수 하나로 그립니다.
 * 흰색 작은 글자를 안전 여백 안 오른쪽 위에 고정합니다(배경 박스는 선택).
 */
export function drawAdNotice(ctx, t) {
  const p = state.project;
  const ad = p && p.ad;
  if (!ad || !ad.on) return;
  const text = String(ad.text == null ? '광고' : ad.text).trim();
  if (!text) return;
  const dur = totalDuration();
  if (dur <= 0.01) return;
  const start = Math.max(0, Number(ad.start) || 0);
  const end = Number(ad.end) > 0 ? Math.min(dur, Number(ad.end)) : dur;
  if (t < start - 1e-6 || t >= end - 1e-6) return;

  const size = clamp(Number(ad.size) || 30, 12, 120);
  const opacity = clamp(Number(ad.opacity == null ? 88 : ad.opacity) / 100, 0, 1);
  const mx = clamp(Number(ad.mx == null ? 36 : ad.mx), 0, 500);
  const my = clamp(Number(ad.my == null ? 44 : ad.my), 0, 900);
  const bg = ad.bg || {};

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${size}px "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
  const w = ctx.measureText(text).width;
  const x = DESIGN_W - mx;
  const y = my;
  if (bg.on) {
    const padX = clamp(Number(bg.padX) || 8, 0, 80);
    const padY = clamp(Number(bg.padY) || 4, 0, 60);
    ctx.save();
    ctx.globalAlpha = opacity * clamp((Number(bg.opacity == null ? 40 : bg.opacity)) / 100, 0, 1);
    ctx.fillStyle = bg.color || '#000000';
    roundRect(ctx, x - w - padX, y - padY, w + padX * 2, size * 1.16 + padY * 2, Number(bg.radius) || 6);
    ctx.fill();
    ctx.restore();
  }
  // 어떤 화면 위에서도 읽히도록 얆은 그림자만 (영상 자체를 가리지 않습니다)
  ctx.shadowColor = 'rgba(0,0,0,.55)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = ad.color || '#ffffff';
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** 프레임 한 장 그리기. 캔버스 크기는 어떤 값이든 1080x1920 좌표계로 변환됩니다. */
export function renderFrame(ctx, t, opts = {}) {
  const canvas = ctx.canvas;
  frameStats.renders++;
  prepareCtx(ctx, canvas.width, canvas.height);
  ctx.save();
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

  const p = state.project;
  const clips = p ? p.clips : [];
  let incoming = null;   // 전환 중 들어오는 컷(깜박임 연출용)
  if (clips.length) {
    const total = clips.reduce((a, c) => a + clipDur(c), 0);
    const tt = clamp(t, 0, Math.max(0, total) - 0.0001);
    const loc = locate(tt);
    if (loc) {
      const prev = loc.index > 0 ? clips[loc.index - 1] : null;
      const type = loc.clip.transition || 'cut';
      // 전환 길이 — 컷 길이의 절반을 넘지 않게(짧은 컷에서도 자연스럽게)
      const T = prev ? Math.min(transitionDur(p), loc.dur * 0.45, clipDur(prev) * 0.45) : 0;
      const on = !!(prev && T > 0.04 && type !== 'cut' && type !== 'none' && loc.local < T);
      if (on) {
        const q = clamp(loc.local / T, 0, 1);
        const prevDur = clipDur(prev);
        // ① 나가는 컷 — 마지막 프레임. 글자는 전환 앞부분에서 빨리 사라져 두 자막이 겹쳐 보이지 않게 합니다.
        //    같은 원본을 나눈 컷이면 같은 <video> 하나라 과거 프레임을 되살릴 수 없으므로,
        //    컷 직전에 담아 둔 스틸(rememberClipStill)을 쓰고 없으면 그리지 않습니다(검은 판 대신).
        let prevStill = getClipStill(prev);
        if (!prevStill && prev.kind === 'video') {
          // 아직 스틸이 없을 때: 엘리먼트가 아직 '앞 컷 구간'을 들고 있으면(정지 상태에서 컷 안으로 들어온 경우)
          // 그 프레임을 그대로 담아 씁니다.
          const pv = videoFor(prev.assetId);
          const cur = Number(pv && pv.currentTime);
          const tin = Number(prev.trimIn) || 0;
          const tout = Number(prev.trimOut == null ? prev.srcDuration : prev.trimOut) || 0;
          if (pv && pv.readyState >= 2 && !pv.seeking && cur >= tin - 0.02 && cur <= tout + 0.02) {
            rememberClipStill(prev, pv);
            prevStill = getClipStill(prev);
          }
        }
        drawClip(ctx, prev, Math.max(0, prevDur - 0.001), 1, null, prevStill);
        drawTexts(ctx, Math.max(0, loc.start - 0.001), { track: false, alpha: 1 - easeOut(clamp(q / 0.4, 0, 1)) });
        // ② 들어오는 컷 — 크로스 페이드 · 줌 · 슬라이드
        drawClip(ctx, loc.clip, loc.local, 1, { type, q });
        const tAlpha = type === 'slide' ? clamp((q - 0.25) / 0.75, 0, 1) : easeOut(q);
        drawTexts(ctx, tt, { alpha: tAlpha });
        incoming = { type, q };
      } else {
        drawClip(ctx, loc.clip, loc.local, 1);
        drawTexts(ctx, tt);
      }
    }
    drawGradeOverlay(ctx, gradeOf(p));
    // 밝은 플래시 — 전환 한가운데에서 흰 빛이 확 번졌다 사라집니다.
    if (incoming && incoming.type === 'flash') {
      const a = Math.sin(Math.PI * clamp(incoming.q, 0, 1)) * 0.78;
      if (a > 0.004) {
        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
        ctx.restore();
      }
    }
  } else {
    ctx.save();
    const g = ctx.createLinearGradient(0, 0, 0, DESIGN_H);
    g.addColorStop(0, '#141a22');
    g.addColorStop(1, '#0a0d12');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
  }

  // 가이드(점선·위치 안내)는 미리보기에서만. 블러 박스를 끄는 동안에도 보여 줍니다.
  // MP4·캐러셀·썸네일 내보내기는 renderFrame(ctx, t)로 가이드 없이 그립니다.
  if (opts.guide && (guideOn || mosaicDragging)) drawMosaicGuide(ctx);
  // 우측 상단 광고 고지 — 미리보기·MP4가 똑같이 그립니다.
  drawAdNotice(ctx, clamp(t, 0, Math.max(0, totalDuration() - 0.0001)));
  ctx.restore();
}

/** 미리보기에서 글자를 집어 드래그할 때 사용합니다. */
export function hitTestText(x, y) {
  for (let i = lastRects.length - 1; i >= 0; i--) {
    const r = lastRects[i];
    const pad = 12;
    if (x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad) return r;
  }
  return null;
}

export function getTextRects() { return lastRects; }
