// shopplan.js — 쇼핑 숏폼 기획서(1~9번 구조) + 15초 4구간 타임라인 자동 반영
//
//  · 예나님이 주신 쇼핑 숏폼 기획 지침(2026-12-01, 사진 13장)을 그대로 코드로 옮깁니다.
//    1) 타깃 고객의 핵심 구매 고민 3가지 + 선정 고민 1개·선정 이유
//    2) 이번 영상의 핵심 후킹·영상 구도·추천 후킹 자막 2개
//    3) 확보해야 할 핵심 영상 클립 4가지([고민 후킹]·[제품 특징]·[실제 사용 시연]·[마무리 및 만족 장면])
//    4) 샤오홍슈·더우인 중국어 검색어 8개(중국어 + 한국어 뜻 + 탐색할 장면)
//    5) 구매전환 15초 편집 타임라인 — 00:00~00:03 / 00:03~00:07 / 00:07~00:11 / 00:11~00:15
//       (사용 영상 · 추천 장면 · 추천 자막 10자 이내 · TTS 대사 · 효과음 · 기본 편집 효과)
//    6) 한눈에 보는 최종 편집 순서(4줄)  7) 타깃 맞춤 편집 팁 3가지
//    8) 실제 다운로드 소스 체크리스트  9) 광고 표현·비포애프터 주의사항
//
//  · Gemini 키가 있으면 위 틀의 JSON을 받아 문장을 제품에 맞게 채우고,
//    키가 없거나 실패해도 '상품명'만으로 1~9번 구조와 4구간 리듬이 깨지지 않게 기본 틀로 채웁니다.
//  · 타임라인 반영: 클립을 4구간(3·4·4·4초)으로 묶어 길이를 맞추고, 그 경계에 자막·나레이션 대본·
//    효과음·전환·모션을 앉힙니다. 클립이 4개보다 적으면 복제해서 4구간을 채우고,
//    많으면 구간 비율대로 나눕니다.
//  · 사실은 지어내지 않습니다. 제품 정보(메모·사이트)에 없는 성능·가격·효과는 쓰지 않습니다.
import { state, clipDur, persist, mixDirty } from './state.js';
import { uid } from './util.js';
import { syncNarrationToSegments } from './narration.js';
import { collectProductFacts, splitNotes, toHaeyo } from './productcopy.js';
import { loadAiSettings, saveAiSettings, listModels, pickModels } from './gemini.js';
import { askGeminiText } from './ai.js';
import { presetById } from './presets.js';

/** 4구간 고정 리듬 — 예나님 지침 5번 그대로 */
export const SHOP_BEATS = [
  { id: 'hook', label: '고민 후킹', dur: 3, at: '00:00~00:03', motion: 'zoomIn', transition: 'cut', sfx: 'ddoong' },
  { id: 'feature', label: '제품 특징', dur: 4, at: '00:03~00:07', motion: 'panLR', transition: 'zoom', sfx: 'jjan' },
  { id: 'use', label: '실제 사용', dur: 4, at: '00:07~00:11', motion: 'zoomIn', transition: 'flash', sfx: 'swish' },
  { id: 'cta', label: '마무리·구매 유도', dur: 4, at: '00:11~00:15', motion: 'zoomOut', transition: 'fade', sfx: 'dingdong' },
];

const mmss = (sec) => `00:${String(Math.round(Number(sec) || 0)).padStart(2, '0')}`;

/**
 * 목표 총 길이(예: 20초)에 맞춘 4구간 리듬. (v19)
 *  · 기획서의 기본 리듬(3/4/4/4 = 15초)을 목표 초수에 비례해 늘리고, 구간 시각(at)도 다시 씁니다.
 *  · 15초로 고정하지 않으므로 '자동 컷 맞추기'에서 정한 20초가 다시 15초로 돌아가지 않습니다.
 */
export function beatsFor(target) {
  const baseSum = SHOP_BEATS.reduce((a, b) => a + (Number(b.dur) || 0), 0) || 15;
  const total = Math.max(2, Number(target) || baseSum);
  if (Math.abs(total - baseSum) < 0.05) return SHOP_BEATS.map((b) => ({ ...b }));
  const scale = total / baseSum;
  let acc = 0;
  return SHOP_BEATS.map((b, i) => {
    const last = i === SHOP_BEATS.length - 1;
    const dur = last ? Math.round((total - acc) * 10) / 10 : Math.round((Number(b.dur) || 0) * scale * 10) / 10;
    const from = acc;
    acc = Math.round((acc + dur) * 10) / 10;
    return { ...b, dur, at: `${mmss(from)}~${mmss(acc)}`, from: mmss(from), to: mmss(acc) };
  });
}

// ── 카테고리 사전 ───────────────────────────────────────
//  · 상품명·메모에 이런 말이 있으면 그 카테고리 문장을 씁니다(없으면 기본 '생활용품').
//  · 고민·후킹·사용 장면은 '제품 성능'이 아니라 '사는 사람의 판단 기준'이라 사실을 지어내지 않습니다.
const CATS = [
  {
    id: 'heat', re: /(온풍기|히터|난로|전기요|온수매트|가습기|제습기|에어컨|선풍기|공기청정|보일러|온열)/,
    audience: '40~60대 여성',
    pains: [
      '겨울마다 전기요금이 걱정돼 켜기 망설여지는 고민',
      '소리가 커서 밤에 켜 두기 불안한 고민',
      '따뜻해질 때까지 오래 기다려야 하는 고민',
    ],
    hookSubs: ['전기세 걱정되시죠', '밤에도 조용할까요'],
    hookDirection: '실제 사용 전후 비교 + 겨울철 생활 속 불편한 상황',
    hookShot: '두꺼운 옷을 입고 있거나 방이 휑한 모습을 먼저 보여주고, 제품이 켜진 뒤의 따뜻한 화면으로 1.5초 안에 대비를 만듭니다.',
    hookTts: '전기요금 걱정되셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '추운 방에서 두꺼운 옷을 입고 있는 모습, 전기요금 고지서를 앞에 두고 망설이는 표정',
      '제품 겉면·버튼·마감을 가까이에서 보여주는 클로즈업',
      '거실이나 방에서 제품을 켜 두고 일상생활을 하는 장면',
      '정돈된 공간과 편안한 표정, 제품 단독 컷',
    ],
    tags: 'winter,quiet,daily,detail,use',
  },
  {
    id: 'clean', re: /(청소기|걸레|밀대|세제|수납|정리|빨래|건조기|욕실|곰팡|배수|먼지|물때|행주|수세미)/,
    audience: '40~60대 여성',
    pains: [
      '청소할 때마다 허리와 손목이 아픈 고민',
      '먼지·물때가 잘 지워지지 않는 고민',
      '보관할 자리가 없어 집이 어수선한 고민',
    ],
    hookSubs: ['청소가 힘드시죠', '물때 안 지워지죠'],
    hookDirection: '지저분한 상태 → 정리된 상태 비교 + 손이 가는 동작 강조',
    hookShot: '때가 낀 곳을 손으로 닦다 지치는 모습을 1초 보여주고, 같은 자리가 깨끗해진 화면으로 바로 넘깁니다.',
    hookTts: '청소가 힘드셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '때가 낀 욕실·주방을 손으로 닦다 지치는 장면',
      '제품 헤드·손잡이·재질을 가까이에서 보여주는 클로즈업',
      '때가 지워지는 순간을 클로즈업으로, 손이 움직이는 동선 그대로',
      '깨끗해진 공간과 정리된 수납 모습, 제품 단독 컷',
    ],
    tags: 'clean,daily,detail,easy,use',
  },
  {
    id: 'kitchen', re: /(주방|에어프라이어|믹서|커피|포트|냄비|프라이팬|도마|보관|식기|전기밥솥|조리|레인지|블렌더)/,
    audience: '40~60대 주부',
    pains: [
      '설거지와 정리가 번거로워 요리를 미루게 되는 고민',
      '조리 시간이 길어 저녁 준비가 지치는 고민',
      '수납 공간이 부족해 주방이 어수선한 고민',
    ],
    hookSubs: ['설거지 번거로우시죠', '요리가 지치시죠'],
    hookDirection: '요리 전 어수선한 주방 → 정리된 조리대 비교',
    hookShot: '싱크대에 쌓인 설거지를 바라보는 장면에서 시작해, 정리된 조리대 위 조리 장면으로 넘깁니다.',
    hookTts: '설거지가 번거로우셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '설거지가 쌓인 싱크대 앞에서 한숨 쉬는 장면',
      '제품 크기·버튼·마감을 조리대 위에서 보여주는 클로즈업',
      '재료를 넣고 조리하는 손 동작을 위에서 담은 장면',
      '완성된 요리와 정돈된 조리대, 제품 단독 컷',
    ],
    tags: 'kitchen,daily,detail,easy,use',
  },
  {
    id: 'beauty', re: /(화장품|크림|세럼|앰플|마스크|선크림|미용|눈썹|제모|드라이기|고데기|헤어|피부|네일)/,
    audience: '30~50대 여성',
    pains: [
      '매일 관리가 번거로워 자꾸 미루게 되는 고민',
      '피부 자극이 걱정돼 새 제품을 못 고르는 고민',
      '써 봐도 효과가 있는지 확신이 안 드는 고민',
    ],
    hookSubs: ['관리가 번거로우시죠', '자극 걱정되시죠'],
    hookDirection: '관리 전 피부·손 상태 → 관리 후 매끈한 상태 비교',
    hookShot: '거울 앞에서 관리하다 지친 표정을 1초 보여주고, 같은 자리의 매끈한 피부로 넘깁니다.',
    hookTts: '관리하기 번거로우셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '거울 앞에서 관리에 지친 표정, 거칠어진 피부 클로즈업',
      '제품 용기·질감·사용량을 보여주는 클로즈업',
      '손에 덜어 바르거나 문지르는 장면(손 동작 중심)',
      '매끈해진 피부와 만족스러운 표정, 제품 단독 컷',
    ],
    tags: 'beauty,detail,easy,daily,use',
  },
  {
    id: 'health', re: /(영양제|비타민|유산균|마사지|안마|찜질|혈압|체중|다이어트|건강|홈트|스트레칭|허리|무릎)/,
    audience: '50~70대',
    pains: [
      '꾸준히 챙기기가 어려운 고민',
      '몸이 불편해도 뾰족한 방법을 모르는 고민',
      '가격 대비 효과가 의심되는 고민',
    ],
    hookSubs: ['챙기기 어려우시죠', '몸이 불편하시죠'],
    hookDirection: '불편한 몸 상태 → 편안해진 상태 비교',
    hookShot: '허리나 어깨를 주무르는 장면으로 시작해, 편하게 앉아 있는 화면으로 넘깁니다.',
    hookTts: '몸이 불편하셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '허리·어깨를 주무르며 불편해하는 장면',
      '제품 모양·크기·구성품을 펼쳐 보여주는 클로즈업',
      '몸에 대고 사용하는 장면, 동작이 천천히 보이게',
      '편안하게 쉬는 모습과 제품 단독 컷',
    ],
    tags: 'health,daily,detail,use,easy',
  },
  {
    id: 'life', re: /(가방|신발|옷|패션|지갑|우산|텀블러|물병|문구|장난감|캠핑|차량|여행|텐트|의자|침구|커튼)/,
    audience: '30~50대',
    pains: [
      '쓸모가 있을지 확신이 안 서는 고민',
      '크기·무게가 부담스러운 고민',
      '오래 쓸 수 있을지 걱정되는 고민',
    ],
    hookSubs: ['살까 말까 고민되죠', '무게가 걱정되죠'],
    hookDirection: '들고 다니기 전후 비교 + 크기·무게 감각 강조',
    hookShot: '손에 들었을 때의 크기를 보여주는 장면에서 시작해, 실제로 쓰는 장면으로 넘깁니다.',
    hookTts: '살까 말까 고민되셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '손에 들거나 어깨에 멘 모습으로 크기를 가늠하는 장면',
      '재질·마감·수납 구조를 가까이에서 보여주는 클로즈업',
      '실제로 들고 이동하거나 사용하는 장면',
      '정리된 모습과 제품 단독 컷',
    ],
    tags: 'daily,detail,use,easy,design',
  },
  {
    id: 'goods', re: /.*/,
    audience: '40~60대 여성',
    pains: [
      '후기가 제각각이라 사기 전에 망설여지는 고민',
      '집에 와서 쓸모가 없을까 걱정되는 고민',
      '크기·무게가 생각과 다를까 걱정되는 고민',
    ],
    hookSubs: ['사기 전에 보세요', '후기가 궁금하시죠'],
    hookDirection: '실제 사용 전후 비교 + 생활 속 불편한 상황',
    hookShot: '제품 없이 불편한 순간을 1초 보여주고, 제품을 쓴 뒤의 화면으로 1.5초 안에 넘깁니다.',
    hookTts: '사기 전에 고민되셨죠?',
    featureCaption: '이 부분 먼저 보세요',
    featureTts: '어떤 제품인지 먼저 보세요',
    useCaption: '실제로 써 봤어요',
    useTts: '직접 써 본 모습 그대로예요',
    needs: [
      '제품 없이 불편한 상황을 보여주는 1~2초 장면',
      '제품 겉면·크기·마감을 가까이에서 보여주는 클로즈업',
      '실제로 손에 들고 쓰는 장면',
      '정돈된 모습과 제품 단독 컷',
    ],
    tags: 'daily,detail,use,easy,open',
  },
];

function categoryOf(text) {
  const t = String(text || '');
  return CATS.find((c) => c.id !== 'goods' && c.re.test(t)) || CATS[CATS.length - 1];
}

// ── 중국어 검색어 사전(샤오홍슈·더우인) ────────────────
const SEARCH_POOL = [
  { zh: '开箱', ko: '개봉기', scene: '박스에서 꺼내 첫인상을 보여주는 장면', tags: 'open' },
  { zh: '真实测评', ko: '실제 사용 후기', scene: '며칠 써 본 뒤의 솔직한 평가 장면', tags: 'use' },
  { zh: '使用教程', ko: '사용법 안내', scene: '따라 하기만 하면 되는 사용 순서 장면', tags: 'use' },
  { zh: '效果对比', ko: '효과 비교', scene: '쓰기 전과 후를 나란히 보여주는 장면', tags: 'beforeafter' },
  { zh: '生活好物', ko: '생활 속 좋은 물건', scene: '집 안 일상에서 자연스럽게 쓰는 장면', tags: 'daily' },
  { zh: '平价好物', ko: '가성비 좋은 물건', scene: '가격대비 구성과 쓰임을 보여주는 장면', tags: 'daily' },
  { zh: '懒人神器', ko: '귀찮음을 덜어 주는 물건', scene: '손이 적게 가는 간편 사용 장면', tags: 'easy' },
  { zh: '居家必备', ko: '집에 꼭 필요한 물건', scene: '집 안 고정된 자리에서 쓰는 장면', tags: 'daily' },
  { zh: '收纳', ko: '정리·수납', scene: '쓰고 난 뒤 깔끔하게 정리되는 장면', tags: 'clean' },
  { zh: '清洁神器', ko: '청소 필수템', scene: '때·먼지가 지워지는 클로즈업', tags: 'clean' },
  { zh: '厨房好物', ko: '주방 필수템', scene: '조리대에서 바로 쓰는 장면', tags: 'kitchen' },
  { zh: '静音', ko: '저소음', scene: '조용한 방에서 켜 두는 장면', tags: 'quiet' },
  { zh: '冬季必备', ko: '겨울 필수템', scene: '추운 날씨에 쓰는 장면', tags: 'winter' },
  { zh: '颜值', ko: '디자인·겉모습', scene: '제품을 예쁘게 배치한 컷', tags: 'design' },
  { zh: '细节展示', ko: '디테일 클로즈업', scene: '마감·버튼·재질을 확대한 컷', tags: 'detail' },
  { zh: '慢动作', ko: '슬로모션', scene: '제품이 움직이는 순간을 느리게 보여주는 컷', tags: 'detail' },
  { zh: '手部护理', ko: '손 관리', scene: '손에 바르고 문지르는 클로즈업', tags: 'beauty' },
  { zh: '护肤', ko: '피부 관리', scene: '얼굴에 바르는 장면', tags: 'beauty' },
  { zh: '按摩', ko: '마사지', scene: '몸에 대고 사용하는 장면', tags: 'health' },
  { zh: '评测', ko: '제품 평가', scene: '구성과 수치를 비교하는 장면', tags: 'use' },
];

const CHECKLIST = [
  '일반 사용 불편·불만 클로즈업 영상 2개',
  '제품 구조가 보이는 클로즈업 영상 2개',
  '타깃 모델이 실제로 쓰는 장면 영상 2개',
  '손이 제품에 닿는 시연 영상 1개',
  '정리 후 만족하는 표정과 결과물 영상 2개',
  '제품 단독 누끼·단색 배경 컷 1개',
];

const CAUTIONS = [
  '과장 표현 자제: "모든 질환 완화", "완벽 정리" 같은 단정적 표현은 쓰지 않습니다.',
  '안전성 명시: "절대 안전"이 아니라 "안전 장치가 작동하는 모습"처럼 확인 가능한 장면으로 보여줍니다.',
  '초상권·저작권 확인: 모델·타사 영상을 쓸 때는 사용 허락과 출처를 먼저 확인합니다.',
];

const TIPS = [
  '자막 가독성: 한 화면에 10자 이내, 노란 글자 + 검정 테두리로 하단 중앙에 또렷하게.',
  '차분한 TTS: 톤이 튀거나 기계음 같은 목소리보다 차분하고 정확한 40대 여성 아나운서 톤으로.',
  '사용 속도: 00:07~00:11 실사용 구간은 1.0~1.2배속으로, 제품이 지나가는 동선이 눈에 보이게.',
];

/** 계획서의 효과음 말(짠·두둥·쉭·딩동…)을 앱 내장 효과음 키로 바꿉니다. */
export function sfxKeyOf(text) {
  const t = String(text || '');
  const TABLE = [
    [/딩동|알림|포인트/, 'dingdong'],
    [/짠|반짝|등장|강조/, 'jjan'],
    [/쉭|휙|스우시|전환/, 'swish'],
    [/두둥|임팩트|쿵|묵직/, 'ddoong'],
    [/팝|뽕|터지/, 'pop'],
    [/타닥|타이핑|자막.*찍/, 'tadak'],
    [/찰칵|셔터|사진/, 'shutter'],
    [/삐|비프|검열/, 'beep'],
  ];
  for (const [re, key] of TABLE) if (re.test(t)) return key;
  return '';
}

// ── 글자 도구 ───────────────────────────────────────────
const clean = (s) => String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();

/** 단어 경계로 per자 이내 줄을 만듭니다(한 단어가 너무 길면 그 단어만 자름). */
function wrapWords(words, per) {
  const out = [];
  let cur = '';
  for (const w0 of words) {
    let w = w0;
    while (w.length > per) {          // per 보다 긴 단어는 잘라서 넣습니다
      if (cur) { out.push(cur); cur = ''; }
      out.push(w.slice(0, per));
      w = w.slice(per);
    }
    if (!w) continue;
    const test = cur ? `${cur} ${w}` : w;
    if (!cur || test.length <= per) cur = test;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 자막을 '한 줄 10자 이내 · 최대 2줄'로 맞춥니다.
 *  · 앞말을 덜어 내도 해요체 끝말은 남깁니다(끝을 자르면 말투가 깨집니다).
 */
export function fitCaption(text, per = 10, maxLines = 2) {
  const src = clean(text);
  if (!src) return '';
  let words = src.split(' ');
  let lines = wrapWords(words, per);
  while (lines.length > maxLines) {
    words = words.slice(1);
    if (!words.length) return '';
    lines = wrapWords(words, per);
  }
  return lines.join('\n');
}

// ── 기본(오프라인) 기획서 ───────────────────────────────
/**
 * 상품명만으로도 1~9번 구조가 깨지지 않는 기획서를 만듭니다.
 *  · 메모·사이트 발췌가 있으면 그 문장을 특징 자리에 먼저 씁니다(사실 그대로).
 *  · 없는 성능·가격·수치는 지어내지 않습니다.
 */
export function buildOfflinePlan({ name = '', notes = '', siteText = '', target = null } = {}) {
  const beats = beatsFor(target);
  const product = clean(name);
  const cat = categoryOf(`${product} ${splitNotes(notes).join(' ')} ${String(siteText).slice(0, 400)}`);
  const facts = collectProductFacts({ name: product, notes, siteText });
  const notePain = facts.pains[0];
  const pains = [notePain || cat.pains[0], cat.pains[1], cat.pains[2]].map((p) => clean(p).replace(/[.]$/, ''));
  const feature = facts.features[0] || '';
  const numberLine = facts.numbers[0] || '';
  const featureCaption = feature ? fitCaption(feature) : cat.featureCaption;
  const featureTts = feature ? toHaeyo(feature) : cat.featureTts;
  const useCaption = numberLine ? fitCaption(numberLine) : cat.useCaption;

  const hooks = {
    direction: cat.hookDirection,
    shot: cat.hookShot,
    sub1: fitCaption(cat.hookSubs[0]),
    sub2: fitCaption(cat.hookSubs[1]),
  };

  const clipTags = ['[고민 후킹]', '[제품 특징]', '[실제 사용 시연]', '[마무리 및 만족 장면]'];
  const clipEffects = [
    '문제 상황을 먼저 보여 주고 제품 등장의 대비를 키웁니다',
    '크기·질감·마감으로 신뢰감을 만듭니다',
    '누구나 쉽게 쓸 수 있다는 점을 직관적으로 전달합니다',
    '사용 후의 깔끔함과 만족감으로 구매 의심을 풉니다',
  ];
  const clipFinds = [
    '제품 없이 불편한 상황만 1~2초 보여 주는 컷',
    '질감·크기·버튼·마감을 1~2초 클로즈업으로',
    '손이 제품에 닿는 동작이 끊기지 않는 컷',
    '정돈된 결과물과 제품 단독 컷',
  ];
  const clipNeeds = cat.needs.map((n) => (product ? n.replace(/\{name\}/g, product) : n));
  const clips = beats.map((b, i) => ({
    tag: clipTags[i],
    label: clipTags[i].replace(/[\[\]]/g, ''),
    need: clipNeeds[i],
    find: clipFinds[i],
    len: `${b.dur}초`,
    at: b.at,
    effect: clipEffects[i],
  }));

  const searches = pickSearches(cat.tags);
  const tipList = feature || numberLine ? TIPS.slice() : TIPS.slice();

  const timeline = beats.map((b, i) => {
    const caption = i === 0 ? fitCaption(cat.hookSubs[0]) : i === 1 ? featureCaption : i === 2 ? useCaption : fitCaption('본문에서 확인하세요');
    const tts = i === 0 ? cat.hookTts : i === 1 ? featureTts : i === 2 ? cat.useTts : '자세한 후기는 본문에 있어요';
    const fx = ['줌인으로 시선 집중', '크로스 줌 전환 + 반짝 효과음', '1.0~1.2배속 실사용 + 플래시 전환', '디졸브 마무리 + CTA 자막'][i];
    return {
      from: String(b.at.split('~')[0] || '').replace(/^00:0?/, ''),
      to: String(b.at.split('~')[1] || '').replace(/^00:0?/, ''),
      at: b.at,
      label: b.label,
      clip: clipTags[i],
      scene: clipFinds[i],
      sub: caption,
      tts: toHaeyo(tts),
      sfx: { ddoong: '두둥(임팩트)', jjan: '짠(등장·강조)', swish: '쉭(화면 전환)', dingdong: '딩동(알림·포인트)' }[b.sfx],
      sfxKey: b.sfx,
      fx,
      motion: b.motion,
      transition: b.transition,
      dur: b.dur,
    };
  });

  const order = [
    `① ${beats[0].at} 고민 후킹 — ${clipTags[0]} 장면으로 불편함을 먼저 보여줍니다`,
    `② ${beats[1].at} 제품 특징 — ${clipTags[1]} 클로즈업으로 신뢰를 만듭니다`,
    `③ ${beats[2].at} 실제 사용 — ${clipTags[2]} 1.0~1.2배속으로 손 동작을 보여줍니다`,
    `④ ${beats[3].at} 마무리 — ${clipTags[3]} 정돈된 결과와 본문 CTA로 닫습니다`,
  ];

  return {
    version: 1,
    name: product || '이번 쇼핑 숏폼',
    audience: cat.audience,
    pains,
    chosen: 0,
    reason: `${cat.audience}은 기능 설명보다 '내가 써도 괜찮을까'를 먼저 확인합니다. 그래서 첫 3초는 가장 먼저 떠오르는 이 고민으로 시작합니다 — ${pains[0]}.`,
    hook: hooks,
    clips,
    searches,
    timeline,
    order,
    tips: tipList,
    checklist: CHECKLIST.slice(),
    cautions: CAUTIONS.slice(),
    via: 'offline',
    target: Math.round(beats.reduce((a, b) => a + b.dur, 0) * 10) / 10,
    factsUsed: facts.features.slice(0, 3),
  };
}

function pickSearches(tags) {
  const want = String(tags || '').split(',').map((s) => s.trim()).filter(Boolean);
  const picked = [];
  for (const t of want) {
    const hit = SEARCH_POOL.find((s) => s.tags.split(',').includes(t) && !picked.includes(s));
    if (hit) picked.push(hit);
  }
  for (const s of SEARCH_POOL) {
    if (picked.length >= 8) break;
    if (!picked.includes(s)) picked.push(s);
  }
  return picked.slice(0, 8);
}

// ── Gemini 기획서 ──────────────────────────────────────
export function buildPlanPrompt({ name = '', notes = '', siteText = '', base, target = null } = {}) {
  const beats4 = beatsFor(target || (base && base.target));
  const totalSec = Math.round(beats4.reduce((a, b) => a + b.dur, 0) * 10) / 10;
  const beats = beats4.map((b) => `${b.at} ${b.label}`).join(' / ');
  const durs = beats4.map((b) => `${b.dur}초`).join('/');
  return `당신은 한국 쇼핑 숏폼(${totalSec}초 세로 릴스) 기획자입니다. 아래 제품으로 예나님의 1~9번 쇼핑 숏폼 기획서를 만드세요.

[제품명] ${name || '(없음)'}
[제품 메모 — 사실로 인정]
${String(notes || '').slice(0, 1200) || '(없음)'}
[사이트 발췌 — 사실로 인정]
${String(siteText || '').slice(0, 1800) || '(없음)'}
[기본 틀(참고용, 문장은 제품에 맞게 새로 쓰세요)]
${JSON.stringify({ audience: base.audience, pains: base.pains, hook: base.hook, searches: base.searches.map((s) => s.zh) }).slice(0, 1400)}

규칙
1. 타깃은 따로 지정이 없으면 40~60대 여성(또는 이 제품의 핵심 구매층). 감정·생활 장면 중심으로 씁니다.
2. 자막은 한 줄 10자 이내, 최대 2줄(\n). TTS 대사는 차분한 아나운서 톤의 해요체 존댓말, 18자 이내(3~4초 구간에 맞게). 반말·설명체·이모지·해시태그 금지.
3. 메모·발췌에 없는 성능·수치·가격·순위는 절대 지어내지 않습니다. 화면에 보여 줄 장면만 구체적으로 씁니다.
4. ${totalSec}초 타임라인은 4구간 고정입니다: ${beats} (${durs}).
5. 중국어 검색어는 샤오홍슈·더우인에서 실제로 쓰는 말로 8개, 한국어 뜻과 탐색할 장면을 함께 적습니다.
6. 출력은 JSON 하나만. 아래 키를 모두 채우세요.
{"audience":"...","pains":["...","...","..."],"chosen":0,"reason":"...",
"hook":{"direction":"...","shot":"...","sub1":"...","sub2":"..."},
"clips":[{"tag":"[고민 후킹]","need":"...","find":"...","len":"3초","at":"00:00~00:03","effect":"..."}, ...4개],
"searches":[{"zh":"...","ko":"...","scene":"..."}, ...8개],
"timeline":[{"label":"고민 후킹","clip":"...","scene":"...","sub":"...","tts":"...","sfx":"...","fx":"..."}, ...4개],
"order":["...","...","...","..."],"tips":["...","...","..."],
"checklist":["...","...","...","...","...","..."],"cautions":["...","...","..."]}`;
}

function stripFence(s) {
  const t = String(s || '').trim();
  const f = t.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  return f ? f[1].trim() : t;
}

function asArray(v, n = 0) {
  const a = Array.isArray(v) ? v : (v == null ? [] : [v]);
  const out = a.map((x) => clean(typeof x === 'string' ? x : (x && (x.text || x.line || '')) || '')).filter(Boolean);
  while (out.length < n) out.push('');
  return n ? out.slice(0, n) : out;
}

/**
 * Gemini 응답(JSON)을 기본 틀과 합칩니다.
 *  · AI가 채운 값이 비었거나 말투·길이 규칙을 못 지키면 기본 틀 값을 그대로 씁니다.
 *  · 모든 자막은 10자 이내 2줄, TTS는 해요체로 다시 다듬습니다.
 */
export function mergePlan(raw, base) {
  let obj = null;
  const body = stripFence(raw);
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { obj = JSON.parse(body.slice(a, b + 1).replace(/,\s*([}\]])/g, '$1')); } catch (e) { obj = null; }
  }
  if (!obj || typeof obj !== 'object') return { ...base, via: 'offline' };

  const plan = { ...base, via: 'gemini' };
  plan.audience = clean(obj.audience) || base.audience;
  const pains = asArray(obj.pains, 3);
  plan.pains = base.pains.map((p, i) => pains[i] || p);
  const chosen = Number(obj.chosen);
  plan.chosen = Number.isInteger(chosen) && chosen >= 0 && chosen < 3 ? chosen : base.chosen;
  plan.reason = clean(obj.reason) || base.reason;

  const h = obj.hook && typeof obj.hook === 'object' ? obj.hook : {};
  plan.hook = {
    direction: clean(h.direction) || base.hook.direction,
    shot: clean(h.shot) || base.hook.shot,
    sub1: fitCaption(toHaeyo(h.sub1 || '')) || base.hook.sub1,
    sub2: fitCaption(toHaeyo(h.sub2 || '')) || base.hook.sub2,
  };

  const clips = Array.isArray(obj.clips) ? obj.clips : [];
  plan.clips = base.clips.map((c, i) => {
    const g = clips[i] && typeof clips[i] === 'object' ? clips[i] : {};
    return {
      ...c,
      tag: c.tag,
      need: clean(g.need) || c.need,
      find: clean(g.find) || c.find,
      len: c.len,
      at: c.at,
      effect: clean(g.effect) || c.effect,
    };
  });

  const searches = Array.isArray(obj.searches) ? obj.searches : [];
  const sOut = [];
  for (const s of searches) {
    if (!s || typeof s !== 'object') continue;
    const zh = clean(s.zh || s.zhuyin || s.word);
    if (!zh) continue;
    sOut.push({ zh, ko: clean(s.ko) || '', scene: clean(s.scene) || '' });
    if (sOut.length >= 8) break;
  }
  plan.searches = sOut.length >= 6 ? sOut : base.searches;

  const tl = Array.isArray(obj.timeline) ? obj.timeline : [];
  plan.timeline = base.timeline.map((t, i) => {
    const g = tl[i] && typeof tl[i] === 'object' ? tl[i] : {};
    const sub = fitCaption(toHaeyo(clean(g.sub || ''))) || t.sub;
    const tts = toHaeyo(clean(g.tts || '') || '') || t.tts;
    return {
      ...t,
      clip: clean(g.clip) || t.clip,
      scene: clean(g.scene) || t.scene,
      sub,
      tts,
      sfx: clean(g.sfx) || t.sfx,
      sfxKey: sfxKeyOf(g.sfx) || t.sfxKey,
      fx: clean(g.fx) || t.fx,
    };
  });

  const order = asArray(obj.order, 4);
  if (order.filter(Boolean).length >= 2) plan.order = order.map((l, i) => l || base.order[i]);
  const tips = asArray(obj.tips, 3);
  if (tips.filter(Boolean).length >= 2) plan.tips = tips.map((l, i) => l || base.tips[i]);
  const check = asArray(obj.checklist, 6);
  if (check.filter(Boolean).length >= 4) plan.checklist = check.map((l, i) => l || base.checklist[i]);
  const caut = asArray(obj.cautions, 3);
  if (caut.filter(Boolean).length >= 2) plan.cautions = caut.map((l, i) => l || base.cautions[i]);
  return plan;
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
 * 쇼핑 숏폼 기획서를 만듭니다(키가 없으면 기본 틀).
 * @returns {{plan:object, via:string, notice:string}}
 */
export async function generateShoppingPlan({ name = '', notes = '', siteText = '', target = null, onStatus = () => {} } = {}) {
  const base = buildOfflinePlan({ name, notes, siteText, target });
  const s = loadAiSettings();
  if (!s.apiKey) {
    return {
      plan: base,
      via: 'offline',
      notice: 'Gemini 키(5번 AI 세팅)를 넣으면 제품에 맞춘 문장까지 채웁니다. 지금은 기본 쇼핑 기획 틀로 만들었어요.',
    };
  }
  try {
    onStatus('Gemini가 쇼핑 숏폼 기획서를 쓰는 중…');
    const model = await resolveTextModel(s.apiKey);
    if (!model) throw new Error('쓸 수 있는 Gemini 모델이 없습니다.');
    const raw = await askGeminiText({
      apiKey: s.apiKey,
      model,
      prompt: buildPlanPrompt({ name, notes, siteText, base, target }),
      temperature: 0.7,
      maxOutputTokens: 2600,
    });
    const plan = mergePlan(raw, base);
    return {
      plan,
      via: plan.via,
      notice: plan.via === 'gemini'
        ? 'Gemini가 제품에 맞게 쓴 기획서입니다. 사실과 다른 문장은 1번 탭에서 고칠 수 있어요.'
        : 'Gemini 응답을 해석하지 못해 기본 쇼핑 기획 틀로 만들었어요.',
    };
  } catch (e) {
    return {
      plan: base,
      via: 'offline',
      notice: `AI 기획서를 받지 못해 기본 쇼핑 기획 틀로 만들었어요(${e.message || e}).`,
    };
  }
}

// ── 기획서 → 글 (복사용 Plaintext) ────────────────────
/** 클립 제목 — 태그([고민 후킹])와 라벨이 겹치면 한 번만 씁니다. */
export function clipTitle(c) {
  if (!c) return '';
  const tag = clean(c.tag);
  const inner = tag.replace(/[[\]]/g, '');
  const label = clean(c.label);
  if (!label || label === tag || label === inner) return tag || label;
  return `${tag} ${label}`.trim();
}
/** 기획서 타임라인의 실제 총 초수(15초 고정이 아님). */
export function planSeconds(plan) {
  const list = (plan && plan.timeline) || [];
  const sum = list.reduce((a, t) => a + (Number(t.dur) || 0), 0);
  return Math.round(sum || Number(plan && plan.target) || 15);
}

export function planToText(plan) {
  if (!plan) return '';
  const L = [];
  const pain = plan.pains || [];
  L.push(`[쇼핑 숏폼 기획서] ${plan.name} · ${planSeconds(plan)}초 세로 릴스`);
  L.push(`타깃: ${plan.audience}`);
  L.push('');
  L.push('1. 타깃 고객의 핵심 구매 고민 3가지');
  ['①', '②', '③'].forEach((m, i) => { if (pain[i]) L.push(`  ${m} ${pain[i]}`); });
  L.push(`  선정 고민: ${['①', '②', '③'][plan.chosen || 0]} ${pain[plan.chosen || 0] || ''}`);
  L.push(`  선정 이유: ${plan.reason || ''}`);
  L.push('');
  L.push('2. 이번 영상의 핵심 후킹 및 추천 자막 2개');
  L.push(`  후킹 방향: ${plan.hook.direction}`);
  L.push(`  영상 구도: ${plan.hook.shot}`);
  L.push(`  추천 후킹 자막 1: ${String(plan.hook.sub1).replace(/\n/g, ' / ')}`);
  L.push(`  추천 후킹 자막 2: ${String(plan.hook.sub2).replace(/\n/g, ' / ')}`);
  L.push('');
  L.push('3. 확보해야 할 핵심 영상 클립 4가지');
  (plan.clips || []).forEach((c, i) => {
    L.push(`  클립 ${i + 1}. ${clipTitle(c)}`);
    L.push(`    - 필요한 영상: ${c.need}`);
    L.push(`    - 찾아야 할 장면: ${c.find}`);
    L.push(`    - 추천 길이: ${c.len}`);
    L.push(`    - 사용 위치: ${c.at}`);
    L.push(`    - 효과: ${c.effect}`);
  });
  L.push('');
  L.push('4. 샤오홍슈·더우인 중국어 검색어 8개');
  (plan.searches || []).forEach((s, i) => {
    L.push(`  ${i + 1}. ${s.zh} (${s.ko}) → ${s.scene}`);
  });
  L.push('');
  L.push(`5. 구매전환을 위한 ${planSeconds(plan)}초 편집 타임라인`);
  (plan.timeline || []).forEach((t) => {
    L.push(`  ${t.at} — ${t.label}`);
    L.push(`    - 사용 영상: ${t.clip}`);
    L.push(`    - 추천 장면 연결: ${t.scene}`);
    L.push(`    - 추천 자막: ${String(t.sub).replace(/\n/g, ' / ')}`);
    L.push(`    - TTS 대사: "${t.tts}"`);
    L.push(`    - 효과음: ${t.sfx}`);
    L.push(`    - 기본 편집 효과: ${t.fx}`);
  });
  L.push('');
  L.push('6. 한눈에 보는 최종 편집 순서');
  (plan.order || []).forEach((o) => L.push(`  ${o}`));
  L.push('');
  L.push('7. 타깃 맞춤 편집 팁 3가지');
  (plan.tips || []).forEach((t, i) => L.push(`  ${i + 1}. ${t}`));
  L.push('');
  L.push('8. 실제 다운로드 소스 체크리스트');
  (plan.checklist || []).forEach((c) => L.push(`  [ ] ${c}`));
  L.push('');
  L.push('9. 광고 표현 및 비포애프터 주의사항');
  (plan.cautions || []).forEach((c) => L.push(`  · ${c}`));
  return L.join('\n');
}

// ── 타임라인 반영 ─────────────────────────────────────
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** 클립 수를 4구간 비율대로 나눕니다(구간마다 최소 1개). */
export function allocateGroups(n, durs) {
  const total = durs.reduce((a, b) => a + b, 0);
  const ideal = durs.map((d) => (n * d) / total);
  const counts = durs.map(() => 1);
  let left = n - durs.length;
  while (left > 0) {
    let best = 0;
    let bestGap = -Infinity;
    ideal.forEach((v, i) => {
      const gap = v - counts[i];
      if (gap > bestGap) { bestGap = gap; best = i; }
    });
    counts[best] += 1;
    left -= 1;
  }
  return counts;
}

/**
 * 한 클립의 '보이는 길이'를 target 초로 맞춥니다.
 *  · 사진 = 표시 길이.
 *  · 영상 = 원본에서 target×속도 만큼의 창을 골라 자릅니다(전체를 4배속으로 눌러 담지 않음).
 *    창이 모자라면 속도를 올리고, 남으면 1.0배속 그대로 둡니다.
 */
function setClipLen(c, target) {
  if (!c) return;
  const want = Math.max(0.2, Number(target) || 0.2);
  if (c.kind === 'image') {
    c.duration = r2(want);
    c.trimIn = 0;
    c.trimOut = c.duration;
    return;
  }
  const speed0 = Math.max(0.5, Math.min(2, Number(c.speed) || 1));
  const src = Number(c.srcDuration) || (clipDur(c) * speed0);
  if (!src || src < 0.25) return;
  let span = want * speed0;
  let speed = speed0;
  if (span > src) {                       // 원본이 target 보다 짧으면 속도를 올려 채웁니다
    speed = Math.min(4, Math.max(0.5, src / want));
    span = Math.min(src, want * speed);
  }
  span = Math.max(0.2, Math.min(src, span));
  // 창 시작점 — 복제 컷은 다른 대목이 보이게 조금씩 옮깁니다.
  const room = Math.max(0, src - span);
  let tin = Math.max(0, Number(c.trimIn) || 0);
  if (c.dup) {
    const k = Number(c.winIndex) || 0;
    tin = room > 0.2 ? (k * (span || 1)) % (room + 0.001) : 0;
    if (tin > room) tin = 0;
  }
  if (tin > room) tin = room;
  c.speed = Math.round(speed * 1000) / 1000;
  c.trimIn = Math.round(tin * 1000) / 1000;
  c.trimOut = Math.round(Math.min(src, tin + span) * 1000) / 1000;
}

/**
 * 구간(비트) 안 클립들의 합이 정확히 dur 초가 되게 맞춥니다.
 *  · 클립끼리 원래 길이 비율은 유지하고(같은 배율), 남는 오차만 마지막 클립에서 흡수합니다.
 *  · 그래서 한 구간 안에서 어떤 컷만 유난히 느려지거나 빨라지지 않습니다.
 */
function fitGroup(group, dur) {
  const raws = group.map((c) => Math.max(0.2, clipDur(c)));
  const sum = raws.reduce((a, b) => a + b, 0) || 1;
  const k = dur / sum;                       // 길이 배율(1보다 크면 전체를 조금 느리게)
  group.forEach((c, i) => setClipLen(c, raws[i] * k));
  for (let pass = 0; pass < 3; pass++) {
    const got = group.reduce((a, c) => a + clipDur(c), 0);
    const diff = r2(dur - got);
    if (Math.abs(diff) < 0.03) break;
    // 사진이 있으면 사진 길이로, 없으면 마지막 영상 속도로 흡수
    const imgs = group.filter((c) => c.kind === 'image');
    if (imgs.length) {
      const c = imgs[imgs.length - 1];
      const nd = Math.max(0.4, (Number(c.duration) || 1) + diff);
      c.duration = r2(nd);
      c.trimOut = c.duration;
      continue;
    }
    const c = group[group.length - 1];
    const span = Math.max(0.2, (Number(c.trimOut) || 0) - (Number(c.trimIn) || 0));
    const want = Math.max(0.3, clipDur(c) + diff);
    c.speed = Math.round(Math.max(0.2, Math.min(4, span / want)) * 1000) / 1000;
  }
}

/** 4구간에 클립을 다시 앉힙니다. 4개보다 적으면 복제해 채웁니다. */
export function retimeClipsToBeats(beats = SHOP_BEATS) {
  const p = state.project;
  if (!p) return [];
  const clips = (p.clips || []).filter(Boolean);
  if (!clips.length) return [];
  const durs = beats.map((b) => Math.max(0.8, Number(b.dur) || 3));
  const pool = clips.slice();
  if (pool.length < beats.length) {
    let i = 0;
    while (pool.length < beats.length) {
      const src = clips[i % clips.length];
      const cp = JSON.parse(JSON.stringify(src));
      cp.id = uid('clip');
      cp.dup = true;
      cp.splitCont = true;
      cp.winIndex = i + 1;
      cp.trimIn = 0;
      cp.transition = 'cut';
      pool.push(cp);
      i += 1;
    }
  }
  const counts = allocateGroups(pool.length, durs);
  const out = [];
  let k = 0;
  beats.forEach((b, bi) => {
    const group = pool.slice(k, k + counts[bi]);
    k += counts[bi];
    fitGroup(group, durs[bi]);
    group.forEach((c, gi) => {
      // 한 장면을 이어 자른 컷(splitCont·복제)은 페이드를 넣지 않습니다 — 재생 깜빡임 방지(v15e).
      const cont = gi > 0 || c.splitCont || c.dup;
      c.transition = gi === 0
        ? (bi === 0 ? 'cut' : (cont ? 'cut' : (b.transition || 'fade')))
        : (c.splitCont || c.dup ? 'cut' : 'fade');
      if (c.kind === 'image') {
        c.motion = gi === 0 ? (b.motion || 'zoomIn') : (bi === 1 ? 'panLR' : 'zoomIn');
        c.motionSet = true;
      }
      out.push(c);
    });
  });
  p.clips = out;
  return out;
}

/** 자막·제목 스타일 — 노란 글자 + 검정 테두리(쇼핑 기본), 하단 중앙 */
export function applyShopStyle() {
  const p = state.project;
  if (!p || !p.texts) return;
  const shop = presetById('shop');
  const sub = p.texts.subtitle;
  if (shop) {
    sub.color = shop.style.color;
    sub.bg = { ...sub.bg, ...shop.style.bg };
    sub.stroke = { ...sub.stroke, ...shop.style.stroke };
    sub.shadow = { ...sub.shadow, ...shop.style.shadow };
  }
  sub.size = 58;
  sub.weight = 800;
  sub.x = 540;
  sub.y = 1450;
  sub.anim = 'pop';
  const title = p.texts.title;
  const ref = presetById('ref');
  if (ref) {
    title.color = ref.style.color;
    title.bg = { ...title.bg, ...ref.style.bg };
    title.stroke = { ...title.stroke, ...ref.style.stroke };
    title.shadow = { ...title.shadow, ...ref.style.shadow };
  }
  title.size = 64;
  title.x = 540;
  title.y = 190;
  title.anim = 'rise';
  // 자막 위치는 모든 구간에 같이 적용(한 곳만 어긋나지 않게)
  for (const s of p.segments || []) {
    s.pos = s.pos || {};
    s.pos.subtitle = { x: 540, y: 1450 };
    s.pos.title = { x: 540, y: 190 };
  }
  p.posLink = true;
}

/**
 * 기획서 → 프로젝트(타임라인·자막·나레이션 대본·효과음·모션).
 * @returns {{seconds:number, clips:number, segments:number, sfx:number, beats:number}}
 */
/** 상단 제목(썸네일) — 기획서의 2개 후킹 자막을 2줄로 올립니다(제품명 한 줄 금지). */
function shopTitleOf(plan) {
  const h = (plan && plan.hook) || {};
  const a = clean(h.sub1 || '');
  const b = clean(h.sub2 || '');
  if (a && b && a !== b) return `${a}\n${b}`;
  if (a) return a;
  return clean(plan && plan.name).slice(0, 18);
}
export function applyPlanToProject(plan, { ad = true, target = null } = {}) {
  const p = state.project;
  if (!p || !plan) return null;
  const want = Math.max(2, Number(target) || Number(p.fitTarget) || 0);
  let beats = (plan.timeline && plan.timeline.length >= 4
    ? plan.timeline
    : buildOfflinePlan({ name: plan.name, target: want || null }).timeline)
    .slice(0, 4)
    .map((t, i) => ({ ...SHOP_BEATS[i], ...t, dur: Number(t.dur) || SHOP_BEATS[i].dur }));
  // 목표 총 길이(예: 20초)가 정해져 있으면 4구간을 그 초수에 맞춰 비율로 늘립니다 — 15초로 고정하지 않습니다. (v19)
  const srcSum = beats.reduce((a, b) => a + b.dur, 0);
  if (want && Math.abs(srcSum - want) > 0.05 && srcSum > 0) {
    let acc = 0;
    beats = beats.map((b, i) => {
      const last = i === beats.length - 1;
      const dur = last ? Math.round((want - acc) * 10) / 10 : Math.round(b.dur * (want / srcSum) * 10) / 10;
      acc = Math.round((acc + dur) * 10) / 10;
      return { ...b, dur };
    });
    p.fitTarget = Math.round(want * 10) / 10;
  }

  const clips = retimeClipsToBeats(beats);
  if (!clips.length) return null;

  let t = 0;
  const segs = beats.map((b, i) => {
    const start = r2(t);
    const end = r2(t + b.dur);
    t = end;
    const caption = fitCaption(toHaeyo(clean(b.sub))) || fitCaption(i === 0 ? plan.hook.sub1 : '');
    const tts = toHaeyo(clean(b.tts || ''));
    return {
      id: uid('seg'),
      start,
      end,
      title: i === 0 ? shopTitleOf(plan) : '',
      badge: '',
      subtitle: caption,
      // 자막(10자)과 TTS 대사가 다르면 나레이션 대본을 따로 둡니다(비우면 자막을 그대로 읽음)
      narr: tts && tts.replace(/\s/g, '') !== caption.replace(/\s/g, '') ? tts : '',
      pos: {},
    };
  });
  p.segments = segs;

  // 효과음 — 구간 시작마다 하나(겹치지 않게)
  p.audio.sfx = [];
  beats.forEach((b, i) => {
    const key = b.sfxKey || SHOP_BEATS[i].sfx;
    if (!key) return;
    p.audio.sfx.push({
      id: uid('sfx'),
      key,
      t: Math.max(0.02, r2(segs[i].start + 0.03)),
      volume: i === 0 ? 85 : 65,
    });
  });
  p.audio.sfx.sort((a, b) => a.t - b.t);

  applyShopStyle();
  if (ad && p.ad) p.ad.on = true;
  p.shopPlan = plan;
  // 구간이 통째로 새로 만들어졌으니, 옛 구간에 묶인 음성과 자동 전체 나레이션 트랙은 함께 정리합니다.
  //  (자막은 새 기획서인데 나레이션만 옛 대본으로 남는 어긋남 방지)
  if (p.audio && p.audio.narration && (p.audio.narration.auto || /^나레이션 전체/.test(String(p.audio.narration.name || '')))) {
    p.audio.narration = null;
  }
  syncNarrationToSegments({ prune: true });
  mixDirty();
  persist();
  return {
    seconds: r2(t),
    clips: p.clips.length,
    segments: segs.length,
    sfx: p.audio.sfx.length,
    beats: segs.map((s) => `${s.start.toFixed(1)}~${s.end.toFixed(1)}`),
    slow: p.clips.filter((c) => Number(c.speed) > 0 && Number(c.speed) < 0.8).length,
  };
}

/** 타임라인을 기획서 4구간으로 되돌릴 수 있는지(검증·안내용) */
export function planSummaryOf(project = state.project) {
  const p = project;
  if (!p) return null;
  const segs = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  const total = p.clips.reduce((a, c) => a + clipDur(c), 0);
  return {
    total: r2(total),
    segments: segs.map((s) => ({ start: s.start, end: s.end, sub: s.subtitle || '', narr: s.narr || '' })),
    captionsOk: segs.every((s) => String(s.subtitle || '').split('\n').every((l) => l.length <= 10)),
    politeOk: segs.every((s) => !/[다]$/.test(String(s.narr || s.subtitle || '').replace(/\n/g, '').trim())),
  };
}
