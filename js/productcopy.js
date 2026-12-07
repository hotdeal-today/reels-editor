// productcopy.js — 제품명 · 사이트 URL · 특장점/장단점 메모 → 릴스 자막
//
//  · 메모(직접 적은 특장점·고민·단점)가 있으면 그 메모를 가장 먼저 씁니다.
//  · 메모가 비어 있고 URL 이 있으면 사이트 본문을 읽어(직접 → r.jina.ai → 공개 프록시)
//    특징·가격·포인트를 뽑습니다. 읽기가 막히면 절대 지어내지 않고 안내만 돌려줍니다.
//  · Gemini 키가 있으면 위 사실만 넣어 후킹형 자막을 만들고, 키가 없어도
//    메모 문장을 고민 → 해결 → 디테일 → CTA 순서로 컷 수에 맞춰 배치합니다.
//  · 제품명·사이트·메모가 모두 비었거나 사이트에서 특징을 못 뽑으면 멈추지 않고,
//    올린 영상·사진의 프레임을 Gemini 에 보내 장면에 맞게 뽑고(키가 있을 때),
//    키가 없으면 컷 수에 맞는 기본 후기형 자막을 즉시 채웁니다. (v15c)
//  · 대표 문구는 오직 '고민 → 해결 → 디테일 → (솔직한 단점) → CTA' 순서입니다.
import { extractKeywords } from './captions.js';
import { fetchBlogText } from './captions.js';
import { loadAiSettings, saveAiSettings, listModels, pickModels } from './gemini.js';
import { askGeminiText, askGemini, collectFrames } from './ai.js';
import { toHaeyo, politeLines, plainTailLines } from './tone.js';

export { toHaeyo, politeLines, plainTailLines };

export const PRODUCT_STRUCTURE = '고민 → 해결 → 디테일 → 솔직한 단점 → CTA';

const CTA_LINES = [
  '{name} 정보는 본문에 정리했어요',
  '자세한 후기는 본문에서 확인하세요',
  '링크는 본문에 걸어 뒀어요',
  '더 자세한 건 프로필 링크에 있어요',
];

const FILLERS = [
  '그래서 직접 써 봤어요',
  '사진으로 먼저 보여드릴게요',
  '하나씩 보여드릴게요',
  '이건 진짜 알아두세요',
  '생각보다 달라서 놀랐어요',
];

// ── 제품 정보가 비어 있을 때의 기본 후기형 자막 (v15c) ─────────
//  · 세 칸(제품명·사이트·메모)이 모두 비어도 멈추지 않고, 올린 컷 수에 맞춰
//    사실을 지어내지 않는 담백한 후기 흐름(도입 → 장면 → CTA)을 채웁니다.
const REVIEW_HOOKS = [
  '이거 궁금하셨죠, 먼저 보여드릴게요',
  '영상으로 하나씩 보여드릴게요',
  '사진으로 하나씩 보여드릴게요',
  '직접 찍은 장면부터 볼까요',
  '끝까지 보시면 도움이 되실 거예요',
];
const REVIEW_BODIES = [
  '첫 장면부터 천천히 볼게요',
  '이 부분이 제일 마음에 들어요',
  '가까이서 보면 디테일이 살아요',
  '실제로 써 보면 느낌이 달라요',
  '손에 잡히는 모습 그대로예요',
  '움직이는 장면으로 보여드릴게요',
  '하루 써 보고 남긴 장면이에요',
  '이건 꼭 같이 보셔야 해요',
  '생각보다 훨씬 자연스러워요',
  '크기와 색감도 그대로 담았어요',
  '설치하고 나서 찍은 모습이에요',
  '매일 쓰는 자리에서 찍었어요',
  '한 번 더 가까이서 볼게요',
  '이 장면은 영상으로 봐야 해요',
  '마지막 장면까지 봐 주세요',
];
const REVIEW_CTAS = [
  '자세한 내용은 본문에 정리했어요',
  '더 궁금한 건 댓글로 남겨 주세요',
  '필요한 정보는 본문에 있어요',
  '저장해 두고 천천히 보세요',
];
const REVIEW_TITLES = ['직접 써 본 후기', '사진으로 보는 후기', '영상으로 보는 후기'];

export const NO_KEY_HINT =
  'Gemini 키(5번 AI 세팅)를 넣으면 올린 영상 화면까지 직접 보고 그 장면에 맞는 자막을 뽑습니다. 지금은 기본 후기 틀로 채웠어요.';

export const VISUAL_THIN_HINT =
  '사이트에서 제품 특징을 거의 찾지 못해 올린 영상·사진 장면으로 자막을 채웠어요. 상세페이지 문구를 ‘특장점 메모’에 붙여넣으면 그 문장이 먼저 반영됩니다.';

const rot = (arr, i) => arr[((Math.round(Number(i) || 0) % arr.length) + arr.length) % arr.length];

function pickUnused(pool, used, start) {
  for (let k = 0; k < pool.length; k++) {
    const v = pool[(((start + k) % pool.length) + pool.length) % pool.length];
    if (!used.has(v)) return v;
  }
  return rot(pool, start);
}

/**
 * 제품 정보 없이도 컷 수에 맞춰 바로 쓰는 기본 후기형 자막.
 *  · 도입(후킹) 1 + 장면 설명(컷 수-2) + CTA 1. 같은 문장은 반복하지 않습니다.
 * @returns {string[]} 자막 문장 배열(길이 = cuts)
 */
export function buildDefaultReviewLines({ name = '', cuts = 6, clipNames = [], kinds = [] } = {}) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  const seed = n + String((clipNames || []).join('')).length;
  const list = Array.isArray(kinds) ? kinds : [];
  const hasVideo = list.includes('video') || !list.length;
  const hasPhoto = list.includes('image') || !list.length;
  // 컷 구성에 없는 말(영상/사진)은 빼고 고릅니다.
  const okLine = (l) => (hasVideo || !/영상|움직이는/.test(l)) && (hasPhoto || !/사진/.test(l));
  const firstVideo = list[0] ? list[0] === 'video' : null;
  const hookPool = REVIEW_HOOKS.filter(okLine).filter((l) => (firstVideo === true ? !/사진/.test(l) : firstVideo === false ? !/영상/.test(l) : true));
  const bodyPool = REVIEW_BODIES.filter(okLine);
  const ctaPool = REVIEW_CTAS.filter(okLine);
  const hook = name ? `${clean(name)}, 먼저 보여드릴게요` : pickUnused(hookPool.length ? hookPool : REVIEW_HOOKS, new Set(), seed);
  if (n === 1) return [wrapLine(hook)];
  const used = new Set([hook]);
  const out = [wrapLine(hook)];
  for (let i = 0; i < n - 2; i++) {
    const line = pickUnused(bodyPool.length ? bodyPool : REVIEW_BODIES, used, seed + i);
    used.add(line);
    out.push(wrapLine(line));
  }
  const cta = pickUnused(ctaPool.length ? ctaPool : REVIEW_CTAS, used, seed);
  out.push(wrapLine(cta));
  return politeLines(out).slice(0, n);
}

/** 제품 정보 없이 프레임(영상 화면·사진)을 보내는 멀티모달 프롬프트 */
export function buildVisualPrompt({ name = '', cuts = 6, clipNames = [], title = '', frameLabels = [], memo = '' } = {}) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  return `당신은 한국 1인 쇼핑·리뷰 릴스 작가입니다. 제품명·사이트·특장점을 적지 않았습니다.
대신 첨부한 이미지가 사용자가 올린 영상·사진의 실제 장면입니다(영상은 여러 시점에서 캡처).
프레임에 실제로 보이는 것(사물·색·질감·공간·사람의 손과 동작·사용 장면)을 근거로, 세로 릴스 자막 ${n}개를 만드세요.

[파일명·제목 힌트]
${[title ? `제목: ${title}` : '', clipNames.length ? `파일명: ${clipNames.filter(Boolean).slice(0, 12).join(', ')}` : '', memo ? `이전 사이트 발췌: ${String(memo).slice(0, 600)}` : ''].filter(Boolean).join('\n') || '(없음)'}
[프레임] ${frameLabels.filter(Boolean).join(' / ') || '(첨부 이미지 순서대로)'}

규칙
1. 자막은 정확히 ${n}개. 순서는 고민/문제 제기 → 핵심 매력·해결 → 디테일(구성·쓰임) → (화면에 보이는) 아쉬운 점 → CTA 로 자연스럽게 이어지게. 컷이 적으면 단계를 합쳐도 됩니다.
2. 화면에서 확인되는 것만 쓰세요. 확인되지 않은 제품명·가격·수치·성능·순위는 절대 지어내지 마세요.
3. 장면이 애매하면 눈에 보이는 색·형태·움직임을 담백하게 묘사하세요(예: "손바닥만 한 크기예요"는 화면에 보일 때만).
4. 말투는 20~30대 여성이 친구에게 말하듯 한 문장 구어체. **반말 절대 금지 — 모든 자막은 해요체 존댓말(~해요/~예요/~거든요/~드려요)로만 씁니다.** '~더라/~한다/~네/~임/~함' 같은 반말·평어 종결과 '~입니다' 설명체는 쓰지 마세요. AI 티 나는 요약·설명 금지.
5. 한 자막은 18~24자, 길면 줄바꿈 문자로 최대 2줄. 이모지·해시태그·영어 금지.
6. title 은 **썸네일 문구**입니다. 제품명·파일명을 그대로 쓰지 말고, 화면 장면에 맞는 **2줄 후킹**(공감·손실·반전·질문형)으로 만드세요. 각 줄 14자 이내, 두 줄을 줄바꿈 문자(\\n)로 구분합니다. 예) "아직도 차에 가방\\n그냥 두세요?" · "이거 하나 끼웠더니\\n차 안이 확 바뀌어요". badge 는 짧은 강조(12자 이내, 없으면 빈 문자열).
7. 출력은 JSON 하나만:
{"title":"...","badge":"...","lines":["자막1","자막2", ... ${n}개]}`;
}

/**
 * 영상·사진 장면만으로 자막을 만듭니다. (제품 정보가 비었거나 사이트에서 특징을 못 뽑았을 때)
 *  · 키가 있으면 프레임을 Gemini 에 보내 장면에 맞는 자막을 받고,
 *  · 키가 없거나 실패하면 기본 후기형 자막으로 즉시 채웁니다(멈추지 않음).
 */
export async function generateVisualCopy({ name = '', cuts = 6, frames = null, clipNames = [], kinds = [], title = '', siteNotice = '', blocked = false, onStatus = () => {} } = {}) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  const s = loadAiSettings();
  const local = buildDefaultReviewLines({ name, cuts: n, clipNames, kinds });
  const localTitle = buildHookTitle({ name, notes: '', siteText: siteNotice, cuts: n });
  const fallback = (hint) => ({
    lines: local,
    title: localTitle,
    badge: '',
    via: 'default',
    siteText: '',
    siteNotice: '',
    blocked,
    hint: [hint, siteNotice].filter(Boolean).join(' '),
  });

  if (!s.apiKey) return fallback(NO_KEY_HINT);

  let shots = Array.isArray(frames) ? frames.filter(Boolean) : [];
  if (!shots.length) {
    try {
      onStatus('올린 영상·사진에서 장면을 뽑는 중…');
      shots = await collectFrames(12);
    } catch (e) { shots = []; }
  }
  if (!shots.length) return fallback('올린 영상·사진에서 화면을 읽지 못해 기본 후기 자막으로 채웠어요. 사진·영상을 다시 올리거나 Gemini 키를 확인해 주세요.');

  try {
    onStatus(`Gemini가 프레임 ${shots.length}장을 보고 장면에 맞는 자막을 쓰는 중…`);
    const model = await resolveTextModel(s.apiKey);
    if (model) {
      const { raw } = await askGemini({
        apiKey: s.apiKey,
        model,
        prompt: buildVisualPrompt({
          name, cuts: n, clipNames, title,
          frameLabels: shots.map((f) => f.label || ''),
          memo: siteNotice,
        }),
        frames: shots,
        temperature: 0.85,
      });
      const plan = parseProductPlan(raw, n);
      if (plan.lines.filter(Boolean).length >= Math.min(n, 2)) {
        for (let i = 0; i < n; i++) if (!plan.lines[i]) plan.lines[i] = local[i] || local[local.length - 1] || '';
        const aiTitle = tidyTitle(plan.title);
        return {
          lines: politeLines(plan.lines),
          title: toHaeyo(isBlandTitle(aiTitle, name) ? localTitle : aiTitle),
          badge: plan.badge || '',
          via: 'video',
          siteText: '',
          siteNotice: '',
          blocked,
          frames: shots.length,
          hint: siteNotice,
        };
      }
    }
  } catch (e) {
    return fallback(`영상 화면 분석이 되지 않아 기본 후기 자막으로 채웠어요(${e.message || e}).`);
  }
  return fallback('영상 화면에서 쓸 만한 장면을 찾지 못해 기본 후기 자막으로 채웠어요.');
}

// ── 작은 도구 ────────────────────────────────────────────
const clean = (s) => String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();

/** 말끝을 부드럽게 — 설명체·반말을 해요체 존댓말로 (v15d) */
function soften(s) {
  return toHaeyo(clean(s));
}

/** 한 줄을 18~22자 안팎 두 줄로 나눕니다(자막 칸 줄바꿈). */
export function wrapLine(text, max = 22, maxLines = 2) {
  const src = clean(text);
  if (!src) return '';
  if (src.includes('\n')) {
    return src.split(/\n+/).map((l) => clean(l)).filter(Boolean).slice(0, maxLines).join('\n');
  }
  const words = src.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (test.length <= max || !cur) {
      cur = test;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) break;
    }
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length > maxLines) lines.length = maxLines;
  return lines.join('\n');
}

// ── 썸네일(상단 제목) 후킹 2줄 ──────────────────────────
//  · 제목은 곧 썸네일 문구입니다. 제품명 한 줄을 그대로 올리지 않고,
//    공감·손실·반전·질문형 2줄로 만들어 클릭을 부릅니다. (2026-12-07 예나님 지침)
const HOOK_TITLE_BASE = [
  '아직도 이걸\n모르세요?',
  '사기 전에\n이건 꼭 보세요',
  '이거 하나 바꿨더니\n일상이 달라졌어요',
  '싸다고 샀다가\n후회하시면 어쩌죠',
  '한 번 써 보면\n못 돌아가요',
  '급할 때 낭패 보기 전에\n미리 보세요',
  '이거 모르고\n돈 더 쓰셨어요?',
  '다들 어디서\n샀는지 아세요?',
  '후기 보고 사세요\n진짜로',
  '딱 하나만\n바꿔 보세요',
];
let hookTitleSeq = 0;

/** 낱말 단위로 max자 안쪽까지만 자릅니다(말꼬리 잘림 방지). */
function wordClip(s, max) {
  const words = clean(s).split(' ').filter(Boolean);
  let out = '';
  for (const w of words) {
    const t = out ? `${out} ${w}` : w;
    if (t.length > max && out) break;
    out = t;
  }
  return (out || clean(s)).slice(0, max).trim();
}

/** 제품명에서 썸네일에 쓸 짧은 말(마지막 낱말) — '바툼 온풍기' → '온풍기' */
export function hookTopic(name = '', facts = null) {
  const n = clean(name);
  if (n) {
    const words = n.split(' ').filter(Boolean);
    const last = words.length > 1 ? words[words.length - 1] : n;
    return wordClip(last, 12);
  }
  const f = facts && (facts.features[0] || facts.pains[0]);
  return f ? wordClip(f, 10) : '이 제품';
}

/** 메모의 고민 문장을 후킹 한 줄로 (길면 낱말 단위로 자름) */
function hookPainPhrase(facts) {
  const raw = facts && facts.pains[0];
  if (!raw) return '';
  return wordClip(String(raw).replace(/[.!?~…]+$/, ''), 13);
}

function hookSeed(text) {
  let h = 7;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 100000;
  return h;
}

/**
 * 제목(썸네일 문구)을 클릭 유도형 2줄로 만듭니다. Gemini 키가 없어도 늘 2줄이 나옵니다.
 * @returns {string} 첫째 줄 + '\n' + 둘째 줄
 */
export function buildHookTitle({ name = '', notes = '', siteText = '', cuts = 6 } = {}) {
  const noteList = Array.isArray(notes) ? notes : splitNotes(notes);
  const facts = collectProductFacts({ name, notes: noteList, siteText });
  const topic = hookTopic(name, facts);
  const pain = hookPainPhrase(facts);
  const pool = [];
  if (pain) pool.push(`${pain}\n이제 그만하세요`, `${pain}\n아직도 참으세요?`);
  pool.push(
    ...HOOK_TITLE_BASE,
    `${topic} 하나로\n고민 끝났어요`,
    `${topic} 고민이면\n끝까지 보세요`,
    `${topic}, 이거 모르면\n돈 더 써요`,
  );
  const seed = hookSeed(`${name}|${noteList.join('|')}|${String(siteText || '').slice(0, 200)}|${cuts}`) + (hookTitleSeq++);
  return pool[seed % pool.length];
}

/** AI가 준 제목에서 줄바꿈을 살려 2~3줄로 정리합니다. (제품명 한 줄이면 후킹 문구로 바꿈) */
export function tidyTitle(raw) {
  const t = String(raw == null ? '' : raw).replace(/\\n/g, '\n');
  return t
    .split(/\r?\n/)
    .map((l) => clean(l).replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('\n');
}

/** 제품명 그대로인 밋밋한 제목인지 */
export function isBlandTitle(title, name = '') {
  const lines = String(title || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return true;
  if (lines.length >= 2) return false;
  const t = lines[0].replace(/\s/g, '');
  const n = clean(name).replace(/\s/g, '');
  if (!t) return true;
  if (n && (t === n || (t.includes(n) && t.length <= n.length + 2))) return true;
  return t.length <= 6;
}

/** 메모 textarea → 한 줄씩 포인트 목록 */
export function splitNotes(text) {
  return String(text || '')
    .split(/\r?\n/)
    .flatMap((line) => {
      const l = clean(line).replace(/^[-*•·▪◦▶▷①②③④⑤⑥⑦⑧⑨⑩)\]]+\s*/, '');
      if (!l) return [];
      // 한 줄에 너무 많이 붙여 쓴 경우에만 쉼표로 나눕니다
      if (l.length > 60 && l.split(',').length > 1) return l.split(',').map(clean).filter(Boolean);
      return [l];
    })
    .map((l) => l.replace(/[.。]$/, ''))
    .filter((l) => l.length >= 2);
}

const PAIN_RE = /(고민|불편|힘들|번거|귀찮|아쉬|문제|걱정|스트레스|짐|무겁|지저분|냄새|소음|전기세|공간|곰팡|빨래|설거지|청소|찾기 어려|헷갈|비싸|실패)/;
const CON_RE = /(단점|아쉬운 점|아쉬운점|흠|다만|반대로|그렇지만|주의|한 가지|한가지)/;
const NUM_RE = /(\d+\s*(원|만원|천원|%|개|매|초|분|시간|일|년|배|ml|L|kg|g|W|cm|mm|단|종))/;

function personify(line) {
  return soften(line);
}

/** 메모 + 사이트 본문에서 쓸 만한 문장을 모읍니다. */
export function collectProductFacts({ name = '', notes = '', siteText = '' } = {}) {
  const noteLines = Array.isArray(notes) ? notes.filter(Boolean) : splitNotes(notes);
  const pains = [];
  const cons = [];
  const features = [];
  const numbers = [];
  for (const raw of noteLines) {
    const line = personify(raw);
    if (!line) continue;
    if (CON_RE.test(line) && line.length >= 6) cons.push(line);
    else if (PAIN_RE.test(line)) pains.push(line);
    else features.push(line);
    if (NUM_RE.test(line)) numbers.push(line);
  }
  // 사이트 본문 — 문장 단위로 잘라 특징 후보를 고릅니다.
  const siteLines = String(siteText || '')
    .split(/\r?\n/)
    .map((l) => clean(l).replace(/^[-*•·]\s*/, ''))
    .filter((l) => l.length >= 10 && l.length <= 80)
    .filter((l) => !/^(home|login|cart|menu|회사소개|이용약관|개인정보)/i.test(l));
  for (const line of siteLines) {
    if (NUM_RE.test(line) || /(특징|장점|소재|사용|가볍|튼튼|무선|충전|보관|세척|관리|사이즈|색상|구성|배송)/.test(line)) {
      if (features.length < 8 && !features.some((f) => f.slice(0, 12) === line.slice(0, 12))) features.push(personify(line.slice(0, 46)));
    }
  }
  return { pains, cons, features, numbers, name: clean(name), siteLines, noteLines };
}

function hookLine(name, facts) {
  const pain = facts.pains[0];
  if (pain) return wrapLine(pain);
  if (name) return wrapLine(`${name}, 이건 알고 가세요`);
  const f = facts.features[0];
  if (f) return wrapLine(f);
  return '이거 찾다가 시간 다 갔죠';
}

function ctaLine(name) {
  const t = CTA_LINES[Math.floor(Math.random() * CTA_LINES.length)];
  return wrapLine(t.replace('{name}', name || '제품'));
}

/**
 * 키 없이 메모만으로 만드는 자막 — 컷 수에 맞춰 고민→해결→디테일→단점→CTA 로 배치합니다.
 * @returns {string[]} 자막 문장 배열(길이 = cuts)
 */
export function buildLocalProductLines({ name = '', notes = '', siteText = '', cuts = 6 } = {}) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  const facts = collectProductFacts({ name, notes, siteText });
  if (n === 1) return [hookLine(name, facts)];

  const body = [];
  const pushUnique = (v) => {
    const s = clean(v);
    if (!s) return;
    if (body.some((b) => b.replace(/\s/g, '').slice(0, 10) === s.replace(/\s/g, '').slice(0, 10))) return;
    body.push(s);
  };
  // 해결(특장점) 먼저, 그다음 디테일(수치·구성)
  facts.features.forEach(pushUnique);
  facts.numbers.forEach((numLine) => {
    if (!body.some((b) => b.includes(numLine.slice(0, 8)))) pushUnique(numLine);
  });
  // 단점은 뒤쪽(끝에서 두 번째 근처)에 솔직하게
  const con = facts.cons[0] ? wrapLine(facts.cons[0]) : '';
  const cta = ctaLine(name);
  const slots = n - 2;                       // hook + CTA 자리
  const useCon = !!con && slots >= 2;
  let featureSlots = slots - (useCon ? 1 : 0);
  let fi = 0;
  const fillers = FILLERS.slice();
  const out = [hookLine(name, facts)];
  for (let k = 0; k < slots; k++) {
    const isConSlot = useCon && k === Math.max(1, Math.floor(slots * 0.66));
    if (isConSlot) { out.push(con); continue; }
    if (featureSlots > 0 && fi < body.length) {
      out.push(wrapLine(body[fi++]));
      featureSlots--;
      continue;
    }
    // 남는 칸은 사실을 지어내지 않고, 이어지는 말로만 채웁니다.
    out.push(wrapLine(fillers.length ? fillers.shift() : '하나씩 보여드릴게요'));
  }
  out.push(cta);
  return politeLines(out).slice(0, n);
}

// ── 사이트 본문 읽기 ─────────────────────────────────────
const BLOCK_RE = /(access denied|forbidden|403|401|429|captcha|로봇|자동\s*입력|javascript|enable js|service unavailable|잠시 후|차단|비정상적인 접근|회원만|로그인이 필요)/i;

export function looksBlocked(text) {
  const t = String(text || '');
  if (t.length < 200) return true;
  const head = t.slice(0, 600);
  return BLOCK_RE.test(head) && t.length < 1200;
}

/**
 * 제품 사이트/블로그 본문을 가져옵니다. 실패하면 blocked=true 로 이유를 돌려줍니다.
 * @returns {{ok:boolean, text:string, via:string, blocked:boolean, reason:string}}
 */
export async function fetchSiteText(url, { timeout = 9000 } = {}) {
  if (!url) return { ok: false, text: '', via: '', blocked: false, reason: '주소가 없습니다.' };
  try {
    const r = await fetchBlogText(url, { timeout });
    const text = clean(r.text);
    if (looksBlocked(text)) {
      return { ok: false, text: '', via: r.via, blocked: true, reason: '본문이 거의 비어 있거나 보안 차단 페이지가 돌아왔습니다.' };
    }
    return { ok: true, text, via: r.via, blocked: false, reason: '' };
  } catch (e) {
    return { ok: false, text: '', via: '', blocked: true, reason: e.message || String(e) };
  }
}

export const SITE_BLOCKED_NOTICE =
  '이 사이트는 보안 차단으로 자동 읽기가 막혀 있어요. 상세페이지 주요 문구를 ‘특장점 메모’ 칸에 붙여넣거나 피클 채팅에 링크를 보내주세요.';

// ── Gemini 프롬프트 ─────────────────────────────────────
export function buildProductPrompt({ name = '', notes = '', siteText = '', cuts = 6 } = {}) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  const noteText = Array.isArray(notes) ? notes.join('\n') : String(notes || '');
  return `당신은 한국 1인 쇼핑·리뷰 릴스 작가입니다. 아래 재료만으로 세로 릴스 자막 ${n}개를 만드세요.

[제품명] ${name || '(없음)'}
[특장점·고민·장단점 메모 — 사실로 인정]
${noteText || '(없음)'}
[사이트 발췌 — 사실로 인정]
${String(siteText || '').slice(0, 2400) || '(없음)'}

규칙
1. 자막은 정확히 ${n}개. 순서는 ① 고민/문제제기 ② 핵심 매력·해결 ③ 디테일(수치·구성) ④ 솔직한 단점(재료에 있을 때만) ⑤ CTA.
2. 말투는 20~30대 여성이 친구에게 말하듯 한 문장 구어체. **반말 절대 금지 — 모든 자막은 해요체 존댓말(~해요/~예요/~거든요/~드려요)로만 씁니다.** 메모가 반말로 적혀 있어도 그대로 베끼지 말고 해요체로 다듬으세요(예: “들고 다니기 좋더라” → “들고 다니기 좋아요”). '~입니다' 설명체, AI 티 나는 요약·설명 금지.
3. 한 자막은 18~24자, 길면 줄바꿈(\\n)으로 최대 2줄. 이모지·해시태그·영어 금지.
4. 메모·발췌에 없는 가격·수치·성능·순위를 절대 지어내지 마세요. 재료가 모자라면 담백한 연결 문장으로 채우세요.
5. title 은 **썸네일 문구**입니다. 제품명 한 줄을 그대로 쓰지 마세요. 클릭을 부르는 **2줄 후킹**(공감·손실·반전·질문형)으로 만드세요.
   예) "아직도 차에 가방\\n그냥 두세요?" · "급브레이크 밟을 때\\n다 쏟아지셨죠?" · "이거 하나 끼웠더니\\n차 안이 확 바뀌어요"
   각 줄 14자 이내, 두 줄을 줄바꿈 문자(\\n)로 구분합니다. 매번 같은 문구를 쓰지 말고 제품·메모에 맞게 새로 지으세요.
   badge 는 짧은 강조(12자 이내, 없으면 빈 문자열).
6. 출력은 JSON 하나만:
{"title":"...","badge":"...","lines":["자막1","자막2", ... ${n}개]}`;
}

function stripFence(s) {
  const t = String(s || '').trim();
  const f = t.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  return f ? f[1].trim() : t;
}

/** AI 응답(JSON 또는 줄 목록) → {title, badge, lines} */
export function parseProductPlan(raw, cuts = 6) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  let body = stripFence(raw);
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  let obj = null;
  if (a >= 0 && b > a) {
    try { obj = JSON.parse(body.slice(a, b + 1).replace(/,\s*([}\]])/g, '$1')); } catch (e) { obj = null; }
  }
  let lines = [];
  let title = '';
  let badge = '';
  if (obj && typeof obj === 'object') {
    title = tidyTitle(obj.title || obj.제목 || '');   // 2줄 썸네일 문구 — 줄바꿈을 살립니다.
    badge = clean(obj.badge || obj.배지 || '');
    const arr = obj.lines || obj.captions || obj.subtitles || obj.자막 || [];
    lines = Array.isArray(arr) ? arr : String(arr || '').split(/\n+/);
  } else {
    lines = String(raw || '').split(/\r?\n/);
  }
  lines = lines
    .map((l) => clean(typeof l === 'string' ? l : (l && (l.text || l.line || l.subtitle)) || ''))
    .map((l) => l.replace(/^["'\-\d.\s]+/, '').replace(/["']$/, '').trim())
    .filter(Boolean)
    .map((l) => l.replace(/\\n/g, '\n'));
  if (lines.length > n) lines = lines.slice(0, n);
  while (lines.length < n) lines.push('');
  return { title, badge, lines };
}

async function resolveTextModel(apiKey) {
  const s = loadAiSettings();
  let model = s.model || '';
  try {
    const ids = await listModels(apiKey);
    const picked = pickModels(ids, s);
    if (picked.text) model = picked.text;
    if (model) saveAiSettings({ model });
  } catch (e) { /* 저장된 모델로 시도 */ }
  return model;
}

/**
 * 제품 정보로 자막을 만듭니다.
 * @returns {{lines:string[], title:string, badge:string, via:string, siteText:string, siteNotice:string, blocked:boolean}}
 */
export async function generateProductCopy({ name = '', url = '', notes = '', cuts = 6, frames = null, clipNames = [], kinds = [], title = '', onStatus = () => {} } = {}) {
  const n = Math.max(1, Math.round(Number(cuts) || 1));
  const noteList = splitNotes(notes);
  let siteText = '';
  let siteNotice = '';
  let blocked = false;

  if (url) {
    if (!noteList.length) onStatus('사이트 본문을 읽는 중…');
    const r = await fetchSiteText(url, { timeout: noteList.length ? 6000 : 9000 });
    if (r.ok) siteText = r.text;
    else if (!noteList.length) { blocked = true; siteNotice = SITE_BLOCKED_NOTICE; }
  }

  // 재료가 없거나(제품명·사이트·메모 모두 비움 · 차단된 사이트) 본문에서 특징을 못 뽑았으면
  // 멈추지 않고 올린 영상·사진 장면으로 이어갑니다. (v15c)
  const baseFacts = collectProductFacts({ name, notes: noteList, siteText });
  const thinSite = !noteList.length && !!siteText && baseFacts.features.length < 2 && baseFacts.numbers.length < 1;
  if (!noteList.length && (!siteText || thinSite)) {
    return await generateVisualCopy({
      name, cuts: n, frames, clipNames, kinds, title,
      siteNotice: thinSite ? VISUAL_THIN_HINT : siteNotice,
      blocked: blocked || thinSite,
      onStatus,
    });
  }

  const s = loadAiSettings();
  if (s.apiKey) {
    try {
      onStatus('Gemini가 자막을 쓰는 중…');
      const model = await resolveTextModel(s.apiKey);
      if (model) {
        const raw = await askGeminiText({
          apiKey: s.apiKey,
          model,
          prompt: buildProductPrompt({ name, notes: noteList, siteText, cuts: n }),
          temperature: 0.8,
          maxOutputTokens: 1400,
        });
        const plan = parseProductPlan(raw, n);
        const filled = plan.lines.filter(Boolean);
        if (filled.length >= Math.min(n, 2)) {
          // 빈 칸은 메모 기반 문장으로 채웁니다(사실은 그대로).
          if (filled.length < n) {
            const local = buildLocalProductLines({ name, notes: noteList, siteText, cuts: n });
            for (let i = 0; i < n; i++) if (!plan.lines[i]) plan.lines[i] = local[i] || local[local.length - 1] || '';
          }
          // 제목은 썸네일 문구 — AI가 제품명 한 줄만 주고 밋밋하면 2줄 후킹으로 바꿉니다.
          const aiTitle = tidyTitle(plan.title);
          const title = isBlandTitle(aiTitle, name) ? buildHookTitle({ name, notes: noteList, siteText, cuts: n }) : aiTitle;
          return { lines: politeLines(plan.lines), title, badge: plan.badge, via: 'gemini', siteText, siteNotice, blocked };
        }
      }
    } catch (e) {
      onStatus(`AI 생성 실패(${e.message || e}) — 메모로 자막을 만듭니다.`);
    }
  }

  onStatus(noteList.length ? '메모 문장으로 자막을 배치하는 중…' : '사이트에서 뽑은 문장으로 자막을 배치하는 중…');
  // 남는 칸은 기본 후기 문장으로 채워 자막이 비지 않게 합니다.
  const lines = buildLocalProductLines({ name, notes: noteList, siteText, cuts: n });
  const kw = extractKeywords({ title: name, body: `${noteList.join(' ')} ${siteText.slice(0, 800)}`, n: 2 });
  return {
    lines,
    title: buildHookTitle({ name, notes: noteList, siteText, cuts: n }),
    badge: kw[0] ? kw[0] : '',
    via: siteText ? 'local+site' : 'local',
    siteText,
    siteNotice,
    blocked,
  };
}
