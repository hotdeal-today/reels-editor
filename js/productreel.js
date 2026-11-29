// productreel.js — 만든 제품 자막을 컷(클립)에 1:1로 앉히고 나레이션 시간까지 맞춥니다.
import { state, clipDur, clipStart, totalDuration } from './state.js';
import { uid } from './util.js';
import { syncNarrationToSegments } from './narration.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * 클립 경계에 정확히 맞는 자막 칸을 만듭니다(이미 컷 수와 같으면 id 를 살려 다시 씁니다).
 *  · 자막이 2.2초면 나레이션도 2.2초가 되도록, 구간 시작·끝을 클립 경계 그대로 잡습니다.
 */
export function alignSegmentsToCuts() {
  const p = state.project;
  if (!p) return [];
  const clips = p.clips || [];
  if (!clips.length) return [];
  const prev = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  const reuse = prev.length === clips.length;
  p.segments = clips.map((c, i) => {
    const start = r2(clipStart(i));
    const end = r2(start + clipDur(c));
    const old = reuse ? prev[i] : null;
    return {
      id: old ? old.id : uid('seg'),
      start,
      end: Math.max(start + 0.2, end),
      title: old ? old.title || '' : '',
      badge: old ? old.badge || '' : '',
      subtitle: old ? old.subtitle || '' : '',
      pos: (old && old.pos) || {},
    };
  });
  return p.segments;
}

/**
 * 자막 문장을 컷 수에 맞춰 넣고, 자막·나레이션의 text·start·duration 을 1:1로 맞춥니다.
 * @returns {number} 실제로 넣은 자막 수
 */
export function applyCaptions(lines = [], { title = '', badge = '' } = {}) {
  const p = state.project;
  if (!p) return 0;
  const segs = alignSegmentsToCuts();
  if (!segs.length) return 0;
  const out = Array.from(lines || []).map((l) => String(l == null ? '' : l).trim());
  while (out.length < segs.length) out.push('');
  segs.forEach((s, i) => {
    s.subtitle = out[i] || '';
    s.title = i === 0 ? (title || '') : '';
    s.badge = i === 0 ? (badge || '') : '';
  });
  // 자막 글자·시작·길이를 그대로 나레이션에 복사(0.00초 오차)
  syncNarrationToSegments({ prune: false });
  return out.filter(Boolean).length;
}

export function timelineOfCuts() {
  const p = state.project;
  return ((p && p.clips) || []).map((c, i) => ({ i, start: r2(clipStart(i)), end: r2(clipStart(i) + clipDur(c)) }));
}

export { totalDuration };
