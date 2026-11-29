// ripple.js — 클립·자막 구간 시간 조절의 단일 통로 (v15 · 리플/캡컷식)
//
// 왜 바꿨나 (v15 · 2026-11-29):
//   v14는 클립·자막의 오른쪽 끝을 끌면 '뒤 블록'과 '원본 길이'에 막혀 늘어나지 않았습니다.
//   (2초 → 6초처럼 쭉 늘리려 해도 뒤 컷이 자리를 차지하고 있으면 그 앞에서 멈춤)
//   이제 오른쪽 끝을 끌면
//     · 뒤 블록들이 함께 뒤로 밀리고(리플)
//     · 총 영상 길이가 제한 없이 늘어납니다(영상 원본이 모자라면 마지막 화면을 유지).
//   줄일 때는 바로 뒤에 붙어 있던 블록만 함께 당기고, 떨어진 블록은 그대로 둡니다(빈 공간).
//   나레이션 음성이 자막보다 길면 그 자막(과 1:1로 붙은 컷)을 음성 끝까지 늘립니다(fitSegmentsToVoices).
//
// 화면 쪽(linkage.js)이 이 파일을 감싸서 '나레이션 1:1 따라가기'를 붙입니다.
import { state, totalDuration, clipDur, clipStart } from './state.js';
import { voiceContent } from './voicelayout.js';
import { uid } from './util.js';

export const SEG_MIN = 0.2;    // 자막 한 칸의 최소 길이(초)
export const SEG_STEP = 0.1;   // 타임라인·숫자 칸의 기본 단위
export const CLIP_MIN = 0.3;   // 컷 최소 길이(초)
export const CLIP_MAX = 600;   // 컷 하나의 최대 길이(초) — 사실상 제한 없음

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

/** 0.1초 단위로 딱 떨어지게 (드래그·숫자 입력 공통) */
export function snapSec(t, step = SEG_STEP) {
  const s = Number(step) || SEG_STEP;
  return Math.round((Number(t) || 0) / s) * s;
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

/** 구간 목록을 정렬해 프로젝트에 다시 꽂습니다. */
function commitSegments(list) {
  const p = state.project;
  if (!p) return;
  p.segments = list.slice().sort((a, b) => a.start - b.start);
  for (const s of p.segments) {
    s.start = Math.max(0, r2(s.start));
    if (s.end < s.start + SEG_MIN) s.end = r2(s.start + SEG_MIN);
  }
}

/** 뒤쪽 구간(들)을 delta 초만큼 함께 밀거나 당깁니다(리플). */
function shiftSegmentsFrom(list, from, delta) {
  if (!delta) return;
  for (let k = from; k < list.length; k++) {
    const s = list[k];
    s.start = Math.max(0, r2(s.start + delta));
    s.end = Math.max(s.start + SEG_MIN, r2(s.end + delta));
  }
}

/**
 * 컷 하나를 원하는 길이로 만듭니다(원본보다 길어도 됨).
 *  · 사진: 표시 길이를 그대로
 *  · 영상: trimIn 을 고정하고 trimOut 을 늘립니다. 원본이 모자라면 그 너머로 늘어나
 *    마지막 화면이 유지된 채 재생됩니다(자막·음성이 잘리지 않게 하는 마지막 수단).
 */
export function growClipTo(clip, seconds) {
  if (!clip) return false;
  let nd = Math.min(CLIP_MAX, Math.max(CLIP_MIN, Number(seconds) || 0));
  nd = Math.round(nd * 1000) / 1000;
  const cur = clipDur(clip);
  if (Math.abs(nd - cur) < 0.001) return false;
  if (clip.kind === 'image') {
    clip.duration = nd;
    clip.trimIn = 0;
    clip.trimOut = nd;
    return true;
  }
  const speed = Math.max(0.1, Number(clip.speed) || 1);
  const tin = Math.max(0, Number(clip.trimIn) || 0);
  clip.trimOut = r3(tin + nd * speed);
  return true;
}

/**
 * 클립 길이를 바꿉니다 — 사진은 표시 길이, 영상은 trimOut (기본값: 원본보다 길어도 유지).
 * 타임라인 양 끝 드래그와 숫자 칸이 함께 씁니다.
 */
export function setClipDuration(clip, seconds, { side = 'end', hold = true } = {}) {
  if (!clip) return false;
  const cur = clipDur(clip);
  let nd = Math.min(CLIP_MAX, Math.max(CLIP_MIN, Math.round((Number(seconds) || 0) * 10) / 10));
  if (clip.kind === 'image') {
    if (Math.abs(nd - cur) < 0.001) return false;
    clip.duration = nd;
    clip.trimIn = 0;
    clip.trimOut = nd;
    return true;
  }
  const speed = Math.max(0.1, Number(clip.speed) || 1);
  const src = Math.max(CLIP_MIN, Number(clip.srcDuration) || 0) || cur;
  const tin = Math.max(0, Number(clip.trimIn) || 0);
  const tout = clip.trimOut == null ? src : Math.max(0, Number(clip.trimOut));
  if (side === 'start') {
    // 왼쪽을 오른쪽으로 당기면 앞부분을 덜어냅니다(원본 안에서만).
    const want = Math.max(0, Math.min(tout - CLIP_MIN * speed, tout - nd * speed));
    const nv = Math.round(want * 100) / 100;
    if (Math.abs(nv - tin) < 0.005) return false;
    clip.trimIn = nv;
    return true;
  }
  const limit = hold ? CLIP_MAX * speed : src;
  const nout = Math.min(limit, Math.max(tin + CLIP_MIN * speed, tin + nd * speed));
  if (Math.abs(nout - tout) < 0.005) return false;
  clip.trimOut = Math.round(nout * 100) / 100;
  return true;
}

/** 영상이 화면 끝(총 길이)까지 덮이도록 마지막 컷을 늘립니다. */
export function ensureVideoCovers(need) {
  const p = state.project;
  if (!p) return false;
  const clips = p.clips || [];
  if (!clips.length) return false;
  const over = (Number(need) || 0) - totalDuration();
  if (over <= 0.01) return false;
  return growClipTo(clips[clips.length - 1], clipDur(clips[clips.length - 1]) + over);
}

/** 자막 칸을 지금 컷 경계에 정확히 다시 맞춥니다(컷 수 = 구간 수일 때). */
export function realignSegmentsToCuts() {
  const p = state.project;
  if (!p) return false;
  const clips = p.clips || [];
  const segs = sortedSegments();
  if (!clips.length || clips.length !== segs.length) return false;
  clips.forEach((c, i) => {
    const s = segs[i];
    s.start = r2(clipStart(i));
    s.end = Math.max(s.start + SEG_MIN, r2(clipStart(i) + clipDur(c)));
  });
  commitSegments(segs);
  return true;
}

/**
 * 컷 i의 시작(= 컷 i-1과의 경계)을 옮깁니다. 양쪽 길이를 주고받아 총 길이를 유지합니다.
 *  · 오른쪽으로: 앞 컷이 길어지고 이 컷의 앞부분(trimIn)이 덜려 나갑니다.
 *  · 왼쪽으로: 앞 컷이 짧아지고 이 컷이 앞부분을 되찾습니다(원본 여유가 있을 때만).
 */
export function moveClipBoundary(i, wantStart) {
  const p = state.project;
  const clips = p.clips || [];
  const prev = clips[i - 1];
  const cur = clips[i];
  if (!prev || !cur) return false;
  const start = clipStart(i);
  const want = snapSec(wantStart);
  let d = Math.round((want - start) * 100) / 100;
  if (Math.abs(d) < 0.001) return false;
  const maxR = clipDur(cur) - CLIP_MIN;           // 이 컷을 이만큼까지 줄일 수 있음
  const maxL = clipDur(prev) - CLIP_MIN;          // 앞 컷을 이만큼까지 줄일 수 있음
  let roomL = maxL;
  if (cur.kind === 'video') {
    const speed = Math.max(0.1, Number(cur.speed) || 1);
    roomL = Math.min(maxL, Math.max(0, (Number(cur.trimIn) || 0) / speed));
  } else {
    roomL = maxL;
  }
  d = Math.max(-roomL, Math.min(maxR, d));
  if (Math.abs(d) < 0.001) return false;
  growClipTo(prev, clipDur(prev) + d);
  if (cur.kind === 'image') {
    growClipTo(cur, clipDur(cur) - d);
  } else {
    const speed = Math.max(0.1, Number(cur.speed) || 1);
    const tin = Math.max(0, Number(cur.trimIn) || 0);
    const tout = Number(cur.trimOut) == null ? tin + clipDur(cur) * speed : Number(cur.trimOut);
    const ntin = Math.max(0, Math.round((tin + d * speed) * 1000) / 1000);
    if (ntin < tout - CLIP_MIN * speed) cur.trimIn = ntin;
  }
  return true;
}

/**
 * 구간의 시작·끝을 바꿉니다.
 * @param {string} id 구간 id
 * @param {{start?:number, end?:number, move?:number}} want
 *   start = 왼쪽 끝만, end = 오른쪽 끝만(뒤 블록 리플), move = 시작 시간을 옮기되 길이는 유지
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
  const done = () => {
    const s = segById(id);
    return s ? { seg: s, start: s.start, end: s.end } : null;
  };

  // ── 자막 = 컷 1:1인 경우: 자막의 양 끝을 끄는 것은 그 컷의 길이를 바꾸는 것 ──
  if (onePerCut) {
    const clip = clips[i];
    const cStart = clipStart(i);
    const curDur = clipDur(clip);
    if (want.move != null) {
      if (i === 0) {
        // 첫 컷은 0초에서 시작합니다 — 시작을 옮기는 대신 앞부분만 덜어냅니다.
        const target = Math.max(CLIP_MIN, curDur - snapSec(want.move));
        if (Math.abs(target - curDur) > 0.001) {
          setClipDuration(clip, target, { side: 'start' });
          if (target < curDur) shiftAllSegments(-(curDur - target));
          realignSegmentsToCuts();
        }
        return done();
      }
      if (moveClipBoundary(i, want.move)) realignSegmentsToCuts();
      return done();
    }
    if (want.end != null) {
      const target = Math.max(CLIP_MIN, snapSec(want.end) - cStart);
      if (growClipTo(clip, target)) {
        realignSegmentsToCuts();
      }
      return done();
    }
    if (want.start != null) {
      if (i > 0) {
        if (moveClipBoundary(i, want.start)) realignSegmentsToCuts();
      } else {
        const target = Math.max(CLIP_MIN, curDur - snapSec(want.start));
        if (Math.abs(target - curDur) > 0.001) {
          setClipDuration(clip, target, { side: 'start' });
          realignSegmentsToCuts();
        }
      }
      return done();
    }
    return done();
  }

  // ── 자막 트랙 단독 편집(컷과 1:1이 아닐 때): 뒤 블록을 밀며 리플 ──
  const prev = segs[i - 1] || null;
  const next = segs[i + 1] || null;
  const list = segs.slice();

  if (want.move != null) {
    const len = Math.max(SEG_MIN, r2(seg.end - seg.start));
    let start = Math.max(0, snapSec(want.move));
    if (prev) start = Math.max(start, prev.end);
    start = r2(start);
    const end = r2(start + len);
    const delta = end - seg.end;
    seg.start = start;
    seg.end = end;
    if (delta > 0.001) shiftSegmentsFrom(list, i + 1, delta);
    commitSegments(list);
    ensureVideoCovers(Math.max(end, ...list.map((s) => s.end)));
    return done();
  }

  if (want.end != null) {
    const end = Math.max(seg.start + SEG_MIN, snapSec(want.end));
    const delta = r2(end - seg.end);
    seg.end = r2(end);
    if (delta > 0.001) {
      shiftSegmentsFrom(list, i + 1, delta);
      commitSegments(list);
      ensureVideoCovers(Math.max(end, ...list.map((s) => s.end)));
    } else if (delta < -0.001) {
      // 바로 뒤에 붙어 있던 블록만 함께 당깁니다(떨어진 블록은 그대로 → 빈 공간).
      if (next && Math.abs(next.start - (seg.end - delta)) < 0.06) shiftSegmentsFrom(list, i + 1, delta);
      commitSegments(list);
    } else {
      commitSegments(list);
    }
    return done();
  }

  if (want.start != null) {
    let start = Math.min(Math.max(0, snapSec(want.start)), seg.end - SEG_MIN);
    if (prev) start = Math.max(start, prev.end);
    seg.start = r2(start);
    commitSegments(list);
    return done();
  }
  return done();
}

/** 모든 구간을 delta 만큼 통째로 옮깁니다(첫 컷 앞부분을 덜어낼 때). */
function shiftAllSegments(delta) {
  if (!delta) return;
  const p = state.project;
  if (!p) return;
  for (const s of p.segments || []) {
    s.start = Math.max(0, r2(s.start + delta));
    s.end = Math.max(s.start + SEG_MIN, r2(s.end + delta));
  }
  commitSegments(p.segments || []);
}

/**
 * 나레이션 음성이 자막 칸보다 길면 음성을 자르지 않고
 * 그 자막(과 1:1로 붙은 컷)의 끝을 음성 끝까지 늘립니다 — 뒤 블록은 리플로 밀립니다.
 * @param {{pad?:number, maxGrow?:number, only?:Set<string>|null}} opts
 * @returns {{grew:number, added:number}}
 */
export function fitSegmentsToVoices({ pad = 0.06, maxGrow = 180, only = null } = {}) {
  const p = state.project;
  if (!p) return { grew: 0, added: 0 };
  if (p.linkNarr === false) return { grew: 0, added: 0 };   // 1:1을 끄면 나레이션은 따로 놉니다
  const voices = ((p.audio && p.audio.voice) || []).filter((v) => v && v.id && v.segId && v.assetId);
  if (!voices.length) return { grew: 0, added: 0 };
  const base = Math.max(0.5, Math.min(2, Number(p.audio && p.audio.narrRate) || 1));
  let grew = 0;
  let added = 0;
  // 자막 순서대로 — 앞을 늘리면 뒤가 밀리므로 순서가 중요합니다.
  for (const seg of sortedSegments()) {
    if (only && !only.has(seg.id)) continue;
    const v = voices.find((x) => x.segId === seg.id);
    if (!v) continue;
    const cur = Math.max(0, Number(seg.end) - Number(seg.start));
    const { speak } = voiceContent(v);
    const need = Math.max(SEG_MIN, speak / base + pad);
    if (need <= cur + 0.02) continue;
    const before = seg.end;
    const r = setSegmentTimes(seg.id, { end: seg.start + Math.min(need, maxGrow) });
    if (r && r.end > before + 0.005) {
      grew++;
      added += r.end - before;
    }
  }
  return { grew, added: r2(added) };
}

/**
 * 컷 i를 at(초) 위치에서 앞/뒤 두 컷으로 나눕니다(원본 구간 유지).
 * 자막이 컷과 1:1이면 그 자막도 같은 지점에서 둘로 나눕니다.
 * 붙어 있는 나레이션 음성의 분할은 splitter.js 가 이어서 처리합니다.
 * @returns {{index:number,newIndex:number,segA:object|null,segB:object|null,segStartA:number|null,at:number}|null}
 */
export function splitClipAt(index, at) {
  const p = state.project;
  const clips = (p && p.clips) || [];
  const c = clips[index];
  if (!c) return null;
  const start = clipStart(index);
  const local = Number(at) - start;
  const d = clipDur(c);
  if (!(local >= CLIP_MIN) || !(d - local >= CLIP_MIN)) return null;

  const segsBefore = sortedSegments();
  const sameCount = segsBefore.length === clips.length;
  const segA0 = sameCount ? segsBefore[index] : null;

  const b = JSON.parse(JSON.stringify(c));
  b.id = uid('clip');
  if (c.kind === 'image') {
    const a = r3(local);
    c.duration = a;
    c.trimIn = 0;
    c.trimOut = a;
    b.duration = r3(d - local);
    b.trimIn = 0;
    b.trimOut = b.duration;
  } else {
    const speed = Math.max(0.1, Number(c.speed) || 1);
    const tin = Math.max(0, Number(c.trimIn) || 0);
    const cut = r3(tin + local * speed);
    c.trimOut = cut;
    b.trimIn = cut;
  }
  b.transition = 'cut';           // 이어지는 지점은 전환 없이 그대로
  clips.splice(index + 1, 0, b);

  let segA = null;
  let segB = null;
  let segStartA = null;
  if (segA0) {
    segA = segA0;
    segStartA = r2(segA0.start);
    segB = {
      ...JSON.parse(JSON.stringify(segA0)),
      id: uid('seg'),
      start: r2(at),
      end: r2(segA0.end),
      pos: JSON.parse(JSON.stringify(segA0.pos || {})),
    };
    segA.end = r2(at);
    const list = segsBefore.slice();
    list.splice(index + 1, 0, segB);
    commitSegments(list);
  }
  return { index, newIndex: index + 1, segA, segB, segStartA, at: r2(at) };
}

/** 클립 순서를 dir(-1 앞으로, +1 뒤로)만큼 옮깁니다. 시작 초는 순서에서 자동 계산됩니다. */
export function moveClipOrder(index, dir) {
  const i = Number(index);
  return moveClipTo(i, i + (dir < 0 ? -1 : 1));
}

/** 클립을 from 번째에서 to 번째로 옮깁니다(자막이 1:1이면 함께 다시 정렬). */
export function moveClipTo(from, to) {
  const p = state.project;
  const clips = (p && p.clips) || [];
  const i = Number(from);
  const j = Number(to);
  if (!clips[i] || i === j || j < 0 || j >= clips.length) return -1;
  const [c] = clips.splice(i, 1);
  clips.splice(j, 0, c);
  if (p.segments && p.segments.length === clips.length) realignSegmentsToCuts();
  return j;
}
