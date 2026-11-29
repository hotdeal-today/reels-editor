// fx.js — v13 영상미 정의
//  · 사진 컷 카메라 모션(Ken Burns) · 컷 전환 · 색감 프리셋 · 글자 등장 애니메이션
//  미리보기(render.js)와 MP4 내보내기(export.js)가 같은 renderFrame 을 쓰므로 이 값 하나로 양쪽이 똑같이 움직입니다.
import { clamp } from './util.js';

export const FX_VERSION = 13;

// ── 이징 ───────────────────────────────────────────────
export function easeInOut(t) { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); }
export function easeOut(t) { const x = clamp(t, 0, 1); return 1 - (1 - x) * (1 - x); }
export function easeOutBack(t) {
  const x = clamp(t, 0, 1);
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

// ── 1) 컷 카메라 모션 ──────────────────────────────────
export const MOTIONS = [
  { id: 'none', label: '정지', short: '정지' },
  { id: 'zoomIn', label: '줌인', short: '줌인' },
  { id: 'zoomOut', label: '줌아웃', short: '줌아웃' },
  { id: 'panLR', label: '좌→우 패닝', short: '패닝→' },
  { id: 'panRL', label: '우→좌 패닝', short: '패닝←' },
  { id: 'tiltTB', label: '위→아래 틸트', short: '틸트↓' },
  { id: 'tiltBT', label: '아래→위 틸트', short: '틸트↑' },
];
export const MOTION_LABEL = Object.fromEntries(MOTIONS.map((m) => [m.id, m.label]));
export const MOTION_SHORT = Object.fromEntries(MOTIONS.map((m) => [m.id, m.short]));

export function isMotion(id) { return MOTIONS.some((m) => m.id === id); }

// 자동 교차 순서 — 이웃한 두 컷이 같은 방향이 되지 않게 배열 자체를 번갈아 둡니다.
export const AUTO_MOTION_SEQ = ['zoomIn', 'panLR', 'zoomOut', 'panRL', 'tiltTB', 'zoomIn', 'tiltBT', 'zoomOut'];

export function autoMotionAt(i, prev) {
  const seq = AUTO_MOTION_SEQ;
  let m = seq[((i % seq.length) + seq.length) % seq.length];
  if (m === prev) m = seq[(i + 1) % seq.length];
  if (m === prev) m = 'zoomIn';
  return m;
}

/**
 * 사진 컷에 모션을 자동 배정합니다 — 인접 컷이 같은 방향이 되지 않게 교차.
 *  · 영상 클립은 원본 움직임이 있어 그대로 둡니다.
 *  · ◆ 키프레임이 켜진 컷은 키프레임이 우선이므로 건드리지 않습니다.
 *  · force=false 면 사용자가 직접 고른 컷(motionSet)은 그대로 두고, 그 방향만 다음 컷에서 피합니다.
 * @returns {number} 바뀐 컷 수
 */
export function autoAssignMotions(clips, opts = {}) {
  const force = !!opts.force;
  let prev = '';
  let i = 0;
  let changed = 0;
  for (const c of clips || []) {
    if (!c) continue;
    if (c.kind === 'video') { prev = ''; continue; }
    if (c.kf && c.kf.on) { prev = ''; continue; }
    if (!force && c.motionSet) { prev = c.motion || 'none'; continue; }
    const m = autoMotionAt(i++, prev);
    if (c.motion !== m) changed++;
    c.motion = m;
    c.motionSet = false;
    prev = m;
  }
  return changed;
}

/** 한 컷의 카메라 값. p = 0~1 (클립 안 위치). zoom 배율 · dx/dy 는 화면 크기 대비 비율. */
export function motionCam(motion, p) {
  const e = easeInOut(p);
  switch (motion) {
    case 'zoomIn': return { zoom: 1 + 0.11 * e, dx: 0, dy: 0 };
    case 'zoomOut': return { zoom: 1.11 - 0.11 * e, dx: 0, dy: 0 };
    // 확대 1.11 → 양옆 0.055 만큼 여유. 이동은 ±0.04 라 빈 곳이 생기지 않습니다.
    case 'panLR': return { zoom: 1.11, dx: (-0.5 + e) * 0.08, dy: 0 };
    case 'panRL': return { zoom: 1.11, dx: (0.5 - e) * 0.08, dy: 0 };
    case 'tiltTB': return { zoom: 1.11, dx: 0, dy: (-0.5 + e) * 0.07 };
    case 'tiltBT': return { zoom: 1.11, dx: 0, dy: (0.5 - e) * 0.07 };
    default: return { zoom: 1, dx: 0, dy: 0 };
  }
}

// ── 2) 컷 전환 ─────────────────────────────────────────
export const TRANSITIONS = [
  { id: 'cut', label: '없음 (바로 컷)' },
  { id: 'fade', label: '크로스 페이드' },
  { id: 'zoom', label: '부드러운 줌 전환' },
  { id: 'slide', label: '슬라이드' },
  { id: 'flash', label: '밝은 플래시' },
];
export const TRANSITION_LABEL = Object.fromEntries(TRANSITIONS.map((t) => [t.id, t.label]));

export function isTransition(id) { return TRANSITIONS.some((t) => t.id === id); }
export function transitionDur(p) { return clamp(Number(p && p.transitionDur) || 0.3, 0.2, 0.4); }

// ── 3) 색감 프리셋 ─────────────────────────────────────
// filter 는 Canvas filter 문자열 — 미리보기·MP4 모두 같은 값으로 그립니다.
export const GRADES = [
  { id: 'original', label: '원본', filter: '', vignette: 0, warm: 0 },
  { id: 'vivid', label: '선명하게', filter: 'saturate(1.34) contrast(1.08) brightness(1.03)', vignette: 0.12, warm: 0 },
  { id: 'warm', label: '따뜻한 감성', filter: 'saturate(1.14) sepia(0.16) brightness(1.05) contrast(1.02)', vignette: 0.2, warm: 0.55 },
  { id: 'cinematic', label: '시네마틱', filter: 'contrast(1.16) saturate(0.92) brightness(0.97) hue-rotate(-8deg)', vignette: 0.55, warm: 0.18 },
];
export function gradeOf(p) {
  const id = (p && p.grade) || 'original';
  return GRADES.find((g) => g.id === id) || GRADES[0];
}

// ── 4) 글자 등장 애니메이션 ────────────────────────────
export const TEXT_ANIMS = [
  { id: 'rise', label: '부드럽게 떠오르기' },
  { id: 'pop', label: '톡 팝업' },
  { id: 'fade', label: '페이드 인' },
  { id: 'none', label: '고정' },
];
export const TEXT_ANIM_LABEL = Object.fromEntries(TEXT_ANIMS.map((a) => [a.id, a.label]));
export const TEXT_ANIM_SEC = { rise: 0.3, pop: 0.4, fade: 0.3, none: 0.01 };

export function isTextAnim(id) { return TEXT_ANIMS.some((a) => a.id === id); }

export function textAnimOf(p, key) {
  const a = p && p.texts && p.texts[key] && p.texts[key].anim;
  return isTextAnim(a) ? a : 'rise';
}

/**
 * 구간이 시작된 뒤 dt초가 지났을 때의 글자 상태.
 * alpha 0~1, s 배율, dy 세로 이동(px, +면 아래에서 올라옴).
 */
export function textAnimState(anim, dt) {
  const d = TEXT_ANIM_SEC[anim] || TEXT_ANIM_SEC.rise;
  const k = clamp(dt / d, 0, 1);
  if (anim === 'none') return { alpha: 1, s: 1, dy: 0 };
  if (anim === 'pop') {
    const e = easeOutBack(k);
    return { alpha: clamp(k * 2.4, 0, 1), s: 0.82 + 0.18 * e, dy: 0 };
  }
  if (anim === 'fade') {
    const e = easeOut(k);
    return { alpha: e, s: 1, dy: 0 };
  }
  const e = easeOut(k);
  // 자막은 읽혀야 하므로 처음부터 절반쯤 보이게(45%) 시작해 떠오릅니다.
  return { alpha: 0.45 + 0.55 * e, s: 1, dy: (1 - e) * 22 };
}
