// linkage.js — 자막(구간) 시간의 창구 + 자막 ↔ 나레이션 1:1 연결
//
//  · 시간을 실제로 바꾸는 계산은 ripple.js 가 합니다(리플·캡컷식 늘리기).
//    이 파일은 그 위에 '자막을 바꾸면 나레이션도 같은 초로 따라간다'만 얹습니다.
//  · 자막 연동(project.linkNarr, 기본 ON)이 켜져 있으면 구간이 바뀔 때
//    그 구간에 묶인 음성의 text·start·duration 이 곧바로 똑같이 따라갑니다.
//  · 음성이 자막보다 길면 자막(과 1:1 컷)을 음성 끝까지 늘립니다(fitSegmentsToVoices).
import { state, clipDur, clipStart } from './state.js';
import { syncNarrationToSegments } from './narration.js';
import * as R from './ripple.js';

export const SEG_MIN = R.SEG_MIN;
export const SEG_STEP = R.SEG_STEP;
export const CLIP_MIN = R.CLIP_MIN;

export const snapSec = R.snapSec;
export const sortedSegments = R.sortedSegments;
export const segById = R.segById;
export const segIndex = R.segIndex;
export const growClipTo = R.growClipTo;

/**
 * 컷 길이 변경 — 뒤에 오는 컷·자막은 같은 초만큼만 따라 밀립니다(리플).
 * (v15d) 예전에는 모든 자막을 컷 경계로 다시 맞춰서, 컷 하나를 늘리자
 *   제목·배지 블록까지 통째로 다시 배치됐습니다.
 */
export function setClipDuration(clip, seconds, opts = {}) {
  const p = state.project;
  const clips = (p && p.clips) || [];
  const idx = clips.indexOf(clip);
  const before = idx >= 0 ? clipDur(clip) : 0;
  const oldStart = idx >= 0 ? clipStart(idx) : 0;
  const ok = R.setClipDuration(clip, seconds, opts);
  if (!ok) return false;
  const delta = clipDur(clip) - before;
  if (idx < 0 || Math.abs(delta) < 0.0005) return true;
  shiftSegmentsForClip(idx, oldStart + before, delta);
  if (narrLinked()) syncNarrationToSegments({ prune: false });
  return true;
}

const rr = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** 구간(과 제목·배지 키 시간)을 delta 초만큼 통째로 옮깁니다. */
function shiftSegTimes(seg, delta) {
  if (!seg || !delta) return;
  const len = Math.max(0.2, (Number(seg.end) || 0) - (Number(seg.start) || 0));
  seg.start = rr(Math.max(0, (Number(seg.start) || 0) + delta));
  seg.end = rr(Math.max(seg.start + 0.2, seg.start + len));
  if (seg.t) {
    for (const k of Object.keys(seg.t)) {
      const o = seg.t[k];
      if (!o) continue;
      const l = Math.max(0.2, (Number(o.end) || 0) - (Number(o.start) || 0));
      o.start = rr(Math.max(0, (Number(o.start) || 0) + delta));
      o.end = rr(Math.max(o.start + 0.2, o.start + l));
    }
  }
}

/**
 * 컷 하나의 길이가 바뀌었을 때 자막을 맞춥니다.
 *  · 자막 수 = 컷 수(1:1)면 그 컷의 자막만 새 길이로, 뒤 자막은 같은 초만큼 이동.
 *  · 아니면 그 컷 뒤에서 시작하는 자막만 이동.
 */
function shiftSegmentsForClip(idx, oldEnd, delta) {
  const p = state.project;
  if (!p) return;
  const clips = p.clips || [];
  const segs = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  const onePer = segs.length === clips.length;
  segs.forEach((s, i) => {
    if (onePer) {
      if (i === idx && clips[idx]) {
        s.end = rr(Math.max(s.start + 0.2, s.start + clipDur(clips[idx])));
        return;
      }
      if (i > idx) shiftSegTimes(s, delta);
      return;
    }
    if (s.start >= oldEnd - 0.02) shiftSegTimes(s, delta);
  });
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

/** 구간 시간 변경 — 나레이션 1:1도 함께 */
export function setSegmentTimes(id, want = {}) {
  const r = R.setSegmentTimes(id, want);
  if (r && narrLinked()) syncNarrationToSegments({ prune: false });
  return r;
}

/** 자막 칸을 컷 경계에 다시 맞추기 — 나레이션도 함께 */
export function realignSegmentsToCuts() {
  const ok = R.realignSegmentsToCuts();
  if (ok && narrLinked()) syncNarrationToSegments({ prune: false });
  return ok;
}

/**
 * 나레이션 음성이 자막보다 긴 구간을 음성 끝까지 늘립니다(뒤 블록 리플).
 * 자막·나레이션 1:1이 켜져 있을 때만, 늘리기만 합니다.
 */
export function fitSegmentsToVoices(opts = {}) {
  const r = R.fitSegmentsToVoices(opts);
  if (r.grew && narrLinked()) syncNarrationToSegments({ prune: false });
  return r;
}

/** 음성 길이에 맞춰 이 구간 하나를 늘립니다 — '음성에 맞추기' */
export function growSegmentToVoice(id) {
  if (!id) return null;
  const before = segById(id);
  if (!before) return null;
  const r = R.fitSegmentsToVoices({ only: new Set([id]) });
  if (!r.grew) return null;
  const seg = segById(id);
  return seg ? { seg, start: seg.start, end: seg.end } : null;
}

export function splitClipAt(index, at) {
  const r = R.splitClipAt(index, at);
  if (r && narrLinked()) syncNarrationToSegments({ prune: false });
  return r;
}

export function moveClipOrder(index, dir) {
  const j = R.moveClipOrder(index, dir);
  if (j >= 0 && narrLinked()) syncNarrationToSegments({ prune: false });
  return j;
}

export function moveClipBoundary(i, wantStart) {
  const p = state.project;
  const clips = (p && p.clips) || [];
  const ok = R.moveClipBoundary(i, wantStart);
  if (ok) {
    // 경계만 옮겼으니 앞·뒤 두 컷의 자막 끝만 새 길이에 맞춥니다(총 길이 그대로).
    const segs = ((p && p.segments) || []).slice().sort((a, b) => a.start - b.start);
    if (segs.length === clips.length) {
      [i - 1, i].forEach((k) => {
        if (k < 0 || !clips[k] || !segs[k]) return;
        segs[k].end = rr(Math.max(segs[k].start + 0.2, segs[k].start + clipDur(clips[k])));
      });
      if (narrLinked()) syncNarrationToSegments({ prune: false });
    }
  }
  return ok;
}

export function ensureVideoCovers(need) {
  return R.ensureVideoCovers(need);
}
