// voicelayout.js — 자막 구간에 1:1로 붙는 나레이션 배치 · 전 구간 '단일 배속' 고정
//
// 왜 이렇게 바꿨나 (v14 · 2026-11-29):
//   예전에는 앞 음성이 끝난 뒤에 다음 음성을 놓는 방식(겹침 0)이라, 컷보다 긴 음성이 하나라도
//   있으면 뒤 나레이션이 자막보다 점점 늦게 밀렸습니다(사진의 원인). 이제
//     · 자막 구간에 묶인 음성은 그 구간의 start·end 에 '정확히' 앉습니다. (자막이 2초면 나레이션도 2초)
//     · 배속은 사용자가 고른 값(baseRate, 기본 1.0) 하나로 전 구간 100% 동일합니다.
//     · 음성이 구간보다 길면 늘리지 않고 구간 끝에서 부드럽게 자릅니다(trimmed=true 로 표시 → 화면에서 안내).
//       자동 생성(buildNarration)은 컷 길이를 음성에 맞춰 늘리므로 잘리는 일이 없습니다.
//   이 계산은 미리듣기(audio.js buildMix)·타임라인(timeline.js)·MP4 내보내기(export.js)가 함께 씁니다.
//   저장된 프로젝트 값(start·duration)은 '자막과 같은 값'으로 유지됩니다(syncNarrationToSegments).

export const LAYOUT_GAP = 0.04;       // 구간에 안 묶인 음성끼리의 최소 여백(초)
export const LAYOUT_MAX_RATE = 1;     // (예전 값 · 호환용)
export const LAYOUT_ALLOW = 0;        // (예전 값 · 호환용)
export const LAYOUT_MIN_SLOT = 0.12;

const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

export function voiceContent(v) {
  const dur = Math.max(0, Number(v && v.duration) || 0);
  const lead = Math.max(0, Math.min(Number(v && v.lead) || 0, Math.max(0, dur - 0.1)));
  const tail = Math.max(0, Math.min(Number(v && v.tail) || 0, Math.max(0, dur - lead - 0.1)));
  return { lead, tail, speak: Math.max(0.1, dur - lead - tail) };
}

/**
 * 음성 목록 전체의 배치를 계산합니다.
 *  · segments 를 주면(그리고 link=true) 구간에 묶인 음성은 그 구간에 정확히 붙습니다.
 * @param {Array} items p.audio.voice
 * @param {{duration?:number, gap?:number, baseRate?:number, segments?:Array, link?:boolean}} opts
 * @returns {Map<string, {id,start,rate,end,played,content,offset,pushed,spedUp,trimmed,slot,slotEnd,linked,fits}>}
 */
export function planVoiceLayout(items, { duration = 0, gap = LAYOUT_GAP, baseRate = 1, segments = null, link = true } = {}) {
  const list = (Array.isArray(items) ? items : [])
    .filter((v) => v && v.id)
    .map((v, i) => ({ v, i, at: Math.max(0, Number(v.start) || 0) }))
    .sort((a, b) => (a.at - b.at) || (a.i - b.i));

  const segById = new Map();
  for (const s of (segments || [])) if (s && s.id) segById.set(s.id, s);

  const total = Math.max(0, Number(duration) || 0);
  const gapS = Math.max(0, Number(gap) || 0);
  const base = Math.max(0.5, Math.min(2, Number(baseRate) || 1));
  const plan = new Map();
  let prevEnd = -Infinity;

  for (let k = 0; k < list.length; k++) {
    const { v, at } = list[k];
    const { lead, speak } = voiceContent(v);
    const seg = link && v.segId ? segById.get(v.segId) : null;

    if (seg) {
      // ① 자막 구간에 정확히 앉습니다 — 시작·길이가 자막과 같습니다.
      const start = Math.max(0, Number(seg.start) || 0);
      const slot = Math.max(LAYOUT_MIN_SLOT, (Number(seg.end) || start + LAYOUT_MIN_SLOT) - start);
      const wanted = speak / base;
      const played = Math.min(wanted, slot);
      plan.set(v.id, {
        id: v.id,
        start: r3(start),
        rate: base,
        end: r3(start + played),
        played: r3(played),
        content: r3(speak),
        offset: r3(lead),
        pushed: false,
        spedUp: false,
        trimmed: wanted > slot + 0.02,
        slot: r3(slot),
        slotEnd: r3(start + slot),
        linked: true,
        fits: wanted <= slot + 0.02,
      });
      prevEnd = start + played;
      continue;
    }

    // ② 구간에 안 묶인 음성(전체 나레이션 등)은 순서대로, 겹치지 않게
    let start = at;
    if (Number.isFinite(prevEnd) && start < prevEnd + gapS) start = prevEnd + gapS;
    const played = speak / base;
    plan.set(v.id, {
      id: v.id,
      start: r3(start),
      rate: base,
      end: r3(start + played),
      played: r3(played),
      content: r3(speak),
      offset: r3(lead),
      pushed: start > at + 0.001,
      spedUp: false,
      trimmed: false,
      slot: r3(played),
      slotEnd: r3(start + played),
      linked: false,
      fits: true,
    });
    prevEnd = start + played;
    if (total > 0 && start >= total) prevEnd = total;
  }
  return plan;
}

export function describePlan(plan) {
  if (!plan) return '';
  const bits = [];
  if (plan.pushed) bits.push('시작 미룸');
  if (plan.trimmed) bits.push('자막 끝에서 자름');
  return bits.join(' · ');
}

export function findOverlaps(plan) {
  const rows = Array.from(plan.values()).filter((p) => p.played > 0).sort((a, b) => a.start - b.start);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const cur = rows[i];
    if (cur.start < prev.end - 1e-3) out.push({ prev: prev.id, cur: cur.id, overlap: r3(prev.end - cur.start) });
  }
  return out;
}

export function planRateSpread(plan) {
  const rates = Array.from(plan.values()).map((p) => Number(p.rate) || 0);
  if (!rates.length) return 0;
  return r3(Math.max(...rates) - Math.min(...rates));
}

export function planSummary(plan, duration = 0) {
  const rows = Array.from(plan.values());
  const overlaps = findOverlaps(plan);
  const sped = rows.filter((p) => p.spedUp).length;
  const trimmed = rows.filter((p) => p.trimmed).length;
  const lastEnd = rows.reduce((m, p) => Math.max(m, p.end), 0);
  return {
    count: rows.length,
    overlaps: overlaps.length,
    overlapList: overlaps,
    sped,
    trimmed,
    rateSpread: planRateSpread(plan),
    lastEnd: r3(lastEnd),
    overDuration: duration > 0 ? r3(Math.max(0, lastEnd - duration)) : 0,
  };
}
