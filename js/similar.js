// similar.js — '비슷한 영상 찾기': 상품명 → 중국어 검색어 → 샤오홍수·도우인·유튜브·인스타 바로가기
//  · 중국어 변환: Gemini 키가 있으면 Gemini(숏폼 검색어용 간체 중국어) → 실패하면 무료 번역으로 자동 전환.
//  · 무료 번역은 키 없이도 동작합니다: translate.googleapis.com(gtx) → 안 되면 MyMemory.
//  · 모든 요청은 이 브라우저에서만 나갑니다(상품명이 서버에 저장되지 않음).
import { askGeminiText } from './ai.js';
import { loadAiSettings } from './gemini.js';

const ZH_RE = /[\u4e00-\u9fff]/;   // 한자(간체·번체) 포함 여부

/** Gemini에게 '중국 숏폼 검색어'로 바꿔 달라고 합니다. */
function geminiPrompt(ko) {
  return [
    '너는 중국 샤오홍수(小红书)·도우인(抖音) 숏폼 검색을 돕는 도우미야.',
    '아래 한국어 상품명을, 중국에서 같은/비슷한 제품 영상을 찾을 때 실제로 검색창에 넣는 간체 중국어 검색어로 바꿔줘.',
    '규칙: 브랜드명은 빼고 제품 종류가 드러나는 짧은 명사구(5~14자). 관용적인 중국 쇼핑 검색어를 써.',
    '출력은 코드블록 없이 아래 JSON 하나만.',
    '{"zh":"중국어 검색어","ko":"무엇을 뜻하는지 짧은 한국어"}',
    `상품명: ${ko}`,
  ].join('\n');
}

function pickZh(raw) {
  const text = String(raw || '');
  try {
    const j = JSON.parse(text);
    const zh = String(j.zh || j.chinese || j.keyword || '').trim();
    if (zh && ZH_RE.test(zh)) return zh;
  } catch (e) { /* JSON이 아니면 아래에서 한자만 뽑습니다 */ }
  const m = text.match(/[\u4e00-\u9fff][\u4e00-\u9fff0-9A-Za-z·\s]{1,30}/);
  return m ? m[0].trim() : '';
}

/** 무료 공개 번역 — Google(gtx). 키가 필요 없습니다. */
async function googleTranslate(ko) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=ko&tl=zh-CN&dt=t&q=${encodeURIComponent(ko)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Google 번역 HTTP ${res.status}`);
  const data = await res.json();
  const out = (Array.isArray(data) && Array.isArray(data[0])
    ? data[0].map((seg) => (seg && seg[0]) || '').join('')
    : '').trim();
  if (!out) throw new Error('Google 번역 결과가 비었습니다');
  return out;
}

/** 두 번째 무료 번역 — Google이 막힐 때(자동 요청 차단·한도) 씁니다. */
async function myMemoryTranslate(ko) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(ko)}&langpair=ko|zh-CN`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
  const data = await res.json();
  const out = String((data && data.responseData && data.responseData.translatedText) || '').trim();
  if (!out || !ZH_RE.test(out)) throw new Error('MyMemory 번역 결과가 비었습니다');
  return out;
}

/**
 * 상품명 → 중국어 검색어.
 * @returns {Promise<{zh: string, via: 'gemini'|'google'|'mymemory'}>}
 */
export async function toChineseKeyword(text, settings) {
  const ko = String(text || '').trim();
  if (!ko) throw new Error('상품명을 먼저 입력해 주세요.');
  const s = settings || loadAiSettings();

  // 1) Gemini 키가 있으면 — 숏폼 검색에 맞는 간체 중국어로
  if (s.apiKey && s.model) {
    try {
      const raw = await askGeminiText({
        apiKey: s.apiKey, model: s.model, prompt: geminiPrompt(ko), temperature: 0.2, maxOutputTokens: 200,
      });
      const zh = pickZh(raw);
      if (zh) return { zh, via: 'gemini' };
    } catch (e) {
      console.warn('Gemini 중국어 변환 실패 — 무료 번역으로 넘어갑니다:', e && e.message);
    }
  }

  // 2) 무료 번역 (키 없이도 100%)
  try {
    return { zh: await googleTranslate(ko), via: 'google' };
  } catch (e) {
    console.warn('Google 번역 실패 — MyMemory로 넘어갑니다:', e && e.message);
  }
  return { zh: await myMemoryTranslate(ko), via: 'mymemory' };
}

/**
 * 4개 플랫폼 검색 주소.
 *  · 샤오홍수·도우인 = 중국어 검색어, 유튜브·인스타 = 한국어 상품명(인스타는 해시태그라 공백 제거)
 */
export function similarLinks(ko, zh) {
  const k = String(ko || '').trim();
  const z = String(zh || '').trim();
  const tag = k.replace(/\s+/g, '');
  return [
    { id: 'xhs', label: '📕 샤오홍수', query: z, url: `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(z)}` },
    { id: 'douyin', label: '🎵 도우인', query: z, url: `https://www.douyin.com/search/${encodeURIComponent(z)}` },
    { id: 'yt', label: '▶ 유튜브', query: k, url: `https://www.youtube.com/results?search_query=${encodeURIComponent(k)}` },
    { id: 'ig', label: '📸 인스타', query: tag, url: `https://www.instagram.com/explore/tags/${encodeURIComponent(tag)}/` },
  ];
}

