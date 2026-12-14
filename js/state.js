// state.js — 프로젝트 상태 · 저장 · 시간 계산
import { idbGet, idbPut, idbAll } from './db.js';
import { uid, clamp, debounce, emit } from './util.js';
import { FX_VERSION, autoAssignMotions, isMotion, isTransition } from './fx.js';

export const TEXT_KEYS = ['title', 'badge', 'subtitle'];
export const TEXT_LABEL = { title: '제목', badge: '배지', subtitle: '자막' };

export function defaultStyle(key) {
  const base = {
    font: 'Noto Sans KR',
    size: 72,
    weight: 800,
    color: '#ffffff',
    stroke: { on: false, color: '#000000', width: 3 },
    shadow: { on: true, color: '#000000', opacity: 55, x: 0, y: 6, blur: 14 },
    bg: { on: false, color: '#000000', opacity: 70, radius: 16, padX: 24, padY: 12 },
    anim: 'rise',   // 등장 애니메이션 (rise · pop · fade · none)
    x: 540,
    y: 240,
  };
  if (key === 'title') return { ...base, size: 76, y: 208 };
  if (key === 'badge') {
    return {
      ...base, size: 40, y: 318,
      bg: { on: true, color: '#ff3b6b', opacity: 100, radius: 99, padX: 26, padY: 12 },
      shadow: { on: true, color: '#000000', opacity: 35, x: 0, y: 4, blur: 10 },
    };
  }
  return {
    ...base, size: 50, weight: 700, y: 1420,
    bg: { on: false, color: '#000000', opacity: 65, radius: 12, padX: 22, padY: 10 },
    shadow: { on: true, color: '#000000', opacity: 60, x: 0, y: 4, blur: 12 },
  };
}

// ── 우측 상단 광고 고지 (v15) ───────────────────────────
//  · 제휴·광고 콘텐츠에 필요한 '광고' 표기를 미리보기·MP4에 똑같이 그립니다.
//  · 기본은 꺼짐 — 정보성 글에 '광고'가 붙지 않게. 제품 정보로 릴스를 자동 만들면 자동으로 켜집니다.
//  · mx = 오른쪽 여백(px), my = 위 여백(px), 1080×1920 기준 · start/end = 표시 구간(초, end 0 = 끝까지)
export const AD_DEFAULT = {
  on: false,
  text: '광고',
  size: 30,
  opacity: 88,
  color: '#ffffff',
  bg: { on: false, color: '#000000', opacity: 40, radius: 6, padX: 8, padY: 4 },
  mx: 36,
  my: 44,
  start: 0,
  end: 0,
};

export const MOSAIC_DEFAULT = {
  on: false,
  x: 50,        // 가림 영역 중심 X (%) — 화면 가운데(미리보기에서 끌어 옮길 수 있음)
  y: 78,        // 가림 영역 중심 Y (%) — 하단 자막 글자 줄 주변
  h: 9,         // 높이 (%) — 글자 한 줄만
  w: 68,        // 너비 (%) — 양옆 배경은 건드리지 않음
  strength: 0,  // 모자이크 조각 크기 (1080 기준 px, 0 = 픽셀화 없이 희뿌연 블러만)
  blur: 11,     // 희뿌연 블러 (px)
};

// ── 다이아몬드(◆ 키프레임) 카메라 모션 ─────────────────
// a = 클립 첫 화면(◆ 시작), b = 클립 마지막 화면(◆ 끝)
// zoom: 확대 %, x·y: 화면 기준 이동 % (-면 왼쪽/위, +면 오른쪽/아래)
export const KF_DEFAULT = {
  on: false,
  a: { zoom: 100, x: 0, y: 0 },
  b: { zoom: 100, x: 0, y: 0 },
  ease: true,
};

/** 클립의 키프레임 설정을 항상 완전한 모양으로 돌려줍니다(예전 저장본 호환). */
export function kfOf(clip) {
  const k = (clip && clip.kf) || {};
  const num = (v, def, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, lo, hi) : def;
  };
  const side = (v) => ({
    zoom: num(v && v.zoom, KF_DEFAULT.a.zoom, 100, 300),
    x: num(v && v.x, KF_DEFAULT.a.x, -50, 50),
    y: num(v && v.y, KF_DEFAULT.a.y, -50, 50),
  });
  return { on: !!k.on, ease: k.ease !== false, a: side(k.a), b: side(k.b) };
}

// 예전 기본값(배경까지 넓게 덮는 굵은 블록 모자이크) — 저장본을 새 기본값으로 옮길 때 씁니다.
const LEGACY_MOSAIC_DEFAULT = { y: 76, h: 18, w: 100, strength: 32, blur: 4 };

export function defaultProject() {
  return {
    version: 1,
    fxVersion: FX_VERSION,
    name: '새 릴스',
    clips: [],
    // 목표 총 길이(초) — '자동 컷 맞추기'·'릴스 자동 만들기'·'자막만 생성하기'가 모두 이 값을 씁니다.
    //  한 번 정한 값(예: 20초)은 다시 15초로 되돌아가지 않고 프로젝트에 남습니다. (v19)
    fitTarget: 20,
    // v13 영상미 — 전체 색감 프리셋과 컷 전환 길이(초)
    grade: 'original',
    transitionDur: 0.3,
    mosaic: { ...MOSAIC_DEFAULT },
    texts: {
      title: defaultStyle('title'),
      badge: defaultStyle('badge'),
      subtitle: defaultStyle('subtitle'),
    },
    segments: [
      { id: uid('seg'), start: 0, end: 4, title: '', badge: '', subtitle: '', pos: {} },
    ],
    // origOn: 영상 클립에 담긴 '원본 소리(원본 음악)'를 쓸지 — 기본은 꺼짐(음소거).
    //  유튜브·인스타에 올릴 때 원본 음악은 저작권에 걸리기 쉬워 기본 OFF로 두고, 3. 소리 탭에서 한 번에 켜고 끕니다.
    audio: { narration: null, bgm: null, sfx: [], customSfx: [], voice: [], narrRate: 1, narrVoice: '', origOn: false },
    // 자막·나레이션 1:1 연동 (기본 ON) — 자막을 옮기거나 길이를 바꾸면 나레이션도 같이 따라갑니다.
    linkNarr: true,
    // 우측 상단 광고 고지 (기본 꺼짐 · 2번 탭에서 켜고 문구를 고릅니다. 제품 자동 만들기는 자동으로 켬)
    ad: JSON.parse(JSON.stringify(AD_DEFAULT)),
    // 제품 정보(자막 생성 재료) — 앱을 닫았다 열어도 남습니다.
    product: { name: '', url: '', notes: '' },
    // 여러 영상 짜집기(AI 장면 분할·선택) 결과 — 1번 탭 카드·고른 컷을 그대로 기억합니다. (v23)
    sceneCut: null,
    // 비슷한 영상 찾기 — 상품명과 중국어 검색어를 그대로 기억합니다.
    similar: { ko: '', zh: '' },
    // 전체 자막 위치 같이 움직이기 (기본 ON) — 자막 하나를 옮기면 모든 구간이 같은 X/Y 로 정렬됩니다.
    posLink: true,
    export: { width: 1080, height: 1920, fps: 30, realtime: false, bitrateMbps: 8, carouselRatio: '4:5', carouselCount: 5 },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export const state = {
  project: null,
  assets: new Map(),       // id -> { id, name, kind, mime, size, blob, url, duration, width, height, thumb }
  time: 0,
  playing: false,
  muted: false,
  sel: { clip: 0, text: 'title', segment: 0, sfx: null },
  tlSel: null,          // 타임라인에서 고른 블록 {kind,id,key,index}
  tlZoom: 1,            // 타임라인 배율(배수) — 맞춤 = 1
  mixDirty: true,
  savedAt: 0,
};

// ── 자산 ──────────────────────────────────────────────
export function addAssetRecord(rec) {
  const url = URL.createObjectURL(rec.blob);
  const full = { ...rec, url };
  state.assets.set(rec.id, full);
  return full;
}
export function getAsset(id) { return state.assets.get(id) || null; }

/**
 * 이 클립을 '담기(Fit)'로 그릴지 정합니다.
 *  · 사용자가 화면 맞춤을 직접 고른 클립(fitSet)은 그 선택을 그대로 따릅니다.
 *  · 세로 사진(h > w)은 블러 없이 화면에 꽉 채우고(fill), 가로·정사각(w >= h)만 담기로 둡니다.
 */
export function clipIsContain(clip) {
  if (!clip) return false;
  if (clip.fitSet) return clip.fit === 'fit';
  if (clip.kind !== 'image') return false;
  const a = getAsset(clip.assetId);
  const w = Number(a && a.width) || 0;
  const h = Number(a && a.height) || 0;
  if (!w || !h) return clip.fit === 'fit';
  return w >= h;
}
export function removeAsset(id) {
  const a = state.assets.get(id);
  if (!a) return;
  if (a.url) URL.revokeObjectURL(a.url);
  state.assets.delete(id);
}
export async function loadAssets() {
  let rows = [];
  try { rows = await idbAll('assets'); } catch (e) { rows = []; }
  for (const rec of rows) {
    if (!rec || !rec.blob) continue;
    addAssetRecord(rec);
  }
  return rows.length;
}
export async function persistAsset(rec) {
  await idbPut('assets', rec);
}

// ── 시간 ─────────────────────────────────────────────
export function clipDur(clip) {
  if (!clip) return 0;
  if (clip.kind === 'image') return Math.max(0.2, clip.duration || 3);
  const tin = clip.trimIn || 0;
  const tout = clip.trimOut == null ? (clip.srcDuration || 0) : clip.trimOut;
  return Math.max(0.1, (tout - tin) / Math.max(0.1, clip.speed || 1));
}
export function clipStart(i) {
  let s = 0;
  const clips = state.project ? state.project.clips : [];
  for (let k = 0; k < i && k < clips.length; k++) s += clipDur(clips[k]);
  return s;
}
export function totalDuration() {
  const clips = state.project ? state.project.clips : [];
  return clips.reduce((a, c) => a + clipDur(c), 0);
}

/**
 * 이 프로젝트의 목표 총 길이(초). 한 번 정한 값은 저장되어 어느 자동 기능이든
 * 같은 값을 씁니다 — 예전처럼 자동 기능을 누를 때마다 15초로 되돌아가지 않습니다. (v19)
 */
export function fitTargetNow() {
  const n = Number(state.project && state.project.fitTarget);
  return Number.isFinite(n) && n >= 2 ? Math.min(180, n) : 20;
}

/** 목표 총 길이를 정하고 저장합니다. */
export function setFitTarget(sec) {
  const p = state.project;
  if (!p) return 20;
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 2) return fitTargetNow();
  p.fitTarget = Math.round(Math.min(180, n) * 10) / 10;
  persist();
  return p.fitTarget;
}
export function locate(t) {
  const clips = state.project ? state.project.clips : [];
  let start = 0;
  for (let i = 0; i < clips.length; i++) {
    const d = clipDur(clips[i]);
    if (t < start + d || i === clips.length - 1) {
      return { index: i, clip: clips[i], start, local: clamp(t - start, 0, d), dur: d };
    }
    start += d;
  }
  return null;
}
export function activeSegment(t) {
  const segs = state.project ? state.project.segments : [];
  return segs.find((s) => t >= s.start - 1e-6 && t < s.end - 1e-6) || null;
}
export function ensureSegments() {
  const p = state.project;
  if (!p) return;
  const dur = totalDuration();
  if (!p.segments.length) {
    p.segments.push({ id: uid('seg'), start: 0, end: Math.max(1, dur || 4), title: '', badge: '', subtitle: '', pos: {} });
  }
  for (const s of p.segments) {
    s.start = clamp(s.start, 0, Math.max(0, dur || s.end));
    s.end = clamp(s.end, s.start + 0.2, Math.max(s.start + 0.2, dur || s.end));
    if (!s.pos) s.pos = {};
  }
  // 글자를 아직 안 넣은 구간만 영상 전체 길이를 덮도록 맞춥니다.
  // (v15d) 사람이 한 블록이라도 움직였으면 절대 건드리지 않습니다 — 예전에는
  //   마지막 구간을 끝까지 늘리고 첫 구간을 0초로 당겨서, 블록 하나를 줄여도
  //   전체가 같이 늘고 줄어드는 것처럼 보였습니다.
  const untouched = !p.segments.some((s) => String(s.subtitle || s.title || s.badge || '').trim());
  if (untouched) {
    p.segments.sort((a, b) => a.start - b.start);
    if (p.segments.length === 1 && dur > 0.3) {
      const only = p.segments[0];
      only.start = 0;
      only.end = dur;
    }
    if (dur > 0.3) {
      const last = p.segments[p.segments.length - 1];
      if (last.end < dur - 0.05) last.end = dur;
      const first = p.segments[0];
      if (first.start > 0.05) first.start = 0;
    }
  }
  p.segments.sort((a, b) => a.start - b.start);
}

/**
 * 제목·배지 블록의 시간 (v15d)
 *  · 자막과 같은 구간을 쓰되, 제목·배지를 따로 끌면 그 키만 자기 시간(seg.t[key])을 가집니다.
 *  · 그래서 제목 하나를 줄여도 배지·자막·나레이션·클립이 따라 움직이지 않습니다.
 */
export function segTimes(seg, key = 'subtitle') {
  if (!seg) return { start: 0, end: 0 };
  const o = seg.t && seg.t[key];
  const s = o && Number.isFinite(Number(o.start)) ? Number(o.start) : (Number(seg.start) || 0);
  const e = o && Number.isFinite(Number(o.end)) ? Number(o.end) : (Number(seg.end) || 0);
  return { start: s, end: Math.max(s + 0.2, e) };
}

/** 제목·배지 키 시간을 따로 저장합니다(자막은 구간 시간 자체를 씁니다). */
export function setSegTimes(seg, key, start, end) {
  if (!seg) return;
  if (!key || key === 'subtitle') {
    seg.start = Math.round((Number(start) || 0) * 100) / 100;
    seg.end = Math.round((Number(end) || 0) * 100) / 100;
    return;
  }
  seg.t = seg.t || {};
  seg.t[key] = {
    start: Math.round((Number(start) || 0) * 100) / 100,
    end: Math.round((Number(end) || 0) * 100) / 100,
  };
}

/** 키 시간을 지워 구간 시간을 그대로 따르게 합니다. */
export function clearSegTimes(seg, key) {
  if (!seg || !seg.t || !key) return;
  delete seg.t[key];
}
export function textPos(key, t) {
  const seg = activeSegment(t);
  const st = state.project.texts[key];
  const p = seg && seg.pos && seg.pos[key];
  if (p) return { x: p.x, y: p.y, seg };
  return { x: st.x, y: st.y, seg };
}

// ── 자막 위치 (전체 같이 / 구간만) ────────────────────
export function posLinked() {
  return !state.project || state.project.posLink !== false;
}

export function setPosLink(on) {
  if (!state.project) return;
  state.project.posLink = !!on;
}

/** 지금 위치를 모든 구간에 똑같이 적용합니다(일렬 정렬). */
export function applyPosAllSegments(key, x, y) {
  const p = state.project;
  if (!p || !p.texts[key]) return { x, y };
  const nx = clamp(Number(x) || 0, 0, 1080);
  const ny = clamp(Number(y) || 0, 0, 1920);
  for (const s of p.segments || []) {
    s.pos = s.pos || {};
    s.pos[key] = { x: nx, y: ny };
  }
  p.texts[key].x = nx;
  p.texts[key].y = ny;
  return { x: nx, y: ny };
}

/**
 * 글자 위치를 옮길 때의 단일 통로.
 *  · posLink 가 켜져 있으면(기본) 모든 구간이 같은 위치로 함께 움직입니다.
 *  · 꺼져 있으면 지금 구간만 움직입니다.
 */
export function applyTextPos(key, x, y, segId = null) {
  const p = state.project;
  if (!p || !p.texts[key]) return { x, y };
  if (posLinked()) return applyPosAllSegments(key, x, y);
  const nx = clamp(Number(x) || 0, 0, 1080);
  const ny = clamp(Number(y) || 0, 0, 1920);
  const seg = (segId && (p.segments || []).find((s) => s.id === segId))
    || activeSegment(state.time)
    || (p.segments || []).find((s) => s.id === state.sel.segment)
    || null;
  if (seg) {
    seg.pos = seg.pos || {};
    seg.pos[key] = { x: nx, y: ny };
  } else {
    p.texts[key].x = nx;
    p.texts[key].y = ny;
  }
  return { x: nx, y: ny };
}

// ── 저장 ─────────────────────────────────────────────
const save = debounce(async () => {
  const p = state.project;
  if (!p) return;
  p.updatedAt = Date.now();
  emit('save:start');
  try {
    await idbPut('project', JSON.parse(JSON.stringify(p)), 'current');
    state.savedAt = Date.now();
    emit('save:done');
  } catch (e) {
    console.error(e);
    emit('save:error', e);
  }
}, 550);

export function persist() { save(); }
export function persistNow() { save.flush(); }

export async function loadProject() {
  let p = null;
  try { p = await idbGet('project', 'current'); } catch (e) { p = null; }
  if (!p || !p.clips) {
    state.project = defaultProject();
  } else {
    // 기본값 병합 (이전 저장본 호환)
    const prevFx = Number(p.fxVersion) || 0;
    const d = defaultProject();
    state.project = {
      ...d, ...p,
      texts: {
        title: { ...d.texts.title, ...(p.texts && p.texts.title) },
        badge: { ...d.texts.badge, ...(p.texts && p.texts.badge) },
        subtitle: { ...d.texts.subtitle, ...(p.texts && p.texts.subtitle) },
      },
      mosaic: { ...d.mosaic, ...(p.mosaic || {}) },
      ad: { ...d.ad, ...(p.ad || {}), bg: { ...d.ad.bg, ...((p.ad && p.ad.bg) || {}) } },
      fitTarget: Number(p.fitTarget) > 0 ? Number(p.fitTarget) : d.fitTarget,
      product: { ...d.product, ...(p.product || {}) },
      sceneCut: p.sceneCut && typeof p.sceneCut === 'object' ? p.sceneCut : null,
      similar: { ...d.similar, ...(p.similar || {}) },
      audio: { narration: null, bgm: null, sfx: [], customSfx: [], voice: [], origOn: false, ...(p.audio || {}) },
      export: { ...d.export, ...(p.export || {}) },
      segments: Array.isArray(p.segments) && p.segments.length ? p.segments : d.segments,
    };
    // 저장본에 origOn이 없으면(예전 프로젝트) 기본값 그대로 '원본 소리 꺼짐'으로 시작합니다.
    state.project.audio.origOn = state.project.audio.origOn === true;
    migrateMosaic(state.project.mosaic);
    for (const c of state.project.clips || []) { if (c.mosaic) migrateMosaic(c.mosaic); }
    if (prevFx < FX_VERSION) {
      migrateFx(state.project);
      state.project.fxVersion = FX_VERSION;
      saveNow();
    }
  }
  mixDirty();
  return state.project;
}

/**
 * v12 → v13 저장본 손질(한 번만).
 *  · 컷 전환이 '컷'으로 굳어 있던 프로젝트도 첫 컷 다음부터 크로스 페이드가 되게
 *  · 모션이 '없음'인 사진 컷은 인접 컷과 겹치지 않게 자동 교차 모션을 배정
 *  · 글자 등장 애니메이션 기본값(부드럽게 떠오르기)을 채움
 * 예전 화면 그대로가 좋으면 편집기에서 컷별로 '없음'/'정지'로 되돌리면 됩니다.
 */
export function upgradeFx(p) {
  if (!p) return false;
  if (Number(p.fxVersion) >= FX_VERSION) return false;
  migrateFx(p);
  return true;
}

/** 실제 손질 — loadProject(예전 저장본)·프로젝트 불러오기에서 부릅니다. */
export function migrateFx(p) {
  if (!p) return false;
  const clips = p.clips || [];
  clips.forEach((c, i) => {
    if (!c) return;
    if (!isTransition(c.transition) || c.transition === 'cut') {
      if (i > 0) c.transition = 'fade';
    }
    if (!isMotion(c.motion)) c.motion = 'none';
    // 이미 골라 둔 모션(줌인·패닝 등)은 그대로 지킵니다 — '없음'인 컷만 자동 교차로 채웁니다.
    if (c.motion && c.motion !== 'none') c.motionSet = true;
  });
  autoAssignMotions(clips);
  for (const k of TEXT_KEYS) {
    const st = p.texts && p.texts[k];
    if (st && !st.anim) st.anim = 'rise';
  }
  if (p.grade == null) p.grade = 'original';
  if (!(Number(p.transitionDur) > 0)) p.transitionDur = 0.3;
  p.fxVersion = FX_VERSION;
  return true;
}

function saveNow() {
  const p = state.project;
  if (!p) return;
  p.updatedAt = Date.now();
  idbPut('project', JSON.parse(JSON.stringify(p)), 'current').catch((e) => console.warn(e));
}

export function mixDirty() { state.mixDirty = true; }

/** 클립에 따로 저장한 모자이크 설정이 있으면 그것을, 없으면 전체 설정을 씁니다. */
export function mosaicOf(clip) {
  const p = state.project;
  const base = (p && p.mosaic) || MOSAIC_DEFAULT;
  const merged = { ...MOSAIC_DEFAULT, ...base };
  if (clip && clip.mosaic) return { ...merged, ...clip.mosaic };
  return merged;
}

/** 예전 기본값 그대로인 저장본은 새 기본값(글자 영역만 희뿌연 블러)으로 옮깁니다. */
function migrateMosaic(m) {
  if (!m || m.on) return;
  const same = Object.keys(LEGACY_MOSAIC_DEFAULT).every((k) => Number(m[k]) === LEGACY_MOSAIC_DEFAULT[k]);
  if (same) Object.assign(m, { y: MOSAIC_DEFAULT.y, h: MOSAIC_DEFAULT.h, w: MOSAIC_DEFAULT.w, strength: MOSAIC_DEFAULT.strength, blur: MOSAIC_DEFAULT.blur });
}

export function newProject() {
  state.project = defaultProject();
  state.time = 0;
  state.sel = { clip: 0, text: 'title', segment: 0, sfx: null };
  state.mixDirty = true;
  persist();
}
