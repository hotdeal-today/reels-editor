// linkage.js — 자막(구간) 시간의 단일 통로 + 자막 ↔ 나레이션 1:1 연결
//
//  · 자막 구간(segment)의 start·end 를 바꾸는 모든 길(타임라인 드래그·양 끝 핸들·
//    오른쪽 패널 숫자 칸·블록 시간 바)이 이 파일을 지나갑니다. 그래서 어디서 바꿔도
//    결과가 같고, 겹침·범위를 한 곳에서만 막습니다.
//  · 자막이 컷(클립)과 1:1로 맞아 있으면(제품 자동 생성이 만든 상태), 자막의 양 끝을 끄는 것은
//    그 컷의 길이를 바꾸는 것과 같습니다 → 자막·컷·나레이션이 같은 초로 계속 붙어 있습니다.
//  · 나레이션 연동(project.linkNarr, 기본 ON)이 켜져 있으면 구간이 바뀔 때
//    그 구간에 묶인 음성의 text·start·duration 이 곧바로 똑같이 따라갑니다(0.00초 오차 없이).
import { state, totalDuration, clipDur, clipStart, getAsset } from './state.js';
import { syncNarrationToSegments } from './narration.js';

export const SEG_MIN = 0.2;   // 자막 한 칸의 최소 길이(초)
export const SEG_STEP = 0.1;  // 타임라인·숫자 칸의 기본 단위
export const CLIP_MIN = 0.3;  // 컷 최소 길이(초)

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** 0.1초 단위로 딱 떨어지게 (드래그·숫자 입력 공통) */
export function snapSec(t, step = SEG_STEP) {
  const s = Number(step) || SEG_STEP;
  return Math.round((Number(t) || 0) / s) * s;
}

/** 자막·나레이션 1:1 연동이 켜져 있는지 (기본 ON) */
export function narrLinked() {
  return !state.project || state.project.linkNarr !== false;
}

export function setNarrLink(on) {
  if (!state.project) return false;
  state.project.linkNarr = !!on;
  if (state.project.linkNarr) syncNarrationToSegments({ prune: false });
  return state.project.linkNarr;
}

/** 시작 시간 순으로 정렬된 구간 목록(복사본) */
export function sortedSegments() {
  return ((state.project && state.project.segments) || []).slice().sort((a, b) => a.start - b.start);
}

export function segById(id) {
  return ((state.project && state.project.segments) || []).find((s) => s.id === id) || null;
}

export function segIndex(id) {
  return sortedSegments().findIndex((s) => s.id === id);
}

/**
 * 클립 하나의 길이를 바꿉니다 — 사진은 표시 길이, 영상은 trimOut (원본 범위 안에서).
 * 타임라인에서 클립 양 끝을 끌 때와, 자막 끝을 끌어 컷 길이를 바꿀 때 같이 씁니다.
 */
export function setClipDuration(clip, seconds, { side = 'end' } = {}) {
  if (!clip) return false;
  const cur = clipDur(clip);
  let nd = Math.max(CLIP_MIN, Number(seconds) || 0);
  if (clip.kind === 'image') {
    nd = Math.min(15, Math.max(CLIP_MIN, Math.round(nd * 10) / 10));
    if (Math.abs(nd - cur) < 0.001) return false;
    clip.duration = nd;
    clip.trimIn = 0;
    clip.trimOut = nd;
    return true;
  }
  const speed = Math.max(0.1, Number(clip.speed) || 1);
  const src = Math.max(CLIP_MIN, Number(clip.srcDuration) || (getAsset(clip.assetId) || {}).duration || cur);
  const tin = Math.max(0, Number(clip.trimIn) || 0);
  const tout = Math.min(src, clip.trimOut == null ? src : Number(clip.trimOut));
  nd = Math.min(600, Math.max(CLIP_MIN, Math.round(nd * 10) / 10));
  if (side === 'start') {
    // 왼쪽을 당기면 앞부분을 덜어냅니다(원본 안에서만).
    const want = Math.max(0, Math.min(tout - CLIP_MIN * speed, src - nd * speed));
    const nv = Math.round(want * 100) / 100;
    if (Math.abs(nv - tin) < 0.005) return false;
    clip.trimIn = nv;
    return true;
  }
  const nout = Math.min(src, Math.max(tin + CLIP_MIN * speed, tin + nd * speed));
  if (Math.abs(nout - tout) < 0.005) return false;
  clip.trimOut = Math.round(nout * 100) / 100;
  return true;
}

/** 자막 칸을 지금 컷 경계에 정확히 다시 맞춥니다(컷 수 = 구간 수일 때). */
function realignSegmentsToCuts() {
  const p = state.project;
  if (!p) return;
  const clips = p.clips || [];
  const segs = sortedSegments();
  if (!clips.length || clips.length !== segs.length) return;
  clips.forEach((c, i) => {
    const s = segs[i];
    s.start = r2(clipStart(i));
    s.end = Math.max(s.start + SEG_MIN, r2(clipStart(i) + clipDur(c)));
  });
  p.segments = segs;
  if (narrLinked()) syncNarrationToSegments({ prune: false });
}

/**
 * 구간의 시작·끝을 바꿉니다.
 * @param {string} id 구간 id
 * @param {{start?:number, end?:number, move?:number}} want
 *   start = 왼쪽 끝만, end = 오른쪽 끝만, move = 시작 시간을 옮기되 길이는 유지
 * @returns {{seg, start, end}|null}
 */
export function setSegmentTimes(id, want = {}) {
  const p = state.project;
  if (!p) return null;
  const segs = sortedSegments();
  const i = segs.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const seg = segs[i];
  const clips = p.clips || [];
  const onePerCut = clips.length > 0 && clips.length === segs.length;
  const done = () => ({ seg: segById(id), start: segById(id).start, end: segById(id).end });

  // ── 자막 = 컷 1:1 인 경우: 양 끝을 끄는 것이 그 컷의 길이를 바꾸는 것 ──
  if (onePerCut) {
    const clip = clips[i];
    const cStart = clipStart(i);
    const curDur = clipDur(clip);
    if (want.move != null) {
      // 이동 = 앞 컷과의 경계를 옮깁니다(앞 컷 길이 ↔ 이 컷 길이).
      if (i === 0) return done();
      const delta = snapSec(Number(want.move) - seg.start);
      const roomMinus = clipDur(clips[i - 1]) - CLIP_MIN;
      const roomPlus = curDur - CLIP_MIN;
      const d = Math.max(-roomMinus, Math.min(roomPlus, delta));
      if (Math.abs(d) > 0.001) {
        setClipDuration(clips[i - 1], clipDur(clips[i - 1]) + d);
        setClipDuration(clip, curDur - d);
        realignSegmentsToCuts();
      }
      return done();
    }
    let target = null;
    if (want.end != null) target = Number(want.end) - cStart;
    else if (want.start != null) target = (cStart + curDur) - Number(want.start);
    if (target != null) {
      if (setClipDuration(clip, target, { side: want.start != null ? 'start' : 'end' })) realignSegmentsToCuts();
      return done();
    }
  }

  // ── 일반 구간(컷과 1:1이 아닐 때): 이웃과 겹치지 않는 범위 안에서 ──
  const prev = segs[i - 1] || null;
  const next = segs[i + 1] || null;
  const dur = totalDuration();
  const total = Math.max(seg.end, dur || seg.end || 1);
  const lo = prev ? prev.end : 0;
  const hi = next ? next.start : total;

  let start = Number(seg.start) || 0;
  let end = Number(seg.end) || start + SEG_MIN;

  if (want.move != null) {
    const len = Math.max(SEG_MIN, end - start);
    start = Number(want.move) || 0;
    start = Math.min(Math.max(start, lo), Math.max(lo, hi - Math.min(len, hi - lo)));
    end = start + len;
    if (end > hi) { end = hi; start = Math.max(lo, end - len); }
  } else {
    if (want.start != null) start = Math.min(Math.max(Number(want.start) || 0, lo), end - SEG_MIN);
    if (want.end != null) end = Math.max(Math.min(Number(want.end) || 0, hi), start + SEG_MIN);
  }
  start = Math.max(0, Math.min(start, end - SEG_MIN));
  if (end < start + SEG_MIN) end = start + SEG_MIN;
  if (end > hi) { end = hi; start = Math.max(lo, end - SEG_MIN); }

  seg.start = r2(start);
  seg.end = r2(end);
  segs.sort((a, b) => a.start - b.start);
  p.segments = segs;
  if (narrLinked()) syncNarrationToSegments({ prune: false });
  return { seg, start: seg.start, end: seg.end };
}

/** 음성 길이에 맞춰 이 구간을 늘립니다(잘리지 않게) — '음성에 맞추기' */
export function growSegmentToVoice(id) {
  const seg = segById(id);
  if (!seg) return null;
  const p = state.project;
  const v = ((p.audio && p.audio.voice) || []).find((x) => x.segId === id);
  if (!v) return null;
  const base = Math.max(0.5, Math.min(2, Number(p.audio.narrRate) || 1));
  const lead = Math.max(0, Number(v.lead) || 0);
  const tail = Math.max(0, Number(v.tail) || 0);
  const speak = Math.max(0.1, (Number(v.duration) || 0) - lead - tail);
  const need = speak / base + 0.02;
  if (need <= seg.end - seg.start + 0.02) return null;
  return setSegmentTimes(id, { end: seg.start + need });
}
