// voicelayout.js — 구간에 1:1로 붙는 나레이션 배치 · 전 구간 '단일 배속' 고정
//
// v14 (2026-11-29) 에서 바꾼 것:
//   · 자막 구간에 묶인 음성은 그 구간의 start·end 에 '정확히' 앉습니다.
//   · 배속은 사용자가 고른 값(baseRate) 하나로 전 구간 100% 동일합니다.
// v15 (2026-11-29) 에서 바꾼 것 — '나레이션 끊김' 해결:
//   · 음성의 진짜 길이는 v.audioDur(원본 오디오 길이)로 따로 기억합니다.
//     (v.duration 은 자막과 같은 값으로 유지 — 화면의 1:1 표시용)
//   · 음성이 구간보다 길면 자르지 않습니다. 그 전에 ripple.fitSegmentsToVoices 가
//     자막(과 1:1 컷)을 음성 끝까지 늘려 두므로 slot 이 wanted 보다 항상 크거나 같습니다.
//     (아주 예외적으로 아직 늘리지 못한 상태면 trimmed=true 로 표시만 하고, 자르는 대신
//      남는 만큼 부드럽게 이어 놓아 '뚝' 끊기는 소리가 나지 않게 합니다)
//   · 구간에 안 묶인 음성은 v.start 자리에 그대로 놓습니다(1:1을 끈 뒤 자유롭게 옮길 수 있게).
//   이 계산은 미리듣기(audio.js buildMix)·타임라인(timeline.js)·MP4 내보내기(export.js)가 함께 씁니다.

export const LAYOUT_GAP = 0.04;       // (호환용)
export const LAYOUT_MAX_RATE = 1;     // (예전 값 · 호환용)
export const LAYOUT_ALLOW = 0;        // (예전 값 · 호환용)
export const LAYOUT_MIN_SLOT = 0.12;

const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

/** 음성의 진짜 오디오 길이 — audioDur(원본) → duration(옛 저장본) 순 */
export function voiceAudioDur(v) {
  const raw = v && v.audioDur != null ? v.audioDur : (v ? v.duration : 0);
  return Math.max(0, Number(raw) || 0);
}

export function voiceContent(v) {
  const dur = voiceAudioDur(v);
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

  const segMap = new Map();
  for (const s of (segments || [])) if (s && s.id) segMap.set(s.id, s);

  const total = Math.max(0, Number(duration) || 0);
  const base = Math.max(0.5, Math.min(2, Number(baseRate) || 1));
  const plan = new Map();

  for (let k = 0; k < list.length; k++) {
    const { v, at } = list[k];
    const { lead, speak } = voiceContent(v);
    const seg = link && v.segId ? segMap.get(v.segId) : null;
    const wanted = speak / base;

    if (seg) {
      // ① 자막 구간에 정확히 앉습니다 — 시작·길이가 자막과 같습니다.
      const start = Math.max(0, Number(seg.start) || 0);
      const slot = Math.max(LAYOUT_MIN_SLOT, (Number(seg.end) || start + LAYOUT_MIN_SLOT) - start);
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
        over: r3(Math.max(0, wanted - slot)),
        slot: r3(slot),
        slotEnd: r3(start + slot),
        linked: true,
        fits: wanted <= slot + 0.02,
      });
      continue;
    }

    // ② 구간에 안 묶인 음성(전체 나레이션 등)은 적어 둔 시작 초 그대로 — 겹쳐도 그대로 둡니다.
    const cap = Number(v.len) > 0 ? Math.min(wanted, Number(v.len)) : wanted;
    plan.set(v.id, {
      id: v.id,
      start: r3(at),
      rate: base,
      end: r3(at + cap),
      played: r3(cap),
      content: r3(speak),
      offset: r3(lead),
      pushed: false,
      spedUp: false,
      trimmed: false,
      over: 0,
      slot: r3(cap),
      slotEnd: r3(at + cap),
      linked: false,
      fits: true,
    });
  }
  void total;
  return plan;
}

export function describePlan(plan) {
  if (!plan) return '';
  const bits = [];
  if (plan.trimmed) bits.push(plan.over > 0 ? `자막 끝보다 ${plan.over.toFixed(2)}초 김` : '자막 끝에서 자름');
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
