// productcopy.js — 제품명 · 사이트 URL · 특장점/장단점 메모 → 릴스 자막
//
//  · 메모(직접 적은 특장점·고민·단점)가 있으면 그 메모를 가장 먼저 씁니다.
//  · 메모가 비어 있고 URL 이 있으면 사이트 본문을 읽어(직접 → r.jina.ai → 공개 프록시)
//    특징·가격·포인트를 뽑습니다. 읽기가 막히면 절대 지어내지 않고 안내만 돌려줍니다.
//  · Gemini 키가 있으면 위 사실만 넣어 후킹형 자막을 만들고, 키가 없어도
//    메모 문장을 고민 → 해결 → 디테일 → CTA 순서로 컷 수에 맞춰 배치합니다.
//  · 대표 문구는 오직 '고민 → 해결 → 디테일 → (솔직한 단점) → CTA' 순서입니다.
import { extractKeywords } from './captions.js';
import { fetchBlogText } from './captions.js';
import { loadAiSettings, saveAiSettings, listModels, pickModels } from './gemini.js';
import { askGeminiText } from './ai.js';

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

// ── 작은 도구 ────────────────────────────────────────────
const clean = (s) => String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();

/** 말끝을 조금 부드럽게 (딱딱한 '~입니다'만 구어체로) */
function soften(s) {
  return clean(s)
    .replace(/습니다\.?$/g, '어요')
    .replace(/입니다\.?$/g, '이에요')
    .replace(/합니다\.?$/g, '해요')
    .replace(/하십시오\.?$/g, '하세요')
    .replace(/니다\.?$/g, '어요');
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
  return out.slice(0, n);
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
2. 말투는 20~30대 여성이 친구에게 말하듯 한 문장 구어체(반말·해요체 섞어도 좋음). '~입니다' 금지, AI 티 나는 요약·설명 금지.
3. 한 자막은 18~24자, 길면 줄바꿈(\\n)으로 최대 2줄. 이모지·해시태그·영어 금지.
4. 메모·발췌에 없는 가격·수치·성능·순위를 절대 지어내지 마세요. 재료가 모자라면 담백한 연결 문장으로 채우세요.
5. title 은 제품명을 살린 후킹 한 줄(20자 이내), badge 는 짧은 강조(12자 이내, 없으면 빈 문자열).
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
    title = clean(obj.title || obj.제목 || '');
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
export async function generateProductCopy({ name = '', url = '', notes = '', cuts = 6, onStatus = () => {} } = {}) {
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

  if (!noteList.length && !siteText) {
    // 재료가 하나도 없으면 지어내지 않고 멈춥니다.
    return { lines: [], title: '', badge: '', via: 'none', siteText: '', siteNotice: siteNotice || '제품명과 특장점 메모를 먼저 적어 주세요.', blocked };
  }

  // 사이트 본문만 있는 경우 — 뽑아낸 제품 문구가 너무 적으면 지어내지 않고 메모를 요청합니다.
  if (!noteList.length && siteText) {
    const facts = collectProductFacts({ name, notes: [], siteText });
    if (facts.features.length < 2 && facts.numbers.length < 1) {
      return {
        lines: [], title: '', badge: '', via: 'local+site', siteText, blocked: true,
        siteNotice: '사이트에서 제품 특징을 거의 찾지 못했어요(사진·동영상 위주거나 차단된 페이지). 상세페이지의 주요 문구를 ‘특장점 메모’ 칸에 붙여넣어 주세요.',
      };
    }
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
          return { lines: plan.lines, title: plan.title, badge: plan.badge, via: 'gemini', siteText, siteNotice, blocked };
        }
      }
    } catch (e) {
      onStatus(`AI 생성 실패(${e.message || e}) — 메모로 자막을 만듭니다.`);
    }
  }

  onStatus(noteList.length ? '메모 문장으로 자막을 배치하는 중…' : '사이트에서 뽑은 문장으로 자막을 배치하는 중…');
  const lines = buildLocalProductLines({ name, notes: noteList, siteText, cuts: n });
  const kw = extractKeywords({ title: name, body: `${noteList.join(' ')} ${siteText.slice(0, 800)}`, n: 2 });
  return {
    lines,
    title: name ? wrapLine(name, 20, 1) : '',
    badge: kw[0] ? kw[0] : '',
    via: siteText ? 'local+site' : 'local',
    siteText,
    siteNotice,
    blocked,
  };
}
