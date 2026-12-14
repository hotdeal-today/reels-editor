// scenecut.js — 여러 영상 → 장면(컷) 자동 분할 → 제품·고민 스토리보드에 맞춰 중복 없이 선택 → 컷별 대사 (v23)
//
// 왜 필요한가 (2026-12-14 예나님 지시)
//   #78388 "여러 개를 영상 짜집기를 하면 그냥 연달아 옆으로 옆으로 그 정도밖에 안 돼. 그렇게 하지 말고
//           영상을 분할로 선택을 해서 거기서 필요한 내용만 선택을 하는 거야. 그거에 맞춰서 숏폼·릴스용 대사가 들어가고,
//           내가 원하는 초수만큼 나오는 거거든. 중복되지 않게 선택할 수 있도록."
//   #78418 "쪼개서 중복 없이 골라 조합하는 방식을 네가 하는 거야. 네가 영상을 분석해서 이 제품을 가장 잘 소개하는
//           그 부분을 네가 쪼개는 거지. 제품이 어떤 제품인지, 사람들의 고민이 뭔지를 먼저 보고, 그걸 해결하는 내용이잖아."
//
// 흐름
//   ① 제품·고민 분석 — 제품명·메모(·사이트)로 '무엇인지 / 어떤 고민 / 어떻게 해결' + 스토리보드(후킹→문제→해결→사용→결과→CTA)
//   ② 장면 분할 — 영상마다 장면 전환을 찾아 1.5~3.4초 컷으로 쪼개고, 컷마다 썸네일·지문(phash)·선명도·움직임을 잽니다.
//      Gemini 키가 있으면 컷 프레임을 직접 보고 "무엇이 보이는 장면인지 + 태그 + 품질"을 붙입니다.
//   ③ 중복 제거 — 화면 지문(phash)과 장면 설명이 겹치는 컷은 한 번만 씁니다(같은 장면 반복 금지).
//   ④ 베스트 컷 선택 — 스토리보드 단계마다 어울리는 컷을 골라 목표 초수에 맞춰 담습니다(여러 영상 골고루).
//   ⑤ 컷별 대사 — 고른 컷의 실제 장면과 길이에 맞춰 자막·나레이션을 만들고 타임라인에 앉힙니다.
//
// 원칙
//   · 영상은 이 브라우저 밖으로 나가지 않습니다. Gemini에는 컷 대표 프레임(축소 JPEG)만 보냅니다.
//   · 키가 없어도 ②(분할)·③(중복 제거)·④(선택)는 그대로 동작합니다. 장면 이름표만 AI가 붙입니다.
//   · 화면에 보이지 않는 가격·수치·효능은 지어내지 않습니다(제품 메모·프레임에서 확인되는 것만).
import { state, getAsset, clipDur, fitTargetNow, setFitTarget, persist, mixDirty, ensureSegments } from './state.js';
import { seekVideo, waitVideoReady } from './media.js';
import { loadAiSettings, apiMessage, API_BASE } from './gemini.js';
import { uid, clamp, round } from './util.js';
import {
  splitNotes, collectProductFacts, buildHookTitle, tidyTitle,
  parseProductPlan, fetchSiteText, politeLines,
} from './productcopy.js';
import { applyCaptions } from './productreel.js';
import { autoAssignMotions } from './fx.js';
import { buildNarration } from './narration.js';
import { applyDesignSet } from './ai.js';

// ── 기준값 ───────────────────────────────────────────────
export const SCENE = {
  minCut: 1.5,      // 컷 최소 길이(초)
  targetCut: 2.4,   // 컷 목표 길이
  maxCut: 3.4,      // 컷 최대 길이
  minPick: 1.3,     // 선택된 컷이 줄어들 수 있는 최소 길이
  sampleStep: 0.25, // 장면 변화를 재는 간격(초)
  maxSamples: 96,   // 한 영상에서 보는 프레임 수 상한
  maxCutsPerVideo: 40,
  dupHard: 6,       // 화면 지문 거리 ≤ 6 → 같은 장면(중복)
  dupSoft: 11,      // ≤ 11 이면서 장면 설명도 비슷하면 중복
  labelChunk: 8,    // Gemini 한 번에 보내는 컷 프레임 수
  frameW: 320,      // Gemini에 보내는 프레임 가로(px)
  thumbW: 132,      // 화면 카드 썸네일 가로(px)
};

/** 스토리보드 — 고민을 먼저 보여주고 해결·사용 장면으로 풉니다. (weights 합 = 1) */
export const STORY_BEATS = [
  { key: 'hook', label: '고민 후킹', short: '후킹', purpose: '0~3초에 시선을 잡는 문제 제기·질문', weight: 0.14 },
  { key: 'pain', label: '문제 상황', short: '문제', purpose: '사람들이 실제로 겪는 불편을 보여주는 장면', weight: 0.14 },
  { key: 'solve', label: '해결·제품', short: '해결', purpose: '제품이 무엇인지·어떻게 해결하는지 보여주는 장면', weight: 0.20 },
  { key: 'demo', label: '실제 사용', short: '사용', purpose: '손으로 쓰고 돌리는 실제 사용 장면', weight: 0.28 },
  { key: 'proof', label: '결과·완성', short: '결과', purpose: '쓰고 난 결과·완성 모습', weight: 0.14 },
  { key: 'cta', label: '마무리 CTA', short: 'CTA', purpose: '제품 전체가 보이는 마무리 한 컷', weight: 0.10 },
];

const TAG_BEATS = {
  hook: ['문제 상황', '자막·글자', '인물', '전후 비교'],
  pain: ['문제 상황', '전후 비교'],
  solve: ['제품 클로즈업', '개봉·포장', '성분·라벨', '로고·브랜드'],
  demo: ['손 사용', '사용 장면'],
  proof: ['결과·완성', '전후 비교', '공간·배경'],
  cta: ['로고·브랜드', '제품 클로즈업', '결과·완성'],
};
const BEAT_WORDS = {
  hook: ['아직도', '고민', '불편', '왜', '이거', '매일'],
  pain: ['번거', '불편', '힘들', '엉킨', '쏟', '묻', '지저분', '닦'],
  solve: ['제품', '뚜껑', '용기', '통', '라벨', '성분', '개봉', '박스'],
  demo: ['손', '열', '돌', '붓', '뿌', '누르', '젓', '닦', '조리', '사용'],
  proof: ['완성', '결과', '담', '그릇', '요리', '정리', '깔끔'],
  cta: ['전체', '패키지', '브랜드', '마무리'],
};

// 컷 프레임(축소 JPEG)은 저장하지 않고 이 실행 동안만 들고 있습니다.
const frameCache = new Map();
const cx = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

// ── 작은 유틸 ────────────────────────────────────────────
function flattenCuts(sc = state.project && state.project.sceneCut) {
  if (!sc || !Array.isArray(sc.videos)) return [];
  return sc.videos.flatMap((v) => (v.cuts || []).map((c) => ({ ...c, videoId: v.assetId })));
}

function videoAssets() {
  const p = state.project;
  const seen = new Set();
  const out = [];
  for (const c of (p && p.clips) || []) {
    if (!c || c.kind !== 'video' || !c.assetId) continue;
    if (seen.has(c.assetId)) continue;
    const a = getAsset(c.assetId);
    if (!a || !a.url) continue;
    seen.add(c.assetId);
    out.push(a);
  }
  return out;
}

function assetName(assetId) {
  const a = getAsset(assetId);
  return (a && a.name) || '';
}

/** 영상 프레임을 32×18 회색조로 (장면 변화·지문 계산용) */
function grayFrom(ctx, v, w = 32, h = 18) {
  ctx.drawImage(v, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let p = 0, q = 0; p < px.length; p += 4, q++) {
    gray[q] = (px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114) / 255;
  }
  return gray;
}

/** dHash(64비트) — 9×8로 줄여 이웃 밝기 비교. 같은 장면이면 거의 같은 값이 나옵니다. */
function dhash(gray, w = 32, h = 18) {
  const bits = [];
  for (let y = 0; y < 8; y++) {
    const gy = Math.round((y * (h - 1)) / 7);
    for (let x = 0; x < 8; x++) {
      const gx1 = Math.round((x * (w - 1)) / 8);
      const gx2 = Math.round(((x + 1) * (w - 1)) / 8);
      bits.push(gray[gy * w + gx1] > gray[gy * w + gx2] ? 1 : 0);
    }
  }
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < 32; i++) if (bits[i]) lo |= (1 << i);
  for (let i = 32; i < 64; i++) if (bits[i]) hi |= (1 << (i - 32));
  // 8자리씩 0으로 채웁니다 — 길이가 달라지면 비교가 어긋납니다.
  return `${(lo >>> 0).toString(16).padStart(8, '0')}${(hi >>> 0).toString(16).padStart(8, '0')}`;
}

function hamming(a, b) {
  const A = String(a || '').padStart(16, '0');
  const B = String(b || '').padStart(16, '0');
  const pa = parseInt(A.slice(0, 8), 16) || 0;
  const pb = parseInt(B.slice(0, 8), 16) || 0;
  const qa = parseInt(A.slice(8), 16) || 0;
  const qb = parseInt(B.slice(8), 16) || 0;
  let d = 0;
  let x = (pa ^ pb) >>> 0;
  while (x) { d += x & 1; x >>>= 1; }
  x = (qa ^ qb) >>> 0;
  while (x) { d += x & 1; x >>>= 1; }
  return d;
}

/** 선명도(경계 세기) — 흐린 컷을 고르지 않게. */
function sharpness(gray, w = 32, h = 18) {
  let sum = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx = gray[y * w + x + 1] - gray[y * w + x - 1];
      const gy = gray[(y + 1) * w + x] - gray[(y - 1) * w + x];
      sum += Math.sqrt(gx * gx + gy * gy);
      n += 1;
    }
  }
  return n ? sum / n : 0;
}

function meanOf(gray) {
  let s = 0;
  for (const v of gray) s += v;
  return gray.length ? s / gray.length : 0;
}

/** 3×3 색 배치 지문 — 화면 구성(색·밝기 배치)이 같은지 봅니다. 같은 장면이면 거의 0. */
function sigFrom(v) {
  const c = document.createElement('canvas');
  c.width = 9;
  c.height = 8;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, 0, 0, 9, 8);
  const px = g.getImageData(0, 0, 9, 8).data;
  const out = [];
  for (let cy = 0; cy < 3; cy++) {
    for (let cx = 0; cx < 3; cx++) {
      let r = 0;
      let gg = 0;
      let b = 0;
      let n = 0;
      for (let y = cy * 2 + 1; y < cy * 2 + 3; y++) {
        for (let x = cx * 3; x < cx * 3 + 3; x++) {
          const i = (y * 9 + x) * 4;
          r += px[i]; gg += px[i + 1]; b += px[i + 2]; n += 1;
        }
      }
      out.push(Math.round(r / n), Math.round(gg / n), Math.round(b / n));
    }
  }
  return out.map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join('');
}

function sigDist(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 1 < a.length; i += 2) {
    const x = parseInt(a.slice(i, i + 2), 16);
    const y = parseInt(b.slice(i, i + 2), 16);
    sum += Math.abs(x - y);
    n += 1;
  }
  return n ? sum / n / 255 : 1;
}

function jpegFrom(v, w, h, { cover = false } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0a0c10';
  ctx.fillRect(0, 0, w, h);
  const sw = v.videoWidth || v.naturalWidth || 0;
  const sh = v.videoHeight || v.naturalHeight || 0;
  if (!sw || !sh) return '';
  if (cover) {
    const scale = Math.max(w / sw, h / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const scale = Math.min(w / sw, h / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  return c.toDataURL('image/jpeg', 0.68);
}

async function openAssetVideo(assetId) {
  const a = getAsset(assetId);
  if (!a || !a.url) return null;
  const v = document.createElement('video');
  v.preload = 'auto';
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.src = a.url;
  const ok = await waitVideoReady(v, 6000);
  if (ok) return v;
  try { v.removeAttribute('src'); v.load(); } catch (e) { /* 무시 */ }
  return null;
}

// ── ① 제품·고민 분석 ────────────────────────────────────
async function askGeminiJSON({ apiKey, model, parts, maxOutputTokens = 1600, temperature = 0.4 }) {
  if (!apiKey) throw new Error('API 키가 없습니다.');
  if (!model) throw new Error('모델을 먼저 골라 주세요(5번 AI 세팅).');
  const generationConfig = { temperature, maxOutputTokens, responseMimeType: 'application/json' };
  if (/^gemini-2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const res = await fetch(`${API_BASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(apiMessage(res.status, text));
  let json = {};
  try { json = JSON.parse(text); } catch (e) { throw new Error('AI 응답을 해석하지 못했습니다.'); }
  const cand = (json.candidates || [])[0];
  if (!cand) {
    const blocked = json.promptFeedback && json.promptFeedback.blockReason;
    throw new Error(blocked ? `AI가 요청을 거절했습니다 (${blocked}).` : 'AI가 결과를 주지 않았습니다.');
  }
  const out = ((cand.content && cand.content.parts) || []).map((p) => p.text || '').join('\n').trim();
  if (!out) throw new Error(`AI 응답이 비었습니다${cand.finishReason ? ` (${cand.finishReason})` : ''}.`);
  return out;
}

function parseJsonLoose(raw) {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try {
    return JSON.parse(s.replace(/,\s*([}\]])/g, '$1'));
  } catch (e) {
    return null;
  }
}

function uniqLines(list, max = 4) {
  const out = [];
  for (const v of list || []) {
    const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!s) continue;
    if (out.some((x) => x.replace(/\s/g, '').slice(0, 12) === s.replace(/\s/g, '').slice(0, 12))) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function beatsWithSeconds(target) {
  const t = Math.max(6, Number(target) || 20);
  return STORY_BEATS.map((b) => ({ ...b, sec: Math.max(1.6, Math.round(t * b.weight * 10) / 10) }));
}

/**
 * 제품이 무엇인지·사람들의 고민이 무엇인지·어떻게 해결하는지 + 스토리보드.
 * Gemini 키가 있으면 메모·사이트 글을 근거로 정리하고, 없으면 메모에서 뽑아 기본 틀을 씁니다.
 */
export async function analyzeProductBrief({ name = '', notes = [], siteText = '', target = 20, settings = null } = {}) {
  const s = settings || loadAiSettings();
  const noteList = Array.isArray(notes) ? notes : String(notes || '').split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const facts = collectProductFacts({ name, notes: noteList, siteText });
  let brief = {
    kind: '제품',
    name: String(name || '').trim(),
    oneLine: name ? `${name} 하나로 해결하는 숏폼` : '올린 장면으로 만드는 숏폼',
    pains: uniqLines(facts.pains, 3),
    solves: uniqLines(facts.features, 4),
    features: uniqLines([...facts.features, ...facts.numbers], 5),
    hookTitle: '',
    beats: beatsWithSeconds(target),
    via: 'local',
  };
  if (!brief.pains.length) {
    // 고민 문장이 없으면 지어내지 않고, '확인된 불편'만 비워 둡니다(화면·메모에서 확인되는 것만 쓰게).
    brief.pains = [];
  }
  if (!brief.solves.length && name) brief.solves = [`${name}의 핵심 장면`];

  if (s.apiKey && (name || noteList.length || siteText)) {
    try {
      const prompt = [
        '너는 한국 쇼핑·리뷰 숏폼 릴스 기획자다. 아래 제품 재료만 근거로 제품을 먼저 이해하고 스토리보드를 잡는다.',
        `[제품명] ${name || '(없음)'}`,
        '[특장점·고민·장단점 메모 — 사실로 인정]',
        noteList.join('\n') || '(없음)',
        '[사이트 발췌 — 사실로 인정]',
        String(siteText || '').slice(0, 2000) || '(없음)',
        '',
        '규칙',
        '- 한국어. 재료에 없는 가격·수치·성능·순위는 절대 지어내지 않는다. 모르면 빈 문자열/빈 배열.',
        '- pains: 이 제품을 사려는 사람이 실제로 겪는 고민(재료 근거, 최대 3개, 한 줄에 하나).',
        '- solves: 그 고민을 이 제품이 어떻게 푸는지(재료 근거, 최대 4개).',
        '- oneLine: 이 제품이 무엇인지 한 줄(20자 이내).',
        '- hookTitle: 썸네일용 2줄 후킹(각 줄 14자 이내, 줄바꿈 \\n). 제품명 한 줄 그대로 금지.',
        '출력 JSON만: {"kind":"제품 종류","oneLine":"...","pains":["..."],"solves":["..."],"features":["..."],"hookTitle":"...\\n..."}',
      ].join('\n');
      const raw = await askGeminiJSON({
        apiKey: s.apiKey, model: s.model, parts: [{ text: prompt }], maxOutputTokens: 900, temperature: 0.5,
      });
      const j = parseJsonLoose(raw);
      if (j && typeof j === 'object') {
        brief = {
          ...brief,
          kind: String(j.kind || brief.kind).trim() || brief.kind,
          oneLine: String(j.oneLine || brief.oneLine).trim() || brief.oneLine,
          pains: uniqLines(j.pains, 3).length ? uniqLines(j.pains, 3) : brief.pains,
          solves: uniqLines(j.solves, 4).length ? uniqLines(j.solves, 4) : brief.solves,
          features: uniqLines([...(j.features || []), ...brief.features], 6),
          hookTitle: tidyTitle(j.hookTitle || '') || '',
          via: 'gemini',
        };
      }
    } catch (e) {
      brief.note = `AI 제품 분석 실패(${e.message || e}) — 메모로 계속합니다.`;
    }
  }
  return brief;
}

// ── ② 장면 분할 ─────────────────────────────────────────
/** 장면 전환 후보를 찾고(샘플 diff), 1.5~3.4초 컷 경계로 나눕니다. */
export function planBoundaries(dur, peaks = [], opts = {}) {
  const { minCut, targetCut, maxCut } = { ...SCENE, ...opts };
  const d = Number(dur) || 0;
  if (d <= 0.6) return [];
  if (d < minCut + 0.4) return [[0, r3(d)]];
  const out = [];
  let t = 0;
  let guard = 0;
  while (d - t > maxCut + 0.25 && guard++ < 60) {
    const ideal = t + targetCut;
    const lo = t + minCut;
    const hi = Math.min(t + maxCut, d - minCut);
    const cands = (peaks || []).filter((p) => p >= lo && p <= hi);
    let b = ideal;
    if (cands.length) {
      const best = cands.reduce((a, c) => (Math.abs(c - ideal) < Math.abs(a - ideal) ? c : a));
      if (Math.abs(best - ideal) <= 0.85) b = best;
    }
    b = clamp(b, lo, Math.max(lo, hi));
    out.push([r3(t), r3(b)]);
    t = b;
  }
  const rest = d - t;
  if (rest >= minCut) {
    out.push([r3(t), r3(d)]);
  } else if (out.length) {
    out[out.length - 1][1] = r3(d);
  } else {
    out.push([0, r3(d)]);
  }
  // 너무 짧게 남은 마지막 컷은 앞 컷에 붙입니다.
  if (out.length > 1) {
    const last = out[out.length - 1];
    if (last[1] - last[0] < minCut * 0.8) {
      out[out.length - 2][1] = last[1];
      out.pop();
    }
  }
  if (out.length <= SCENE.maxCutsPerVideo) return out;
  // 컷이 너무 많으면 앞에서부터 남기고, 마지막 컷이 영상 끝까지 덮게 합니다(뒷부분을 버리지 않음).
  const kept = out.slice(0, SCENE.maxCutsPerVideo);
  kept[kept.length - 1] = [kept[kept.length - 1][0], r3(d)];
  return kept;
}

/**
 * 영상 하나를 장면 컷으로 쪼갭니다. 컷마다 썸네일·장면 지문·선명도·움직임·AI용 프레임을 만듭니다.
 * @returns {Promise<{assetId,name,dur,cuts:Array}>}
 */
export async function splitAsset(asset, { onProgress = () => {} } = {}) {
  const a = asset && asset.id ? asset : null;
  if (!a) throw new Error('영상을 찾지 못했습니다.');
  const v = await openAssetVideo(a.id);
  if (!v) throw new Error(`${a.name || '영상'}을(를) 열지 못했습니다.`);
  const d = Math.max(0.4, Number(v.duration) || Number(a.duration) || 0);
  const n = clamp(Math.round(d / SCENE.sampleStep), 6, SCENE.maxSamples);
  const W = 32;
  const H = 18;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // 1) 장면 전환 후보 — 이웃 프레임 차이의 봉우리
  const diffs = [];
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const at = (d * i) / n;
    await seekVideo(v, Math.min(at, Math.max(0, d - 0.03)));
    if (!v.videoWidth) break;
    let g = null;
    try { g = grayFrom(ctx, v, W, H); } catch (e) { break; }
    if (prev) {
      let sum = 0;
      for (let q = 0; q < g.length; q++) sum += Math.abs(g[q] - prev[q]);
      diffs.push({ t: r3(at), v: sum / g.length });
    }
    prev = g;
    if (i % 8 === 0) onProgress(`${a.name || '영상'} 장면을 훑는 중… ${Math.round((i / n) * 100)}%`);
  }
  const sorted = diffs.map((x) => x.v).sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  const gate = Math.max(0.05, median * 3.0);
  const peaks = [];
  for (let i = 0; i < diffs.length; i++) {
    const cur = diffs[i];
    if (cur.v < gate) continue;
    const before = diffs[i - 1] ? diffs[i - 1].v : 0;
    const after = diffs[i + 1] ? diffs[i + 1].v : 0;
    if (cur.v >= before && cur.v >= after) peaks.push(cur.t);
  }
  const merged = [];
  for (const t of peaks) {
    const last = merged[merged.length - 1];
    if (last != null && t - last < 0.55) continue;
    merged.push(t);
  }

  const spans = planBoundaries(d, merged);
  const cuts = [];
  for (let i = 0; i < spans.length; i++) {
    const [a0, b0] = spans[i];
    const mid = clamp(a0 + (b0 - a0) * 0.42, a0 + 0.05, Math.max(a0 + 0.05, b0 - 0.08));
    await seekVideo(v, mid);
    let thumb = '';
    let frame = '';
    let phash = '0';
    let phash2 = '0';
    let sig = '';
    let sharp = 0;
    let bright = 0;
    try {
      thumb = jpegFrom(v, SCENE.thumbW, Math.round((SCENE.thumbW * 16) / 9), { cover: true });
      frame = jpegFrom(v, SCENE.frameW, Math.round((SCENE.frameW * v.videoHeight) / Math.max(1, v.videoWidth)), { cover: false });
      const g = grayFrom(ctx, v, W, H);
      phash = dhash(g, W, H);
      sig = sigFrom(v);
      sharp = sharpness(g, W, H);
      bright = meanOf(g);
    } catch (e) { /* 프레임을 못 뽑아도 컷은 남깁니다 */ }
    // 컷 뒤쪽 프레임 지문도 하나 더 — 같은 장면을 다르게 자른 컷을 잡아냅니다.
    if (b0 - a0 >= 1.5) {
      try {
        await seekVideo(v, clamp(a0 + (b0 - a0) * 0.82, a0 + 0.05, Math.max(a0 + 0.05, b0 - 0.06)));
        phash2 = dhash(grayFrom(ctx, v, W, H), W, H);
      } catch (e) { phash2 = phash; }
    }
    const inside = diffs.filter((x) => x.t >= a0 && x.t <= b0);
    const motion = inside.length ? inside.reduce((s, x) => s + x.v, 0) / inside.length : 0;
    const cut = {
      id: uid('sc'),
      a: r3(a0),
      b: r3(b0),
      dur: r3(b0 - a0),
      thumb,
      phash,
      phash2,
      sig,
      sharp: r3(sharp),
      bright: r3(bright),
      motion: r3(motion),
      label: '',
      tags: [],
      quality: 0,
      ai: false,
      dupGroup: '',
      dupOf: '',
      manual: '',
    };
    cuts.push(cut);
    if (frame) frameCache.set(cut.id, { mimeType: 'image/jpeg', data: frame.split(',')[1] || '' });
    if (i % 4 === 0) onProgress(`${a.name || '영상'} 장면 ${i + 1}/${spans.length} 컷을 자르는 중…`);
  }
  try { v.removeAttribute('src'); v.load(); } catch (e) { /* 무시 */ }
  return { assetId: a.id, name: a.name || '영상', dur: r3(d), cuts, peakCount: merged.length };
}

// ── ③ AI 장면 이름표 ────────────────────────────────────
function labelPrompt(brief, videoName, chunk, offset) {
  const lines = chunk.map((c, i) => `컷 ${offset + i + 1}: 길이 ${c.dur}초`);
  return [
    '너는 숏폼 제품 영상의 장면을 읽고 이름 붙이는 편집 보조다. 아래 프레임은 한 영상에서 2~3초로 자른 장면들이다.',
    `[영상] ${videoName}`,
    `[제품] ${brief.name || '(모름)'} — ${brief.oneLine || ''}`,
    brief.pains && brief.pains.length ? `[사람들의 고민] ${brief.pains.join(' / ')}` : '',
    brief.solves && brief.solves.length ? `[해결 포인트] ${brief.solves.join(' / ')}` : '',
    '',
    ...lines,
    '',
    '각 컷마다',
    '1) desc: 화면에 실제로 보이는 것 8~16자(예: "뚜껑 열어 소금 붓기", "노란 통 클로즈업"). 추측 금지.',
    '2) tags: 아래 목록에서 1~3개.',
    '   제품 클로즈업 / 손 사용 / 사용 장면 / 개봉·포장 / 전후 비교 / 결과·완성 / 문제 상황 / 성분·라벨 / 인물 / 공간·배경 / 자막·글자 / 로고·브랜드',
    '3) quality: 제품 소개에 쓸 만한 정도 1~5 (흐림·가림·의미 없는 컷은 1~2).',
    '4) dup: 같은 장면이 여러 컷에 반복되면 같은 그룹 문자(A,B,C…), 아니면 "".',
    '출력 JSON만: {"cuts":[{"i":1,"desc":"...","tags":["..."],"quality":4,"dup":""}]}',
  ].filter(Boolean).join('\n');
}

async function labelVideoCuts(video, brief, { settings, onProgress = () => {} } = {}) {
  const s = settings || loadAiSettings();
  if (!s.apiKey) return 0;
  const cuts = video.cuts || [];
  const labelLimit = 60;   // 한 영상에서 AI가 볼 컷 수 상한(토큰·시간 보호)
  let labeled = 0;
  for (let i = 0; i < Math.min(cuts.length, labelLimit); i += SCENE.labelChunk) {
    const chunk = cuts.slice(i, i + SCENE.labelChunk);
    const frames = chunk.map((c) => frameCache.get(c.id)).filter(Boolean);
    if (!frames.length) continue;
    onProgress(`${video.name} 장면 ${i + 1}~${i + chunk.length}을 AI가 보는 중…`);
    const parts = [{ text: labelPrompt(brief, video.name, chunk, i) }];
    chunk.forEach((c, k) => {
      const f = frameCache.get(c.id);
      if (!f) return;
      parts.push({ text: `[컷 ${i + k + 1}] ${c.a}~${c.b}초` });
      parts.push({ inline_data: { mime_type: f.mimeType, data: f.data } });
    });
    try {
      const raw = await askGeminiJSON({
        apiKey: s.apiKey, model: s.model, parts, maxOutputTokens: 2400, temperature: 0.25,
      });
      const j = parseJsonLoose(raw);
      const list = (j && (j.cuts || j.scenes || j.items)) || [];
      for (const it of list) {
        // 프롬프트의 컷 번호는 영상 안에서 1부터 이어지는 번호입니다(청크 오프셋을 다시 빼지 않습니다).
        const idx = Number(it.i || it.index || it.n) - 1;
        const c = cuts[idx];
        if (!c) continue;
        c.label = String(it.desc || it.description || it.label || '').trim().slice(0, 40);
        c.tags = Array.isArray(it.tags) ? it.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 3) : [];
        c.quality = clamp(Number(it.quality) || 0, 0, 5);
        c.dupGroup = String(it.dup || it.group || '').trim().slice(0, 3);
        c.ai = true;
        labeled += 1;
      }
    } catch (e) {
      onProgress(`AI 장면 보기 실패(${e.message || e}) — 나머지는 화면 지문으로만 고릅니다.`);
      break;
    }
  }
  return labeled;
}

// ── ④ 중복 제거 ─────────────────────────────────────────
/** 두 컷의 화면 지문 거리 — 앞·뒤 두 프레임 중 가장 비슷한 쪽으로 봅니다. */
function cutDist(a, b) {
  const pa = [a.phash, a.phash2].filter(Boolean);
  const pb = [b.phash, b.phash2].filter(Boolean);
  let best = 64;
  for (const x of pa) for (const y of pb) best = Math.min(best, hamming(x, y));
  return best;
}

function textSim(a, b) {
  const norm = (s) => String(s || '').replace(/[^\w가-힣]/g, '');
  const A = norm(a);
  const B = norm(b);
  if (!A || !B) return 0;
  const grams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const ga = grams(A);
  const gb = grams(B);
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter += 1;
  return inter / Math.min(ga.size, gb.size);
}

/**
 * 같은 장면(화면 지문이 거의 같거나, AI가 같은 장면이라고 한 컷)은 품질이 가장 좋은 한 컷만 남깁니다.
 * @returns {number} 중복으로 뺀 컷 수
 */
export function dedupeCuts(cuts) {
  const list = (cuts || []).filter(Boolean);
  const keepers = [];
  const qualityOf = (c) => (Number(c.quality) || 3) * 10 + Math.min(6, (Number(c.sharp) || 0) * 40);
  for (const c of list) {
    c.dupOf = '';
    c.dupGroupKey = c.dupGroup ? `${c.videoId || ''}:${c.dupGroup}` : '';
    let hit = null;
    let hitIdx = -1;
    const hasHash = (x) => x && x !== '0' && /[1-9a-f]/.test(String(x));
    for (let i = 0; hasHash(c.phash) && i < keepers.length; i++) {
      const k = keepers[i];
      if (!hasHash(k.phash)) continue;
      const dist = cutDist(k, c);
      const sd = sigDist(k.sig, c.sig);
      const sameGroup = c.dupGroupKey && c.dupGroupKey === (k.dupGroupKey || '');
      const sim = (c.label && k.label) ? textSim(c.label, k.label) : 0;
      const strong = dist <= SCENE.dupHard && sd <= 0.06;
      const soft = dist <= SCENE.dupSoft && sd <= 0.03 && sim >= 0.5;
      if (sameGroup || strong || soft) {
        hit = k;
        hitIdx = i;
        break;
      }
    }
    if (!hit) { keepers.push(c); continue; }
    // 더 좋은 컷이면 이 컷을 남기고 앞 컷을 중복으로
    if (qualityOf(c) > qualityOf(hit) + 6) {
      hit.dupOf = c.id;
      keepers[hitIdx] = c;
    } else {
      c.dupOf = hit.id;
    }
  }
  // 중복의 중복이 생기지 않게, dupOf 는 살아남은 컷 하나를 가리키게 정리합니다.
  const byId = new Map(list.map((c) => [c.id, c]));
  for (const c of list) {
    let guard = 0;
    while (c.dupOf && byId.get(c.dupOf) && byId.get(c.dupOf).dupOf && guard++ < 8) {
      c.dupOf = byId.get(c.dupOf).dupOf;
    }
    if (c.dupOf && !byId.has(c.dupOf)) c.dupOf = '';
  }
  return list.filter((c) => c.dupOf).length;
}

// ── ⑤ 스토리보드에 맞춰 고르기 ──────────────────────────
function beatAffinity(cut, beatKey, pos) {
  const tags = cut.tags || [];
  const want = TAG_BEATS[beatKey] || [];
  let score = 0;
  if (tags.some((t) => want.includes(t))) score += 0.55;
  const words = BEAT_WORDS[beatKey] || [];
  const text = `${cut.label || ''} ${tags.join(' ')}`;
  if (words.some((w) => text.includes(w))) score += 0.22;
  if (!cut.ai) score += 0.1;   // 이름표가 없으면 위치로만 고르므로 기본값
  const prefTab = { hook: 0.08, pain: 0.3, solve: 0.45, demo: 0.6, proof: 0.8, cta: 0.94 };
  const pref = prefTab[beatKey] != null ? prefTab[beatKey] : 0.5;
  score += 0.28 * (1 - Math.abs(pos - pref));
  return score;
}

function cutScore(cut, beatKey, { pos, lastAssetId, usedAssets }) {
  const q = (Number(cut.quality) || 3) / 5;
  const sharpN = Math.min(1, (Number(cut.sharp) || 0) / 0.055);
  const motion = Number(cut.motion) || 0;
  const motionPref = beatKey === 'demo' ? Math.min(1, motion / 0.045) : 1 - Math.min(0.6, motion / 0.12);
  let score = 1.5 * beatAffinity(cut, beatKey, pos) + 0.9 * q + 0.5 * sharpN + 0.25 * motionPref;
  if (cut.manual === 'in') score += 1.6;
  if (lastAssetId && cut.videoId === lastAssetId) score *= 0.62;      // 같은 영상 연속 방지
  if (usedAssets && !usedAssets.has(cut.videoId)) score *= 1.18;      // 아직 안 쓴 영상 우선
  if ((cut.dur || 0) < 1.4) score *= 0.8;
  return score;
}

/**
 * 스토리보드 순서대로, 중복 없이, 목표 초수에 맞춰 컷을 고릅니다.
 * @returns {Array<{cutId,assetId,beat,from,to,dur,label,full}>}
 */
export function pickCuts({ cuts, brief, target, keepManual = true } = {}) {
  const t = clamp(Number(target) || 20, 5, 90);
  const pool = (cuts || []).filter((c) => !c.dupOf && c.dur >= Math.min(1.4, SCENE.minPick));
  if (!pool.length) return [];
  const beats = (brief && brief.beats && brief.beats.length ? brief.beats : beatsWithSeconds(t))
    .map((b) => ({ ...b, sec: Math.max(1.6, Math.round(t * (b.weight || 0.16) * 10) / 10) }));
  const byVideo = new Map();
  for (const c of pool) {
    if (!byVideo.has(c.videoId)) byVideo.set(c.videoId, []);
    byVideo.get(c.videoId).push(c);
  }
  const posOf = (c) => {
    const arr = byVideo.get(c.videoId) || [];
    const i = arr.findIndex((x) => x.id === c.id);
    return arr.length > 1 ? i / (arr.length - 1) : 0.5;
  };
  // 수동 제외
  if (keepManual) cuts.forEach((c) => { if (c.manual === 'out') c.manual = 'out'; });

  const used = new Set();
  const usedAssets = new Set();
  let lastAssetId = '';
  const picks = [];
  for (const beat of beats) {
    let left = beat.sec;
    let guard = 0;
    while (left >= 1.15 && guard++ < 6) {
      let best = null;
      let bestScore = -1;
      for (const c of pool) {
        if (used.has(c.id)) continue;
        if (c.manual === 'out') continue;
        const sc = cutScore(c, beat.key, { pos: posOf(c), lastAssetId, usedAssets });
        if (sc > bestScore) { bestScore = sc; best = c; }
      }
      if (!best) break;
      let dur = Math.min(best.dur, left);
      if (left - dur < 0.9 && picks.some((p) => p.beat === beat.key)) dur = Math.min(best.dur, left);
      if (dur < 0.9) break;
      used.add(best.id);
      usedAssets.add(best.videoId);
      lastAssetId = best.videoId;
      picks.push({
        cutId: best.id,
        assetId: best.videoId,
        beat: beat.key,
        beatLabel: beat.label,
        label: best.label || '',
        from: r3(best.a + 0.04),
        to: r3(best.a + 0.04 + dur),
        dur: r3(dur),
        full: best.dur,
      });
      left -= dur;
      // 같은 단계에서 컷 하나로 충분히 덮였으면 다음 단계로
      if (best.dur >= left + 0.7) break;
    }
  }
  return fitPicksToTarget(picks, pool, t);
}

/** 고른 컷 합계를 목표 초수에 맞춥니다 — 모자라면 늘리고, 넘치면 줄입니다(지어내지 않음). */
function fitPicksToTarget(picks, pool, target) {
  const list = picks.slice();
  const total = () => r3(list.reduce((a, p) => a + (p.to - p.from), 0));
  const used = new Set(list.map((p) => p.cutId));

  // 1) 넘치면: 가장 긴 컷부터 줄임(최소 1.3초), 그래도 넘치면 뒤쪽 단계 컷을 뺌
  let guard = 0;
  while (total() > target + 0.15 && guard++ < 40) {
    const over = total() - target;
    const shrinkables = list
      .map((p, i) => ({ i, room: (p.to - p.from) - Math.min(SCENE.minPick, p.full) }))
      .filter((x) => x.room > 0.06)
      .sort((a, b) => b.room - a.room);
    if (shrinkables.length) {
      const x = shrinkables[0];
      const cut = Math.min(x.room, over);
      list[x.i].to = r3(list[x.i].to - cut);
      list[x.i].dur = r3(list[x.i].to - list[x.i].from);
      continue;
    }
    // 줄일 수 없으면 뒤쪽(cta → proof → pain)에서 한 컷 제거
    const order = ['cta', 'proof', 'pain', 'demo', 'solve', 'hook'];
    let removed = false;
    for (const key of order) {
      if (list.filter((p) => p.beat === key).length > 1) {
        const idx = [...list].map((p, i) => ({ p, i })).filter((x) => x.p.beat === key).pop().i;
        used.delete(list[idx].cutId);
        list.splice(idx, 1);
        removed = true;
        break;
      }
    }
    if (!removed) break;
  }

  // 2) 모자라면: 줄여 뒀던 컷을 원래 길이로 되살리고, 그래도 모자라면 새 컷을 더함
  guard = 0;
  while (total() < target - 0.2 && guard++ < 30) {
    const short = target - total();
    const restore = list
      .map((p, i) => ({ i, room: p.full - (p.to - p.from) }))
      .filter((x) => x.room > 0.1)
      .sort((a, b) => b.room - a.room)[0];
    if (restore) {
      const add = Math.min(restore.room, short);
      list[restore.i].to = r3(list[restore.i].to + add);
      list[restore.i].dur = r3(list[restore.i].to - list[restore.i].from);
      continue;
    }
    const extra = [...pool]
      .filter((c) => !used.has(c.id) && c.manual !== 'out')
      .sort((a, b) => cutScore(b, 'demo', { pos: 0.6, lastAssetId: '', usedAssets: null })
        - cutScore(a, 'demo', { pos: 0.6, lastAssetId: '', usedAssets: null }))[0];
    if (!extra) break;
    const dur = Math.min(extra.dur, Math.max(1.3, short));
    used.add(extra.id);
    // CTA 바로 앞에 끼워 넣습니다(마무리 컷은 끝에 남김).
    const ctaIdx = list.findIndex((p) => p.beat === 'cta');
    const item = {
      cutId: extra.id, assetId: extra.videoId, beat: 'demo', beatLabel: '실제 사용',
      label: extra.label || '', from: r3(extra.a + 0.04), to: r3(extra.a + 0.04 + dur), dur: r3(dur), full: extra.dur,
    };
    if (ctaIdx >= 0) list.splice(ctaIdx, 0, item);
    else list.push(item);
  }
  return list;
}

// ── ⑥ 컷에 맞춘 대사·자막 ───────────────────────────────
function sceneScriptPrompt({ brief, picks, name, notes }) {
  const n = picks.length;
  const cutLines = picks.map((p, i) => `컷 ${i + 1} (${p.dur.toFixed(1)}초, ${p.beatLabel || ''}): ${p.label || '(장면 설명 없음)'}`);
  return [
    '너는 한국 쇼핑·리뷰 숏폼 릴스 작가다. 아래는 내가 고른 장면들의 순서다. 장면에 맞는 자막을 컷마다 하나씩 쓴다.',
    `[제품명] ${name || '(없음)'}`,
    brief && brief.pains && brief.pains.length ? `[사람들의 고민] ${brief.pains.join(' / ')}` : '',
    brief && brief.solves && brief.solves.length ? `[해결 포인트] ${brief.solves.join(' / ')}` : '',
    Array.isArray(notes) && notes.length ? `[메모 — 사실로 인정]\n${notes.join('\n')}` : '',
    '',
    ...cutLines,
    '',
    '규칙',
    `- lines는 정확히 ${n}개. 순서는 장면 순서와 1:1.`,
    '- 한 줄 4~14자(공백 제외), 한 줄에 한 가지만. 그 컷 화면에서 보이는 것과 어긋나면 안 된다.',
    '- 말투: 친한 사람이 옆에서 알려주듯 짧게. 모두 해요체 존댓말(~해요/~예요/~거든요). 반말·설명체 금지.',
    '- 첫 컷은 0~3초 후킹(고민·질문·반전). 마지막 컷은 저장·댓글 같은 CTA 하나.',
    '- 재료에 없는 가격·수치·성능은 쓰지 않는다. 고민 → 해결 → 사용 → 결과 순서로 자연스럽게.',
    '- title: 썸네일용 2줄 후킹(각 줄 14자 이내, 줄바꿈 \\n). 제품명 한 줄 그대로 금지. badge: 12자 이내 또는 "".',
    '출력 JSON만: {"title":"...","badge":"...","lines":["...", ...]}',
  ].filter(Boolean).join('\n');
}

async function writeScript({ brief, picks, name, notes, settings, onStatus }) {
  const n = picks.length;
  const s = settings || loadAiSettings();
  if (s.apiKey) {
    try {
      onStatus('고른 장면에 맞춰 대사를 쓰는 중…');
      const raw = await askGeminiJSON({
        apiKey: s.apiKey, model: s.model,
        parts: [{ text: sceneScriptPrompt({ brief, picks, name, notes }) }],
        maxOutputTokens: 1600, temperature: 0.75,
      });
      const plan = parseProductPlan(raw, n);
      const filled = plan.lines.filter(Boolean);
      if (filled.length >= Math.min(n, 3)) {
        if (filled.length < n) {
          const local = localSceneLines({ picks, name, notes });
          for (let i = 0; i < n; i++) if (!plan.lines[i]) plan.lines[i] = local[i] || local[local.length - 1] || '';
        }
        return {
          lines: plan.lines,
          title: plan.title || buildHookTitle({ name, notes, cuts: n }),
          badge: plan.badge || '',
          via: 'gemini',
        };
      }
    } catch (e) {
      onStatus(`AI 대사 실패(${e.message || e}) — 메모로 자막을 만듭니다.`);
    }
  }
  return {
    lines: localSceneLines({ picks, name, notes }),
    title: buildHookTitle({ name, notes, cuts: n }),
    badge: '',
    via: 'local',
  };
}

// 단계별 기본 대사 — 키가 없을 때 '사진·하나씩 보여드릴게요' 같은 어색한 말 대신 쓸 문장.
const STAGE_LINES = {
  hook: ['이거 하나면 끝나요', '아직도 이렇게 하세요?', '이건 미리 보세요'],
  pain: ['매일 겪는 불편이에요', '이거 은근 번거롭죠', '한 번은 겪어보셨죠'],
  solve: ['방법은 생각보다 간단해요', '한 번만 써 보세요', '쓰는 법도 어렵지 않아요'],
  demo: ['직접 써 보면 알아요', '손으로 해 보니 쉬워요', '영상으로 보면 더 쉬워요'],
  proof: ['결과가 바로 보여요', '쓸수록 편해져요', '마무리도 깔끔해요'],
  cta: ['자세한 내용은 본문에 있어요', '필요할 때 저장해두세요', '궁금하면 댓글로 물어보세요'],
};
const SCENE_FILLERS = ['이어서 보여드릴게요', '다음 장면도 좋아요', '한 번 더 볼게요', '이 부분도 봐 주세요'];

/** 키가 없을 때: 메모의 사실 문장을 먼저 쓰고, 모자란 칸은 단계별 문장으로 채웁니다(중복 없이). */
function localSceneLines({ picks, name, notes }) {
  const facts = collectProductFacts({ name, notes: Array.isArray(notes) ? notes : [], siteText: '' });
  const pool = [];
  const pushUnique = (v) => {
    const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!s) return;
    if (pool.some((x) => x.replace(/\s/g, '').slice(0, 10) === s.replace(/\s/g, '').slice(0, 10))) return;
    pool.push(s);
  };
  (facts.pains || []).forEach(pushUnique);
  (facts.features || []).forEach(pushUnique);
  (facts.numbers || []).forEach(pushUnique);
  (facts.cons || []).forEach(pushUnique);

  const used = new Set();
  const out = [];
  const takeStage = (key, skipFirst) => {
    const list = STAGE_LINES[key] || STAGE_LINES.solve;
    const cands = skipFirst ? list.slice(1) : list;
    const hit = cands.find((x) => !used.has(x)) || list.find((x) => !used.has(x));
    if (hit) used.add(hit);
    return hit || '';
  };
  picks.forEach((p, i) => {
    if (i === picks.length - 1) { out.push(takeStage('cta') || '필요할 때 저장해두세요'); return; }
    if (i === 0) {
      const fact = pool.shift();
      const line = fact || takeStage('hook');
      if (line) used.add(line);
      out.push(line || '');
      return;
    }
    const fact = pool.shift();
    const line = fact || takeStage(p.beat || 'demo');
    if (line) used.add(line);
    out.push(line || '');
  });
  // 빈 칸은 영상용 연결 문장으로 채웁니다(빈 자막이 남지 않게).
  for (let i = 0; i < out.length; i++) {
    if (!out[i]) out[i] = SCENE_FILLERS.find((x) => !used.has(x)) || '이어서 보여드릴게요';
    used.add(out[i]);
  }
  return politeLines(out).slice(0, picks.length);
}

// ── 공개: 분석 한 번에 ──────────────────────────────────
/**
 * 지금 올린 영상들로 ① 제품·고민 → ② 장면 분할 → ③ AI 이름표 → ④ 중복 제거 → ⑤ 자동 선택.
 * 타임라인은 건드리지 않습니다(⑥ 담기는 applySceneCut).
 */
export async function analyzeProjectScenes({ onProgress = () => {}, target = null } = {}) {
  const p = state.project;
  if (!p) throw new Error('프로젝트를 먼저 열어 주세요.');
  const assets = videoAssets();
  if (!assets.length) throw new Error('영상을 먼저 올려 주세요. 여러 개를 올리면 장면을 골라 짜집기합니다.');
  const s = loadAiSettings();
  const t = clamp(Number(target) || fitTargetNow(), 5, 90);
  setFitTarget(t);

  frameCache.clear();
  const notes = splitNotes((p.product && p.product.notes) || '');
  let siteText = '';
  if (p.product && p.product.url) {
    try {
      const r = await fetchSiteText(p.product.url, { timeout: 7000 });
      if (r && r.ok) siteText = r.text;
    } catch (e) { /* 사이트를 못 읽어도 메모로 계속 */ }
  }

  onProgress('제품이 무엇이고, 사람들의 고민이 뭔지 먼저 보는 중…');
  const brief = await analyzeProductBrief({ name: (p.product && p.product.name) || '', notes, siteText, target: t, settings: s });

  const videos = [];
  for (let i = 0; i < assets.length; i++) {
    onProgress(`영상 ${i + 1}/${assets.length} — 장면을 쪼개는 중…`);
    const v = await splitAsset(assets[i], { onProgress });
    videos.push(v);
  }

  let labeled = 0;
  if (s.apiKey) {
    for (let i = 0; i < videos.length; i++) {
      labeled += await labelVideoCuts(videos[i], brief, { settings: s, onProgress });
    }
  }

  const all = videos.flatMap((v) => (v.cuts || []).map((c) => { c.videoId = v.assetId; return c; }));
  const dup = dedupeCuts(all);

  const picks = pickCuts({ cuts: all, brief, target: t });
  p.sceneCut = {
    v: 1,
    target: t,
    brief,
    videos,
    picks,
    createdAt: Date.now(),
    labeled,
    dup,
    applied: false,
    via: brief.via,
  };
  mixDirty();
  persist();
  return {
    videos: videos.length,
    cuts: all.length,
    dup,
    picks: picks.length,
    seconds: r3(picks.reduce((a, x) => a + x.dur, 0)),
    labeled,
    target: t,
    brief,
  };
}

/** 카드를 눌러 컷을 넣고/빼면 다시 고릅니다. 지금 고른 컷은 유지합니다. */
export function repick({ target = null } = {}) {
  const p = state.project;
  const sc = p && p.sceneCut;
  if (!sc) return null;
  const t = clamp(Number(target) || sc.target || fitTargetNow(), 5, 90);
  const all = flattenCuts(sc);
  const picks = pickCuts({ cuts: all, brief: sc.brief, target: t });
  sc.picks = picks;
  sc.target = t;
  setFitTarget(t);
  persist();
  return sceneSummary();
}

/** 컷 하나를 넣기/빼기 — manual 로 기억해 다시 고를 때도 반영합니다. */
export function toggleCut(cutId) {
  const sc = state.project && state.project.sceneCut;
  if (!sc) return null;
  const all = flattenCuts(sc);
  const cut = all.find((c) => c.id === cutId);
  if (!cut) return null;
  const raw = (sc.videos || []).flatMap((v) => v.cuts || []).find((c) => c.id === cutId) || null;
  const picked = (sc.picks || []).some((p) => p.cutId === cutId);

  if (picked) {
    // 담긴 컷을 뺍니다 → 다시 고를 때 또 들어오지 않게 '뺌'으로 기억하고, 목표 초수는 다른 컷으로 채웁니다.
    if (raw) raw.manual = 'out';
    sc.picks = (sc.picks || []).filter((p) => p.cutId !== cutId);
    sc.picks = pickCuts({ cuts: flattenCuts(sc), brief: sc.brief, target: sc.target });
  } else {
    // 안 담긴 컷을 직접 담습니다 → 중복으로 빠졌던 컷도 사용자가 고르면 씁니다.
    if (raw) {
      raw.manual = 'in';
      raw.dupOf = '';
    }
    const beat = STORY_BEATS
      .map((b) => ({ key: b.key, score: beatAffinity(cut, b.key, 0.6) }))
      .sort((a, b) => b.score - a.score)[0];
    const beatKey = beat ? beat.key : 'demo';
    const beatLabel = (STORY_BEATS.find((b) => b.key === beatKey) || {}).label || '';
    const dur = Math.min(cut.dur, 3.2);
    const picks = (sc.picks || []).slice();
    const ctaIdx = picks.findIndex((p) => p.beat === 'cta');
    picks.splice(ctaIdx >= 0 ? ctaIdx : picks.length, 0, {
      cutId: cut.id,
      assetId: cut.videoId,
      beat: beatKey,
      beatLabel,
      label: cut.label || '',
      from: r3(cut.a + 0.04),
      to: r3(cut.a + 0.04 + dur),
      dur: r3(dur),
      full: cut.dur,
    });
    sc.picks = fitPicksToTarget(picks, flattenCuts(sc), sc.target);
  }
  persist();
  return sceneSummary();
}

/** 고른 컷을 같은 단계의 다른 장면으로 바꿉니다. */
export function swapPick(pickIndex) {
  const p = state.project;
  const sc = p && p.sceneCut;
  if (!sc || !sc.picks[pickIndex]) return null;
  const cur = sc.picks[pickIndex];
  const all = flattenCuts(sc);
  const inUse = new Set(sc.picks.map((x) => x.cutId));
  const curCut = all.find((c) => c.id === cur.cutId);
  const pos = curCut ? curCut.a / Math.max(0.1, (sc.videos.find((v) => v.assetId === cur.assetId) || {}).dur || 1) : 0.5;
  const cands = all
    .filter((c) => !c.dupOf && c.manual !== 'out' && !inUse.has(c.id))
    .map((c) => ({ c, score: cutScore(c, cur.beat, { pos, lastAssetId: '', usedAssets: null }) }))
    .sort((a, b) => b.score - a.score);
  if (!cands.length) return sceneSummary();
  const next = cands[0].c;
  const dur = Math.min(next.dur, cur.dur + 0.6);
  sc.picks[pickIndex] = {
    ...cur,
    cutId: next.id,
    assetId: next.videoId,
    label: next.label || '',
    from: r3(next.a + 0.04),
    to: r3(next.a + 0.04 + dur),
    dur: r3(dur),
    full: next.dur,
  };
  persist();
  return sceneSummary();
}

export function sceneSummary() {
  const sc = state.project && state.project.sceneCut;
  if (!sc) return null;
  const all = flattenCuts(sc);
  const seconds = r3((sc.picks || []).reduce((a, x) => a + x.dur, 0));
  return {
    target: sc.target,
    videos: (sc.videos || []).length,
    cuts: all.length,
    dup: Number(sc.dup) || all.filter((c) => c.dupOf).length,
    labeled: Number(sc.labeled) || all.filter((c) => c.ai).length,
    picks: (sc.picks || []).length,
    seconds,
    brief: sc.brief || null,
    via: sc.via || 'local',
  };
}

// ── ⑦ 타임라인에 담기 ───────────────────────────────────
function clipFromPick(pick) {
  const asset = getAsset(pick.assetId);
  const src = Math.max(0.3, Number(asset && asset.duration) || pick.to || 1);
  return {
    id: uid('clip'),
    kind: 'video',
    assetId: pick.assetId,
    name: (asset && asset.name) || '영상',
    duration: r3(pick.to - pick.from),
    srcDuration: src,
    trimIn: r3(pick.from),
    trimOut: r3(Math.min(src, pick.to)),
    speed: 1,
    volume: 100,
    muted: false,
    motion: 'none',
    transition: 'fade',
    fit: 'fill',
    adjust: { brightness: 0, contrast: 0, saturate: 0 },
    zoom: 100,
    offsetX: 0,
    offsetY: 0,
    sceneCut: pick.cutId,
  };
}

/**
 * 고른 컷을 타임라인에 담고, 컷 장면에 맞는 자막·나레이션까지 넣습니다.
 * @returns {Promise<{clips:number, seconds:number, captions:number, via:string, title:string}>}
 */
export async function applySceneCut({ withTts = true, onStatus = () => {} } = {}) {
  const p = state.project;
  const sc = p && p.sceneCut;
  if (!sc || !(sc.picks || []).length) throw new Error('먼저 ① 장면 쪼개서 분석을 눌러 주세요.');
  const picks = sc.picks;
  const clips = picks.map(clipFromPick).filter((c) => c.trimOut > c.trimIn + 0.2);
  if (!clips.length) throw new Error('담을 컷이 없습니다. 다시 분석해 주세요.');

  // 목표 초수에 정확히 — 넘치면 마지막 컷을 조금 덜 씁니다(최소 0.8초는 남김).
  const target = clamp(Number(sc.target) || fitTargetNow(), 5, 90);
  const totalOf = () => clips.reduce((a, c) => a + clipDur(c), 0);
  let total = totalOf();
  if (total > target + 0.1) {
    const last = clips[clips.length - 1];
    const cut = Math.min(total - target, Math.max(0, clipDur(last) - 0.8));
    if (cut > 0.02) {
      last.trimOut = r3(last.trimOut - cut);
      last.duration = r3(clipDur(last));
      total = totalOf();
    }
  }

  const p2 = state.project;
  p2.clips = clips;
  state.sel.clip = 0;
  ensureSegments();

  // 자막 — 고른 장면의 실제 내용·길이에 맞춰 1컷 1줄. (나레이션도 같은 문장으로 1:1)
  const name = (p2.product && p2.product.name) || '';
  const notes = splitNotes((p2.product && p2.product.notes) || '');
  const script = await writeScript({ brief: sc.brief, picks, name, notes, onStatus });
  const n = applyCaptions(script.lines, { title: script.title, badge: script.badge });
  if (p2.ad && name) p2.ad.on = true;   // 제품으로 만든 릴스는 광고(제휴) 고지를 켬

  // 영상미 — 컷마다 다른 방향의 모션은 사진에만, 전환·효과음은 가볍게
  try {
    autoAssignMotions(clips, { force: false });
    clips.forEach((c, i) => { c.transition = i === 0 ? 'cut' : 'fade'; });
    applyDesignSet(loadAiSettings().design || 'neon');
  } catch (e) { console.warn('[sceneCut] 디자인', e); }
  p2.audio.sfx = [];
  const addSfx = (key, at, volume) => p2.audio.sfx.push({ id: uid('sfx'), key, t: Math.max(0, cx(at)), volume });
  addSfx('jjan', 0.08, 85);
  clips.forEach((c, i) => { if (i > 0 && i <= 7) addSfx('swish', clips.slice(0, i).reduce((a, x) => a + clipDur(x), 0), 62); });
  p2.audio.sfx.sort((a, b) => a.t - b.t);

  sc.applied = true;
  sc.appliedAt = Date.now();
  sc.picks = picks;
  mixDirty();
  persist();

  // 나레이션 — 자막과 1:1로 한 목소리 (키가 있을 때만)
  let ttsNote = '';
  if (withTts && loadAiSettings().apiKey) {
    onStatus('나레이션을 자막과 1:1로 만드는 중…');
    try {
      const r = await buildNarration({ mode: 'all', onProgress: onStatus });
      ttsNote = r && (r.ok || r.total) ? `나레이션 ${r.ok || r.total}개(1:1)` : '';
    } catch (e) { ttsNote = '나레이션은 3번 음성 탭에서 다시 만들 수 있어요'; }
  } else if (withTts) {
    ttsNote = '나레이션은 5번 AI 세팅의 Gemini 키로 만들 수 있어요';
  }

  return {
    clips: clips.length,
    seconds: r3(totalOf()),
    target,
    captions: n,
    via: script.via,
    title: script.title,
    lines: script.lines,
    ttsNote,
    brief: sc.brief,
  };
}
