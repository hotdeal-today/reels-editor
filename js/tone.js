// tone.js — 자동 생성 자막·나레이션의 말투를 해요체 존댓말로 맞춥니다. (v15d)
//
//  · 예나님 지시(2026-11-29): 자동으로 만드는 자막·나레이션은 반말 금지,
//    무조건 해요체 존댓말(~해요/~예요/~거든요/~드려요)로 통일.
//  · 메모에 "작고 가벼워서 들고 다니기 좋더라"처럼 반말로 적혀 있어도
//    자막에는 "…좋더라고요"로 말끝만 다듬습니다(내용은 지어내지 않음).
//  · 이미 존댓말인 문장은 거의 그대로 두고, 명사구("문 닫으면 우리만의 탕")도 건드리지 않습니다.

const clean = (s) => String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();

const JUNG = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ'];
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

function splitSyl(ch) {
  const code = String(ch || '').charCodeAt(0) - 0xac00;
  if (!(code >= 0 && code <= 11171)) return null;
  return { cho: Math.floor(code / 588), jung: Math.floor((code % 588) / 28), jong: code % 28 };
}
const joinSyl = (cho, jung, jong) => String.fromCharCode(0xac00 + cho * 588 + jung * 28 + jong);

/** 줄기에 어미 '아/어'를 붙여 활용형 하나를 만듭니다. (좋다→좋아, 크다→커, 지다→져) */
function conjugate(stem) {
  const s = String(stem || '');
  if (!s) return `${s}어요`;
  const last = s[s.length - 1];
  const p = splitSyl(last);
  if (!p) return `${s}어요`;
  const head = s.slice(0, -1);
  if (p.jong === 0 && JUNG[p.jung] === 'ㅏ' && last === '하') return `${head}해요`;  // 하다 → 해요
  const vowel = JUNG[p.jung];
  const ah = vowel === 'ㅏ' || vowel === 'ㅗ' || vowel === 'ㅑ' || vowel === 'ㅘ';
  if (p.jong !== 0) return `${s}${ah ? '아' : '어'}요`;   // 받침 있음: 좋+아요, 먹+어요
  let jung = p.jung;
  if (ah) {
    if (vowel === 'ㅗ') jung = 9;          // 오+아 = 와
    else if (vowel === 'ㅑ') jung = 2;
  } else if (vowel === 'ㅡ') jung = 4;     // 크+어 = 커
  else if (vowel === 'ㅣ') jung = 6;       // 지+어 = 져
  else if (vowel === 'ㅜ') jung = 14;      // 주+어 = 줘
  else if (vowel === 'ㅠ') jung = 6;       // 뷰+어 = 벼
  else if (vowel === 'ㅚ') jung = 10;      // 되+어 = 돼
  return `${head}${joinSyl(p.cho, jung, 0)}요`;
}

/** 어간 → 해요체 (받침 ㅆ은 과거형이라 '어요'를 그대로 붙임: 봤→봤어요, 먹었→먹었어요) */
function politeFromStem(stem) {
  const s = String(stem || '');
  const p = splitSyl(s[s.length - 1]);
  if (p && JONG[p.jong] === 'ㅆ') return `${s}어요`;
  return conjugate(s);
}

const ALREADY_POLITE = /(요|니다|니까|세요|시다|죠|까|지요)$/;

/** 평어·메모체 한 문장을 해요체로. 이미 존댓말이면 그대로 둡니다. */
function convertPlain(core) {
  let s = String(core || '').replace(/\s+$/, '');
  if (!s) return s;
  if (/아니다$/.test(s)) return `${s.slice(0, -2)}아니에요`;
  if (/입니다$/.test(s)) return `${s.slice(0, -3)}이에요`;
  if (/됩니다$/.test(s)) return `${s.slice(0, -3)}돼요`;
  if (/합니다$/.test(s)) return `${s.slice(0, -3)}해요`;
  if (/습니다$/.test(s)) return politeFromStem(s.slice(0, -3));
  if (/했다$/.test(s)) return `${s.slice(0, -1)}어요`;
  if (/(았|었|였|됐)다$/.test(s)) return `${s.slice(0, -1)}어요`;
  if (/더라(구)?$/.test(s)) return s.replace(/더라(구)?$/, '더라고요');
  if (/거든$/.test(s)) return `${s}요`;
  if (/(았|었|였|했|됐)네$/.test(s)) return `${s}요`;
  if (/네$/.test(s)) return `${s}요`;
  if (/군$/.test(s)) return `${s}요`;
  if (/된다$/.test(s)) return `${s.slice(0, -2)}돼요`;
  if (/한다$/.test(s)) return `${s.slice(0, -2)}해요`;
  if (/있다$/.test(s)) return `${s.slice(0, -2)}있어요`;
  if (/없다$/.test(s)) return `${s.slice(0, -2)}없어요`;
  if (/없음$/.test(s)) return `${s.slice(0, -2)}없어요`;
  if (/있음$/.test(s)) return `${s.slice(0, -2)}있어요`;
  if (/아님$/.test(s)) return `${s.slice(0, -2)}아니에요`;
  if (/임$/.test(s)) return `${s.slice(0, -1)}예요`;   // 가성비 최고임 → 가성비 최고예요
  // '~음/~함/~임' 체 (소음 적음 → 소음 적어요, 설치 간편함 → 설치 간편해요)
  const last = splitSyl(s[s.length - 1]);
  if (last && JONG[last.jong] === 'ㅁ') {
    let stem = `${s.slice(0, -1)}${joinSyl(last.cho, last.jung, 0)}`;
    // '좋음·적음'의 '음'은 어미 '으'+ㅁ — '으'도 떼어 내야 '좋아요'가 됩니다.
    if (stem.endsWith('으') && stem.length > 1) stem = stem.slice(0, -1);
    if (s.includes(' ') || /(하|되|있|없|지|나|오|가|서|보|주|크|이|쓰|자|켜|끄)$/.test(stem)) {
      return politeFromStem(stem);
    }
  }
  if (/다$/.test(s)) return politeFromStem(s.slice(0, -1));
  return s;
}

function fixSentence(sentence) {
  const s = String(sentence == null ? '' : sentence).trim();
  if (!s) return '';
  const m = s.match(/^(.*?)([.!?~…]*)$/);
  const core = ((m && m[1]) || s).replace(/\s+$/, '');
  const punc = (m && m[2]) || '';
  if (!core) return s;
  const fixed = (/습니다$/.test(core) || !ALREADY_POLITE.test(core)) ? convertPlain(core) : core;
  return `${fixed}${punc}`;
}

/**
 * 자막·나레이션 문장을 해요체 존댓말로 다듬습니다(여러 문장·줄바꿈 대응).
 * @returns {string} 다듬은 문장 (이미 존댓말이면 거의 그대로)
 */
export function toHaeyo(input) {
  const src = clean(input);
  if (!src) return '';
  return src
    .split(/\n/)
    .map((line) => line.split(/(?<=[.!?])\s+/).map(fixSentence).join(' ').trim())
    .reduce((acc, line, i, arr) => {
      if (line) acc.push(line);
      else if (i < arr.length - 1) acc.push('');
      return acc;
    }, [])
    .join('\n');
}

/** 자막 배열을 한 번에 다듬습니다(빈 칸은 그대로). */
export function politeLines(lines) {
  return (lines || []).map((l) => (String(l || '').trim() ? toHaeyo(l) : l));
}

/** 반말로 남은 줄을 찾습니다(검증·상태 문구용). */
const PLAIN_TAIL = /(더라|더라구|한다|된다|이다|있다|없다|했다|았다|었다|였다|냐|니|네|군|다)$/;
export function plainTailLines(lines) {
  return (lines || [])
    .map((l) => String(l || '').split(/\n/).pop() || '')
    .map((l) => l.trim().replace(/[.!?~…]+$/, ''))
    .filter((l) => l && !ALREADY_POLITE.test(l) && PLAIN_TAIL.test(l));
}
