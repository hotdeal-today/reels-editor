// productreel.js — 만든 제품 자막을 컷(클립)에 1:1로 앉히고 나레이션 시간까지 맞춥니다.
import { state, clipDur, clipStart, totalDuration } from './state.js';
import { uid } from './util.js';
import { syncNarrationToSegments, clearNarrationForNewCaptions } from './narration.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * 클립 경계에 정확히 맞는 자막 칸을 만듭니다(이미 컷 수와 같으면 id 를 살려 다시 씁니다).
 *  · 자막이 2.2초면 나레이션도 2.2초가 되도록, 구간 시작·끝을 클립 경계 그대로 잡습니다.
 *  · 새 자막을 앉히는 자리이므로 옛 '나레이션 대본(narr)'은 지웁니다.
 *    (자막은 새것인데 나레이션은 옛 대본을 읽던 어긋남의 원인)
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

/** 자막·나레이션 대본을 함께 담는 사본 — 시간만 다시 앉힐 때 글자를 잃지 않습니다. */
function captionOf(s) {
  return {
    id: s.id,
    text: String(s.subtitle || s.narr || s.title || s.badge || '').trim(),
    narr: String(s.narr || '').trim(),   // 기획서 TTS 대사(자막과 다를 수 있음) — 시간만 다시 앉힐 때는 살립니다
    title: String(s.title || '').trim(),
    badge: String(s.badge || '').trim(),
    pos: (s && s.pos) || {},
  };
}

function commitSegments(list) {
  const p = state.project;
  const clips = p.clips || [];
  let t = 0;
  p.segments = list.map((it, i) => {
    const start = r2(t);
    const end = r2(t + clipDur(clips[i]));
    t = end;
    return {
      id: it.id || uid('seg'),
      start,
      end: Math.max(start + 0.2, end),
      title: i === 0 ? (it.title || '') : '',
      badge: i === 0 ? (it.badge || '') : '',
      subtitle: it.text || '',
      ...(it.narr ? { narr: it.narr } : {}),
      pos: it.pos || {},
    };
  });
  return p.segments;
}

/**
 * 클립 길이가 바뀌었을 때(자동 컷 맞추기) 자막을 지금 컷에 다시 앉힙니다. (v19)
 *  · 글자를 새로 쪼개거나 지어내지 않습니다 — 쓰던 자막·나레이션 대본 문장을 그대로 살립니다.
 *  · 컷 수 == 자막 수: 순서대로 1:1 (id 도 유지 → 묶인 음성도 그대로 따라옵니다)
 *  · 자막 수 > 컷 수: 이웃한 자막을 순서대로 합칩니다(문장은 잃지 않음)
 *  · 자막 수 < 컷 수: 있던 자막을 클립 비율대로 늘려 배치합니다(빈 칸은 앞 자막이 이어짐)
 */
export function relayoutSegmentsToCuts() {
  const p = state.project;
  if (!p) return { segments: 0, mode: 'none' };
  const clips = p.clips || [];
  if (!clips.length) return { segments: 0, mode: 'none' };
  const prev = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  const items = prev.map(captionOf).filter((it) => it.text || it.title || it.badge);
  if (!items.length) return { segments: 0, mode: 'empty' };

  if (items.length === clips.length) {
    commitSegments(items.map((it) => ({ ...it })));
    return { segments: p.segments.length, mode: 'exact' };
  }

  if (items.length > clips.length) {
    // 앞에서부터 컷 비율대로 묶습니다(긴 문장은 두 컷에 걸쳐도 되지만, 컷당 자막 하나로 합칩니다).
    const total = items.reduce((a, it) => a + it.text.length + 1, 0);
    const grouped = [];
    let taken = 0;
    let acc = 0;
    for (let i = 0; i < clips.length; i++) {
      const quota = total * ((i + 1) / clips.length);
      const last = i === clips.length - 1;
      const group = [];
      while (taken < items.length && (last || acc < quota || group.length === 0)) {
        const it = items[taken++];
        group.push(it);
        acc += it.text.length + 1;
        if (!last && acc >= quota) break;
      }
      const head = group[0];
      grouped.push({
        id: head.id,
        text: group.map((g) => g.text).filter(Boolean).join(' '),
        narr: group.map((g) => g.narr).filter(Boolean).join(' '),
        title: head.title,
        badge: head.badge,
        pos: head.pos,
      });
    }
    commitSegments(grouped);
    return { segments: p.segments.length, mode: 'merged' };
  }

  // 자막이 컷보다 적음 — 쓰던 자막을 지우지 않고, 각 자막이 여러 컷에 걸쳐 이어지게 배치합니다.
  //  (한 글자도 잃지 않고, 클립 경계에는 항상 맞춰 둡니다)
  const weights = prev.map((s) => Math.max(0.2, Number(s.end) - Number(s.start)));
  const wsum = weights.reduce((a, b) => a + b, 0) || 1;
  const counts = items.map((it, i) => Math.max(1, Math.round((weights[i] / wsum) * clips.length)));
  // 합이 컷 수와 같아지게 앞에서부터 보정
  let diff = clips.length - counts.reduce((a, b) => a + b, 0);
  for (let i = 0; diff !== 0 && i < counts.length * 2; i++) {
    const k = i % counts.length;
    if (diff > 0) { counts[k] += 1; diff -= 1; }
    else if (counts[k] > 1) { counts[k] -= 1; diff += 1; }
  }
  const out = [];
  let k = 0;
  items.forEach((it, i) => {
    const take = Math.min(counts[i], clips.length - k);
    const startClip = k;
    k += take;
    out.push({ ...it, id: it.id, text: it.text, startClip, endClip: Math.max(startClip + 1, k) });
  });
  if (k < clips.length) {
    const last = out[out.length - 1];
    last.endClip = clips.length;
  }
  // 구간 생성 — 시작·끝을 클립 경계에 맞춥니다.
  const p2 = state.project;
  let t = 0;
  const starts = clips.map((c) => { const at = t; t += clipDur(c); return r2(at); });
  const ends = clips.map(() => 0);
  let acc = 0;
  clips.forEach((c, i) => { acc = r2(acc + clipDur(c)); ends[i] = acc; });
  p2.segments = out.map((it) => {
    const a = starts[it.startClip] || 0;
    const b = ends[Math.min(clips.length - 1, it.endClip - 1)] || clipDur(clips[clips.length - 1]);
    return {
      id: it.id || uid('seg'),
      start: a,
      end: Math.max(a + 0.2, b),
      title: it.title || '',
      badge: it.badge || '',
      subtitle: it.text || '',
      ...(it.narr ? { narr: it.narr } : {}),
      pos: it.pos || {},
    };
  });
  return { segments: p2.segments.length, mode: 'expanded' };
}

/**
 * 자막 문장을 컷 수에 맞춰 넣고, 자막·나레이션의 text·start·duration 을 1:1로 맞춥니다.
 *  · 새 자막을 넣으면 옛 나레이션(자동 전체 트랙·옛 대본 TTS 음성)은 함께 비웁니다 —
 *    '자막은 옛것, 나레이션만 새것'처럼 두 줄이 어긋나지 않습니다. (v19)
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
    delete s.narr;   // 옛 기획서 TTS 대사가 남아 자막과 다른 말을 읽지 않게
  });
  // 옛 대본으로 만든 음성·전체 나레이션 트랙은 새 자막과 어긋나므로 함께 비웁니다.
  //  (음성의 text 를 새 자막으로 덮어쓰기 전에 비교해야 옛 대본 음성을 알아냅니다)
  clearNarrationForNewCaptions();
  // 자막 글자·시작·길이를 그대로 나레이션에 복사(0.00초 오차)
  syncNarrationToSegments({ prune: true });
  return out.filter(Boolean).length;
}

export function timelineOfCuts() {
  const p = state.project;
  return ((p && p.clips) || []).map((c, i) => ({ i, start: r2(clipStart(i)), end: r2(clipStart(i) + clipDur(c)) }));
}

export { totalDuration };
