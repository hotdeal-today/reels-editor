// panels/clips.js — 탭1: 컷 편집
import { $, $$, clamp, emit, fmtSec, escapeHtml, uid } from '../util.js';
import { state, getAsset, clipDur, clipStart, totalDuration, persist, ensureSegments, mixDirty, mosaicOf, kfOf, KF_DEFAULT, clipIsContain, fitTargetNow, setFitTarget } from '../state.js';
import { importMediaFile } from '../media.js';
import { seek, requestRender, play } from '../player.js';
import { forgetAsset, isAssetUsed } from '../assets.js';
import { setMosaicGuide, getMosaicGuide } from '../render.js';
import { applyDesignSet } from '../ai.js';
import { syncNarrationToSegments, buildNarration, narrationReport, tightSegments } from '../narration.js';
import { generateProductCopy, SITE_BLOCKED_NOTICE } from '../productcopy.js';
import { applyCaptions, relayoutSegmentsToCuts } from '../productreel.js';
import { generateShoppingPlan, applyPlanToProject, planToText, buildOfflinePlan, clipTitle, SHOP_BEATS, planSeconds } from '../shopplan.js';
import { loadAiSettings } from '../gemini.js';
import { toChineseKeyword, similarLinks } from '../similar.js';
import { splitAtPlayhead } from '../splitter.js';
import { moveClipOrder, moveClipTo } from '../ripple.js';
import { autoSplitLongClips, longClipCount, AUTO_CUT } from '../autocut.js';
import { analyzeProjectScenes, applySceneCut, repick, toggleCut, swapPick, sceneSummary, STORY_BEATS } from '../scenecut.js';
import {
  MOTIONS, MOTION_SHORT, TRANSITIONS, GRADES, TEXT_ANIMS,
  autoAssignMotions, transitionDur, textAnimOf,
} from '../fx.js';

let pane = null;
let listEl = null;
let detailEl = null;
let picker = null;
let replacePicker = null;
let replaceIndex = -1;
let mosaicTarget = 'global'; // 'global' | 'clip'
let kfSide = 'a';           // 'a' = ◆ 시작, 'b' = ◆ 끝

// ◆ 키프레임 원클릭 프리셋 — 확대 125%면 이동 여백이 생겨 빈 곳이 보이지 않습니다.
const KF_PRESETS = {
  lr: { label: '← 왼쪽→오른쪽 훑기', a: { zoom: 125, x: -12, y: 0 }, b: { zoom: 125, x: 12, y: 0 } },
  rl: { label: '→ 오른쪽→왼쪽 훑기', a: { zoom: 125, x: 12, y: 0 }, b: { zoom: 125, x: -12, y: 0 } },
  tb: { label: '↓ 위→아래 훑기', a: { zoom: 125, x: 0, y: -12 }, b: { zoom: 125, x: 0, y: 12 } },
  bt: { label: '↑ 아래→위 훑기', a: { zoom: 125, x: 0, y: 12 }, b: { zoom: 125, x: 0, y: -12 } },
  zin: { label: '🔍 천천히 확대', a: { zoom: 100, x: 0, y: 0 }, b: { zoom: 125, x: 0, y: 0 } },
  zout: { label: '🔎 천천히 축소', a: { zoom: 125, x: 0, y: 0 }, b: { zoom: 100, x: 0, y: 0 } },
};

export function initClipsPanel(el) {
  pane = el;
  pane.innerHTML = `
    <div class="drop-zone" id="dropZone">
      <b>사진 · 영상 불러오기</b>
      여기로 끌어다 놓거나 클릭하세요<br>
      <span style="font-size:10px;color:#66707f">JPG · PNG · WEBP · MP4 · MOV · WEBM</span>
    </div>
    <input id="clipPicker" type="file" accept="image/*,video/*" multiple hidden>
    <input id="clipReplacePicker" type="file" accept="image/*,video/*" hidden>

    <div class="sec" style="margin-top:14px">
      <div class="sec-head">🎬 여러 영상 짜집기 <span class="count">AI 장면 분할 · 중복 없이 선택</span><span class="grow"></span>
        <button class="btn tiny ghost" id="scTgl" type="button">접기</button>
      </div>
      <div class="card scene-card" id="scCard">
        <div class="sec-note" style="margin:0 0 7px">
          영상을 <b>여러 개</b> 올린 뒤 <b>①</b>을 누르면, 각 영상을 장면(1.5~3.4초)으로 쪼개
          <b>제품·고민에 맞는 컷만 중복 없이</b> 골라 <b>목표 초수</b>대로 타임라인에 담고 컷마다 대사를 넣습니다.
          제품명·메모는 아래 <b>🧾 제품 정보</b> 칸을 그대로 씁니다(비어 있으면 올린 장면만으로 고릅니다).
          <b>①을 누르면 지금 타임라인이 고른 장면으로 새로 채워집니다</b>(원본 파일은 프로젝트에 그대로 남습니다).
        </div>
        <div class="sc-brief" id="scBrief"></div>
        <div class="seg-btns" id="scTargets">
          <button type="button" data-sct="15">15초</button>
          <button type="button" data-sct="20">20초</button>
          <button type="button" data-sct="25">25초</button>
          <button type="button" data-sct="30">30초</button>
        </div>
        <div class="row" style="gap:6px;margin-top:6px">
          <button class="btn primary grow" id="scAnalyze" type="button">① 장면 쪼개서 분석</button>
        </div>
        <div class="row" style="gap:6px;margin-top:6px">
          <button class="btn grow" id="scApply" type="button" disabled>② 고른 컷으로 다시 담기</button>
        </div>
        <label class="switch" style="margin-top:7px"><input type="checkbox" id="scTts" checked> 담을 때 나레이션(TTS)까지 자막과 1:1로</label>
        <div class="ai-status hidden" id="scStatus"></div>
        <div class="sc-summary hidden" id="scSummary"></div>
        <div class="scene-groups" id="scCards"></div>
      </div>
    </div>

    <div class="sec" style="margin-top:14px">
      <div class="sec-head">🔎 비슷한 영상 찾기 <span class="count">상품명 → 중국어 → 4개 플랫폼</span></div>
      <div class="card sim-card">
        <div class="row" style="margin:0 0 6px">
          <label>상품명</label>
          <input id="simKo" class="grow" type="text" placeholder="예: 회전식 사과 깎기" autocomplete="off">
          <button class="btn sm primary" id="simGo" type="button">중국어로</button>
        </div>
        <div class="row" style="margin:0 0 6px">
          <label>중국어</label>
          <input id="simZh" class="grow" type="text" placeholder="변환하면 여기에 나옵니다 (직접 고쳐도 됩니다)" spellcheck="false" autocomplete="off">
          <button class="btn sm ghost" id="simCopy" type="button">복사</button>
        </div>
        <div class="sim-links">
          <a class="sim-link" data-sim="xhs" target="_blank" rel="noopener" href="#">📕 샤오홍수</a>
          <a class="sim-link" data-sim="douyin" target="_blank" rel="noopener" href="#">🎵 도우인</a>
          <a class="sim-link" data-sim="yt" target="_blank" rel="noopener" href="#">▶ 유튜브</a>
          <a class="sim-link" data-sim="ig" target="_blank" rel="noopener" href="#">📸 인스타</a>
        </div>
        <div class="sec-note" style="margin:7px 0 0">
          상품명을 넣고 <b>중국어로</b>를 누르면 숏폼 검색용 중국어로 바꿉니다.
          <b>샤오홍수·도우인</b>은 그 중국어로, <b>유튜브·인스타</b>는 한국어 상품명으로 바로 검색합니다.
          버튼을 누르면 <b>검색어가 복사되고 새 창</b>이 열리니, 마음에 드는 영상을 찾아 내려받아 <b>1번 컷</b>으로 올리세요.
        </div>
        <div class="ai-status hidden" id="simStatus"></div>
      </div>
    </div>

    <div class="sec" style="margin-top:14px">
      <div class="sec-head">🧾 제품 정보로 자막 만들기 <span class="count">고민 → 해결 → 디테일 → CTA</span><span class="grow"></span>
        <button class="btn tiny ghost" id="prodTgl" type="button">접기</button>
      </div>
      <div class="card prod-card" id="prodCard">
        <div class="row">
          <label>제품명</label>
          <input id="prodName" class="grow" type="text" placeholder="예: 바툼 온풍기" autocomplete="off">
        </div>
        <div class="row">
          <label>사이트/블로그</label>
          <input id="prodUrl" class="grow" type="text" placeholder="https://상세페이지 주소 (선택)" spellcheck="false" autocomplete="off">
        </div>
        <div class="prod-field">
          <label>특장점 · 고민 · 장단점 메모</label>
          <textarea id="prodNotes" rows="4" placeholder="한 줄에 하나씩 적으면 그대로 자막이 됩니다.&#10;예) 겨울에 전기세 걱정 없이 쓰는 온풍기&#10;예) 3초 만에 따뜻해짐 · 소음 적음&#10;예) 단점: 무게가 살짝 있어요"></textarea>
        </div>
        <div class="sec-note" style="margin:2px 0 7px">
          <b>메모가 있으면 메모를 먼저</b> 쓰고, 메모가 비어 있으면 <b>사이트 본문</b>을 읽어 특징·가격 포인트를 뽑습니다.
          <b>세 칸이 모두 비어 있어도</b> 올린 영상·사진 장면을 보고 자막을 만들고(키가 있으면 화면까지 직접 봄),
          자막을 만들면 <b>나레이션 시간도 1:1</b>로 같이 맞춰집니다.
        </div>
        <div class="row" style="gap:8px">
          <label class="switch" style="flex:1 1 auto"><input type="checkbox" id="prodTts" checked> 만든 뒤 나레이션 TTS까지</label>
          <span class="grow"></span>
          <span class="ai-key-state" id="prodKeyState"></span>
        </div>
        <button class="btn primary block" id="prodMake" type="button">✍ 자막만 생성하기</button>
        <div class="row" style="gap:6px;margin-top:6px">
          <button class="btn primary grow" id="prodOneReel" type="button">⚡ 릴스 자동 만들기</button>
          <button class="btn grow" id="prodOneCarousel" type="button">🖼 캐러셀 만들기</button>
        </div>
        <button class="btn block" id="shopPlanBtn" type="button" style="margin-top:6px">🧭 쇼핑 숏폼 기획서 (1~9번) 보기</button>
        <div class="sec-note" style="margin:6px 0 0">
          <b>릴스 자동 만들기</b> — <b>자막만 생성하기와 같은 엔진</b>으로, 올린 컷 수만큼 릴스 후기형 자막을 만들고 <b>목표 총 길이</b>(아래 목표 총 길이 값)를 그대로 지킵니다.
          구간마다 자막 · TTS 대사 · 효과음 · 줌·플래시 전환을 앉혀 바로 재생합니다.
          <b>4.5초가 넘는 긴 영상</b>은 장면이 바뀌는 곳에서 <b>약 3초 컷</b>으로 먼저 나눕니다.
          마음에 안 드는 곳만 <b>2번 제목·자막</b>, <b>3번 음성·효과</b>에서 고친 뒤 <b>4번 내보내기</b>로 가면 됩니다.
        </div>
        <div class="ai-status hidden" id="prodStatus"></div>
        <div class="prod-lines hidden" id="prodLines"></div>
        <div class="sec-note hidden" id="prodHint" style="margin-top:6px;font-size:10px;line-height:1.5;color:#8a93a3"></div>
        <div class="shop-plan hidden" id="shopPlan"></div>
      </div>
    </div>

    <div class="sec" style="margin-top:14px">
      <div class="sec-head">✂️ 목표 총 길이 <span class="count" id="fitTargetNow">20초</span><span class="grow"></span>
        <span class="sec-note" style="margin:0;font-size:10px">자동 컷 맞추기 · 릴스 자동 만들기 공통</span>
      </div>
      <div class="seg-btns" id="fitTargets">
        <button type="button" data-fit="15">15초</button>
        <button type="button" data-fit="18">18초</button>
        <button type="button" data-fit="20">20초</button>
      </div>
      <div class="row" style="margin-top:6px">
        <label>직접 입력</label>
        <input type="number" class="grow" id="fitCustom" min="2" max="180" step="0.5" placeholder="초" style="padding:4px 8px">
        <span class="val">초</span>
      </div>
      <button class="btn primary block" id="fitCuts" type="button" style="margin-top:6px">⚡ 자동 컷 맞추기</button>
      <div class="sec-note" style="margin:6px 0 0">
        영상은 너무 앞부분만 잘리지 않게 <b>앞~중간(35%) 지점</b>부터, 사진은 고르게 나누어 총 길이를 목표 초수에 딱 맞춥니다.
        여기서 정한 초수는 <b>저장되어</b> 자동 컷 맞추기·릴스 자동 만들기·자막만 생성하기가 모두 그 값을 씁니다(다시 15초로 돌아가지 않습니다).
        마음에 안 들면 아래 클립별 <b>시작 지점·표시 길이</b>로 직접 조절하세요.
      </div>
    </div>

    <div class="sec" style="margin-top:14px">
      <div class="sec-head">클립 <span class="count" id="clipCount">0개</span><span class="grow"></span>
        <button class="btn tiny" id="clipSplitBtn" type="button" title="재생헤드 위치에서 선택한 컷을 앞/뒤 두 개로 자릅니다">✂ 분할</button>
        <button class="btn tiny" id="clipAddBtn" type="button">+ 추가</button>
      </div>
      <div class="sec-note" style="margin:-2px 0 7px">컷을 누르면 선택됩니다. <b>✂ 분할</b>은 미리보기 재생헤드(빨간 바) 위치에서 자르고, 각 줄의 <b>◀ ▶</b>는 앞뒤 순서를 바꿉니다(시작 초는 순서에서 바로 다시 계산).</div>
      <div class="clip-list" id="clipList"></div>
    </div>

    <div class="sec">
      <div class="sec-head">선택한 클립 설정</div>
      <div id="clipDetail"></div>
    </div>

    <div class="sec">
      <div class="sec-head">🎬 영상미 <span class="count">모션 · 전환 · 색감</span></div>
      <div id="fxBox"></div>
    </div>

    <div class="sec">
      <div class="sec-head">▦ 장면 표 <span class="count" id="sceneCount">0컷</span><span class="grow"></span>
        <button class="btn tiny" id="sceneTgl" type="button">펼치기</button>
      </div>
      <div id="sceneTable" class="hidden"></div>
    </div>

    <div class="sec">
      <div class="sec-head">▦ 자막 가림 <span class="count">희뿌연 블러 · 모자이크</span></div>
      <div id="mosaicBox"></div>
    </div>
  `;

  picker = $('#clipPicker', pane);
  replacePicker = $('#clipReplacePicker', pane);
  listEl = $('#clipList', pane);
  detailEl = $('#clipDetail', pane);

  $('#dropZone', pane).addEventListener('click', () => picker.click());
  $('#clipAddBtn', pane).addEventListener('click', () => picker.click());
  $('#clipSplitBtn', pane).addEventListener('click', () => runClipSplit());
  bindSceneCut();
  bindSimilarPanel();
  picker.addEventListener('change', async () => {
    const files = Array.from(picker.files || []);
    picker.value = '';
    if (files.length) await addMediaFiles(files);
  });
  replacePicker.addEventListener('change', async () => {
    const f = replacePicker.files && replacePicker.files[0];
    replacePicker.value = '';
    if (!f || replaceIndex < 0) return;
    await replaceClip(replaceIndex, f);
  });

  // ── 제품 정보 → 자막 (v14) ─────────────────────────────
  syncProductForm();
  ['prodName', 'prodUrl', 'prodNotes'].forEach((id) => {
    const el = $(`#${id}`, pane);
    if (el) el.addEventListener('change', saveProductForm);
  });
  $('#prodMake', pane).addEventListener('click', () => makeProductCaptions());
  $('#prodOneReel', pane).addEventListener('click', () => oneClickReel());
  $('#prodOneCarousel', pane).addEventListener('click', () => oneClickCarousel());
  $('#shopPlanBtn', pane).addEventListener('click', () => makeShoppingPlan());
  const planBox = $('#shopPlan', pane);
  if (planBox) planBox.addEventListener('click', onPlanClick);
  $('#prodTgl', pane).addEventListener('click', () => {
    const card = $('#prodCard', pane);
    card.classList.toggle('hidden');
    $('#prodTgl', pane).textContent = card.classList.contains('hidden') ? '펼치기' : '접기';
  });

  detailEl.addEventListener('input', onDetailInput);
  detailEl.addEventListener('change', onDetailInput);
  detailEl.addEventListener('input', onKfInput);
  detailEl.addEventListener('change', onKfInput);
  detailEl.addEventListener('click', onKfClick);
  const fitBox = $('#fitTargets', pane);
  fitBox.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fit]');
    if (!b) return;
    const sec = Number(b.dataset.fit);
    setFitTarget(sec);
    syncFitTargetUI();
    runAutoFit(sec);
  });
  const fitCustom = $('#fitCustom', pane);
  if (fitCustom) {
    const onType = () => {
      const n = Number(fitCustom.value);
      if (Number.isFinite(n) && n >= 2) { setFitTarget(n); syncFitTargetUI(); }
    };
    fitCustom.addEventListener('change', onType);
    fitCustom.addEventListener('input', onType);
  }
  $('#fitCuts', pane).addEventListener('click', () => {
    const custom = Number($('#fitCustom', pane).value);
    const target = custom >= 2 ? custom : fitTargetNow();
    setFitTarget(target);
    syncFitTargetUI();
    runAutoFit(target);
  });
  syncFitTargetUI();
  const mosaicBox = $('#mosaicBox', pane);
  mosaicBox.addEventListener('input', onMosaicInput);
  mosaicBox.addEventListener('change', onMosaicInput);
  mosaicBox.addEventListener('click', onMosaicClick);
  const fxBox = $('#fxBox', pane);
  fxBox.addEventListener('click', onFxClick);
  fxBox.addEventListener('input', onFxInput);
  fxBox.addEventListener('change', onFxInput);
  const sceneBox = $('#sceneTable', pane);
  sceneBox.addEventListener('click', onSceneClick);
  sceneBox.addEventListener('input', onSceneInput);
  sceneBox.addEventListener('change', onSceneChange);
  $('#sceneTgl', pane).addEventListener('click', () => {
    const box = $('#sceneTable', pane);
    const open = box.classList.toggle('hidden') === false;
    $('#sceneTgl', pane).textContent = open ? '접기' : '펼치기';
    if (open) renderSceneTable();
  });
  listEl.addEventListener('click', onListClick);
  listEl.addEventListener('dragstart', onDragStart);
  listEl.addEventListener('dragover', onDragOver);
  listEl.addEventListener('dragleave', onDragLeave);
  listEl.addEventListener('drop', onDrop);
  listEl.addEventListener('dragend', () => $$('.clip-item', listEl).forEach((n) => n.classList.remove('dragover-before', 'dragover-after')));

  renderList();
  renderDetail();
  renderMosaic();
  renderFx();
  renderSceneTable();
}

// ── 자막 모자이크 ─────────────────────────────────────
function mosaicTargetObj(create) {
  const clip = currentClip();
  if (mosaicTarget === 'clip' && clip) {
    if (!clip.mosaic && create) clip.mosaic = { ...mosaicOf(clip) };
    return clip;
  }
  if (!state.project.mosaic) state.project.mosaic = { ...mosaicOf(null) };
  return state.project;
}

function renderMosaic() {
  const box = $('#mosaicBox', pane);
  if (!box) return;
  const clip = currentClip();
  if (!clip) {
    box.innerHTML = `<div class="card" style="color:var(--muted);font-size:11px">클립을 선택하면 자막 가림 설정이 나타납니다.</div>`;
    return;
  }
  const m = mosaicTarget === 'clip' && clip.mosaic ? { ...mosaicOf(clip) } : mosaicOf(null);
  const isClip = mosaicTarget === 'clip';
  const idx = state.project.clips.indexOf(clip);
  const val = (k, unit) => `<span class="val" data-moval="${k}">${m[k] ?? 0}${unit}</span>`;

  box.innerHTML = `
    <div class="card">
      <div class="row" style="gap:8px">
        <label class="switch"><input type="checkbox" data-mos="on" ${m.on ? 'checked' : ''}> 자막 가리기 켜기</label>
        <span class="grow"></span>
        <label class="switch" title="미리보기에 영역을 점선으로 표시"><input type="checkbox" data-mos-guide ${getMosaicGuide() ? 'checked' : ''}> 가이드</label>
      </div>
      <div class="seg-btns" data-mostarget style="margin-bottom:8px">
        <button type="button" data-mt="global" class="${isClip ? '' : 'on'}">전체 기본값</button>
        <button type="button" data-mt="clip" class="${isClip ? 'on' : ''}">${idx + 1}번 클립만</button>
      </div>
      <div class="row">
        <label>가로 위치</label>
        <input type="range" class="grow" data-mos="x" min="0" max="100" step="1" value="${m.x != null ? m.x : 50}">
        ${val('x', '%')}
      </div>
      <div class="row">
        <label>세로 위치</label>
        <input type="range" class="grow" data-mos="y" min="0" max="100" step="1" value="${m.y}">
        ${val('y', '%')}
      </div>
      <div class="row">
        <label>높이</label>
        <input type="range" class="grow" data-mos="h" min="3" max="50" step="1" value="${m.h}">
        ${val('h', '%')}
      </div>
      <div class="row">
        <label>너비</label>
        <input type="range" class="grow" data-mos="w" min="10" max="100" step="1" value="${m.w}">
        ${val('w', '%')}
      </div>
      <div class="row">
        <label>모자이크 조각</label>
        <input type="range" class="grow" data-mos="strength" min="0" max="60" step="1" value="${m.strength}">
        ${val('strength', 'px')}
      </div>
      <div class="row">
        <label>희뿌연 블러</label>
        <input type="range" class="grow" data-mos="blur" min="0" max="40" step="1" value="${m.blur}">
        ${val('blur', 'px')}
      </div>
      <div class="row" style="margin-top:2px;flex-wrap:wrap;gap:4px">
        <button class="btn tiny" data-mos-act="toAll" type="button">모든 클립에 이 설정</button>
        <button class="btn tiny ghost" data-mos-act="detach" type="button" ${isClip && clip.mosaic ? '' : 'disabled'}>이 클립 개별 설정 해제</button>
      </div>
      <div class="sec-note" style="margin:6px 0 0">
        <b>미리보기 캔버스에서 블러 박스를 마우스·손가락으로 직접 끌어 옮길 수 있습니다.</b> 끄는 동안 점선 박스와 가로·세로 위치가 보이고, 내보내기(MP4·캐러셀·썸네일)에는 들어가지 않습니다.
        위치는 화면 기준 중심값입니다(가로 50% = 가운데, 아래쪽 자막이면 세로 75~80%). 가장자리는 원본과 부드럽게 섞여 경계가 드러나지 않습니다.
        모자이크 조각은 0이면 끔(희뿌연 블러만), 4px부터 픽셀화가 더해집니다. 원문 글자가 큼직하면 블러를 20~30px로 올리세요. 가이드를 켜면 미리보기에 점선으로 보입니다.
        ${isClip ? '지금은 선택한 클립에만 적용됩니다.' : '지금은 모든 클립의 기본값을 바꾸고 있습니다.'}
      </div>
    </div>`;
}

function onMosaicInput(e) {
  const t = e.target;
  if (t.dataset.mosGuide != null) {
    setMosaicGuide(t.checked);
    requestRender();
    return;
  }
  const key = t.dataset.mos;
  if (!key) return;
  const target = mosaicTargetObj(true);
  const v = key === 'on' ? t.checked : Number(t.value);
  if (key === 'on') target.mosaic.on = v;
  else target.mosaic[key] = clamp(v, 0, 100);
  const label = pane.querySelector(`[data-moval="${key}"]`);
  if (label) label.textContent = `${target.mosaic[key]}${key === 'strength' || key === 'blur' ? 'px' : '%'}`;
  mixDirty();
  persist();
  emit('project', { panels: [] });
  requestRender();
}

function onMosaicClick(e) {
  const mt = e.target.closest('[data-mt]');
  if (mt) {
    mosaicTarget = mt.dataset.mt;
    const clip = currentClip();
    if (mosaicTarget === 'clip' && clip && !clip.mosaic) {
      clip.mosaic = { ...mosaicOf(clip) };
      persist();
      emit('project', { panels: [] });
    }
    renderMosaic();
    requestRender();
    return;
  }
  const act = e.target.closest('[data-mos-act]')?.dataset.mosAct;
  if (!act) return;
  const clip = currentClip();
  if (act === 'toAll' && clip) {
    const m = { ...mosaicOf(clip) };
    state.project.mosaic = { ...m };
    for (const c of state.project.clips) { if (c.mosaic) delete c.mosaic; }
    mosaicTarget = 'global';
    renderMosaic();
    mixDirty();
    persist();
    emit('project', { panels: [] });
    requestRender();
    emit('toast', { msg: '이 자막 가림 설정을 모든 클립에 적용했습니다.', type: 'ok' });
    return;
  }
  if (act === 'detach' && clip) {
    delete clip.mosaic;
    mosaicTarget = 'global';
    renderMosaic();
    persist();
    emit('project', { panels: [] });
    requestRender();
    emit('toast', { msg: '이 클립은 전체 자막 가림 설정을 따릅니다.' });
  }
}

// ── 🎬 영상미: 모션 · 전환 · 색감 · 글자 등장 ───────────
function photos() { return (state.project.clips || []).filter((c) => c && c.kind === 'image'); }

function commonTransition() {
  const list = (state.project.clips || []).filter((c, i) => i > 0 && c);
  if (!list.length) return 'fade';
  const ids = new Set(list.map((c) => c.transition || 'cut'));
  return ids.size === 1 ? [...ids][0] : '';
}

function commonAnim() {
  const a = ['title', 'badge', 'subtitle'].map((k) => textAnimOf(state.project, k));
  return a.every((x) => x === a[0]) ? a[0] : '';
}

function renderFx() {
  const box = $('#fxBox', pane);
  if (!box) return;
  const p = state.project;
  if (!p.clips.length) {
    box.innerHTML = `<div class="card" style="color:var(--muted);font-size:11px">사진·영상을 넣으면 모션·전환·색감을 한 번에 맞출 수 있습니다.</div>`;
    return;
  }
  const grade = p.grade || 'original';
  const td = transitionDur(p);
  const tr = commonTransition();
  const anim = commonAnim();
  const nPhoto = photos().length;
  const btn = (cls, attrs, label) => `<button class="btn tiny ${cls}" type="button" ${attrs}>${label}</button>`;
  box.innerHTML = `
    <div class="card">
      <div class="row" style="gap:8px">
        <label style="flex:0 0 auto">사진 모션</label>
        <span class="grow"></span>
        ${btn('primary', 'data-fxact="autoMotion"', '🎲 자동 교차')}
      </div>
      <div class="fx-grid">
        ${MOTIONS.map((m) => btn('ghost', `data-fxact="motionAll" data-motion="${m.id}"`, m.short)).join('')}
      </div>
      <div class="sec-note" style="margin:7px 0 0">사진 컷 <b>${nPhoto}개</b>에 모두 적용됩니다. <b>자동 교차</b>는 이웃한 컷이 같은 방향이 되지 않게 줌인·패닝·틸트를 번갈아 배정합니다. ◆ 키프레임이 켜진 컷·영상 클립은 그대로 둡니다.</div>

      <div class="row" style="margin-top:12px"><label style="flex:0 0 auto">컷 전환</label><span class="grow"></span><span class="val" style="min-width:0">${tr ? '' : '컷마다 다름'}</span></div>
      <div class="fx-grid">
        ${TRANSITIONS.map((t) => btn(t.id === tr ? 'primary' : 'ghost', `data-fxact="transAll" data-trans="${t.id}"`, t.id === 'cut' ? '없음' : t.label.replace('부드러운 ', ''))).join('')}
      </div>
      <div class="row" style="margin-top:8px">
        <label>전환 길이</label>
        <input type="range" class="grow" data-fx="tdur" min="0.2" max="0.4" step="0.05" value="${td}">
        <span class="val" data-fxval="tdur">${td.toFixed(2)}초</span>
      </div>

      <div class="row" style="margin-top:12px"><label style="flex:0 0 auto">색감</label><span class="grow"></span></div>
      <div class="fx-grid">
        ${GRADES.map((g) => btn(g.id === grade ? 'primary' : 'ghost', `data-fxact="grade" data-grade="${g.id}"`, g.label)).join('')}
      </div>

      <div class="row" style="margin-top:12px">
        <label>글자 등장</label>
        <select class="grow" data-fx="tanim">
          ${anim ? '' : '<option value="" selected>컷마다 다름</option>'}
          ${TEXT_ANIMS.map((a) => `<option value="${a.id}"${anim === a.id ? ' selected' : ''}>${a.label}</option>`).join('')}
        </select>
      </div>
      <div class="sec-note" style="margin:6px 0 0">제목·배지·자막이 컷마다 화면에 나타나는 방식입니다(기본: 부드럽게 떠오르기). 2번 제목·자막 탭에서 세 곳을 따로 바꿀 수도 있습니다.</div>
    </div>`;
}

function afterFxChange(msg) {
  mixDirty();
  persist();
  emit('project', { panels: ['clips'], select: false });
  renderFx();
  renderSceneTable();
  requestRender();
  if (msg) emit('toast', { msg, type: 'ok' });
}

function onFxClick(e) {
  const b = e.target.closest('[data-fxact]');
  if (!b) return;
  const act = b.dataset.fxact;
  const p = state.project;
  if (act === 'autoMotion') {
    const n = autoAssignMotions(p.clips, { force: true });
    afterFxChange(n ? `사진 ${photos().length}컷에 모션을 자동 교차로 배정했습니다${n ? ` (${n}컷 변경)` : ''}.` : '이미 모션이 골고루 배정되어 있습니다.');
    renderList();
    renderDetail();
    return;
  }
  if (act === 'motionAll') {
    const m = b.dataset.motion;
    let n = 0;
    p.clips.forEach((c, i) => {
      if (!c || c.kind !== 'image') return;
      if (c.kf && c.kf.on) return;
      c.motion = m;
      c.motionSet = true;
      n++;
    });
    afterFxChange(m === 'none' ? `사진 ${n}컷 모션을 정지로 바꿨습니다.` : `사진 ${n}컷에 '${MOTION_SHORT[m] || m}' 모션을 적용했습니다.`);
    renderList();
    renderDetail();
    return;
  }
  if (act === 'transAll') {
    const t = b.dataset.trans;
    p.clips.forEach((c, i) => { if (c && i > 0) c.transition = t; });
    const label = t === 'cut' ? '없음(바로 컷)' : (TRANSITIONS.find((x) => x.id === t) || {}).label || t;
    afterFxChange(`모든 컷 전환을 '${label}'로 맞췄습니다.`);
    renderDetail();
    return;
  }
  if (act === 'grade') {
    p.grade = b.dataset.grade;
    const label = (GRADES.find((g) => g.id === p.grade) || {}).label || p.grade;
    afterFxChange(`색감을 '${label}'로 바꿨습니다 — 미리보기와 MP4에 똑같이 적용됩니다.`);
  }
}

function onFxInput(e) {
  const t = e.target;
  const p = state.project;
  if (t.dataset.fx === 'tdur') {
    p.transitionDur = clamp(Math.round(Number(t.value) * 20) / 20, 0.2, 0.4);
    const label = pane.querySelector('[data-fxval="tdur"]');
    if (label) label.textContent = `${p.transitionDur.toFixed(2)}초`;
    mixDirty();
    persist();
    requestRender();
    return;
  }
  if (t.dataset.fx === 'tanim' && t.value) {
    for (const k of ['title', 'badge', 'subtitle']) p.texts[k].anim = t.value;
    afterFxChange(`글자 등장을 '${(TEXT_ANIMS.find((a) => a.id === t.value) || {}).label}'로 바꿨습니다.`);
  }
}

// ── ▦ 장면 표 (초 · 자막 · 모션) ─────────────────────
function segmentAt(t) {
  const segs = state.project.segments || [];
  return segs.find((s) => t >= s.start - 0.0001 && t < s.end - 0.0001) || null;
}

function sceneRows() {
  const rows = [];
  let start = 0;
  (state.project.clips || []).forEach((c, i) => {
    const d = clipDur(c);
    rows.push({ i, c, start, d, seg: segmentAt(start) });
    start += d;
  });
  return rows;
}

function renderSceneTable() {
  const box = $('#sceneTable', pane);
  if (!box) return;
  const rows = sceneRows();
  const count = $('#sceneCount', pane);
  if (count) count.textContent = `${rows.length}컷 · ${totalDuration().toFixed(1)}초`;
  if (box.classList.contains('hidden')) return;
  if (!rows.length) {
    box.innerHTML = '<div class="sec-note" style="margin:0">클립을 넣으면 컷별 시작 초·자막·모션이 한 표에 보입니다.</div>';
    return;
  }
  box.innerHTML = `<div class="scene-wrap"><table class="scene-tbl">
    <thead><tr><th>#</th><th>시작</th><th>길이</th><th>자막</th><th>모션</th></tr></thead>
    <tbody>${rows.map((r) => {
      const line = r.seg ? String(r.seg.subtitle || '') : '';
      const kfOn = r.c.kind === 'image' && kfOf(r.c).on;
      return `<tr data-scene="${r.i}" class="${state.sel.clip === r.i ? 'sel' : ''}">
        <td class="n"><b>${r.i + 1}</b><span class="kind">${r.c.kind === 'video' ? '영상' : '사진'}</span></td>
        <td class="t">${r.start.toFixed(1)}s</td>
        <td class="t">${r.d.toFixed(1)}s</td>
        <td class="sub">${r.seg
          ? `<input type="text" data-scenesub="${r.seg.id}" value="${escapeHtml(line)}" placeholder="자막 없음">`
          : '<span class="none">자막 구간 없음</span>'}</td>
        <td class="mo">${r.c.kind === 'video'
          ? '<span class="none">원본</span>'
          : kfOn
            ? '<span class="none">◆키프레임</span>'
            : `<select data-scenemotion="${r.i}">${MOTIONS.map((m) => `<option value="${m.id}"${r.c.motion === m.id ? ' selected' : ''}>${m.short}</option>`).join('')}</select>`}</td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>
  <div class="sec-note" style="margin:7px 0 0">자막과 모션을 표에서 바로 고칠 수 있습니다. 행을 누르면 그 장면으로 이동합니다.</div>`;
}

function onSceneClick(e) {
  const row = e.target.closest('[data-scene]');
  if (!row) return;
  if (e.target.closest('input, select')) return;
  const i = Number(row.dataset.scene);
  state.sel.clip = i;
  emit('select:clip', i);
  seek(sceneRows()[i] ? sceneRows()[i].start : 0);
  renderList();
  renderDetail();
  renderSceneTable();
}

function onSceneInput(e) {
  const t = e.target;
  if (t.dataset.scenesub) {
    const seg = (state.project.segments || []).find((s) => s.id === t.dataset.scenesub);
    if (!seg) return;
    seg.subtitle = t.value;
    syncNarrationToSegments({ prune: false });
    mixDirty();
    persist();
    emit('project', { panels: ['text'], select: false });
    return;
  }
  if (t.dataset.scenemotion) {
    const c = state.project.clips[Number(t.dataset.scenemotion)];
    if (!c) return;
    c.motion = t.value;
    c.motionSet = true;
    mixDirty();
    persist();
    requestRender();
    renderList();
    renderDetail();
  }
}

function onSceneChange(e) {
  // 자막 칸을 벗어날 때 표를 다시 그려 줄바꿈·빈 칸 상태를 정리합니다.
  if (e.target.dataset.scenesub) renderSceneTable();
}

export async function addMediaFiles(files) {
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  emit('toast', { msg: `${list.length}개 파일을 불러오는 중…` });
  const added = [];
  for (const f of list) {
    try {
      const { clip } = await importMediaFile(f);
      state.project.clips.push(clip);
      added.push(clip);
    } catch (e) {
      console.warn(e);
      emit('toast', { msg: `${f.name}: ${e.message || '불러오지 못했습니다'}`, type: 'err' });
    }
  }
  if (added.length) {
    ensureSegments();
    // 사진이 여러 장 들어오면 바로 영상미가 살아나도록 인접 컷과 다른 방향의 카메라 모션을 배정합니다.
    autoAssignMotions(state.project.clips);
    const p = state.project;
    state.sel.clip = p.clips.length - added.length;
    mixDirty();
    emit('project', { panels: ['clips', 'text'], select: true });
    emit('toast', { msg: `${added.length}개 클립을 추가했습니다.`, type: 'ok' });
    seek(0);
  } else {
    emit('project', { panels: ['clips'], select: true });
  }
}

async function replaceClip(index, file) {
  const clip = state.project.clips[index];
  if (!clip) return;
  try {
    const { asset, clip: fresh } = await importMediaFile(file);
    const oldId = clip.assetId;
    clip.assetId = fresh.assetId;
    clip.kind = fresh.kind;
    clip.name = fresh.name;
    clip.srcDuration = fresh.srcDuration;
    clip.trimIn = 0;
    clip.trimOut = fresh.trimOut;
    if (fresh.kind === 'image') { clip.duration = 3; clip.muted = true; }
    if (oldId !== clip.assetId && !isAssetUsed(oldId)) forgetAsset(oldId);
    mixDirty();
    emit('project', { panels: ['clips', 'text'], select: true });
    emit('toast', { msg: '클립을 교체했습니다.', type: 'ok' });
  } catch (e) {
    emit('toast', { msg: e.message || '교체하지 못했습니다.', type: 'err' });
  }
}

function currentClip() { return state.project.clips[state.sel.clip] || null; }

// ── 목표 총 길이로 자동 컷 맞추기 ─────────────────────
function videoCap(clip) {
  if (clip.kind === 'image') return 15;
  const src = Math.max(0.3, Number(clip.srcDuration) || (getAsset(clip.assetId) && getAsset(clip.assetId).duration) || clipDur(clip));
  return src / Math.max(0.25, Number(clip.speed) || 1);
}

/**
 * 목표 총 길이에 맞춰 각 클립의 시작 지점·표시 길이를 자동 배분합니다.
 * · 영상: 쓸 수 있는 길이 안에서 앞~중간(35%) 지점부터 잡아 너무 앞만 잘리지 않게
 * · 사진: 고르게 나눔 (너무 짧거나 길지 않게 0.6~15초)
 * · 짧은 영상이 배분보다 짧으면 자기 최대치만 쓰고, 남는 시간은 다른 클립에 재분배
 */
export function autoFitCuts(targetSec, { silent = false } = {}) {
  const p = state.project;
  const clips = p.clips || [];
  if (!clips.length) throw new Error('먼저 사진이나 영상을 추가하세요.');
  const target = clamp(Number(targetSec) || fitTargetNow(), 2, 180);
  setFitTarget(target);
  const n = clips.length;
  const cap = clips.map(videoCap);
  const share = new Array(n).fill(0);
  const fixed = new Array(n).fill(false);
  let remaining = target;
  let open = n;
  for (let iter = 0; iter < n + 2; iter++) {
    const base = remaining / Math.max(1, open);
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (fixed[i]) continue;
      if (cap[i] < base - 1e-6) {
        share[i] = cap[i];
        fixed[i] = true;
        remaining -= cap[i];
        open -= 1;
        changed = true;
      }
    }
    if (!changed) {
      for (let i = 0; i < n; i++) if (!fixed[i]) share[i] = base;
      break;
    }
  }

  clips.forEach((c, i) => {
    const d = Math.max(0.3, share[i] || 0);
    if (c.kind === 'image') {
      c.duration = clamp(Math.round(d * 1000) / 1000, 0.3, 15);
      return;
    }
    const src = Math.max(0.3, Number(c.srcDuration) || (getAsset(c.assetId) && getAsset(c.assetId).duration) || clipDur(c));
    const speed = Math.max(0.25, Number(c.speed) || 1);
    const span = clamp(d * speed, 0.3, src);
    const room = Math.max(0, src - span);
    c.trimIn = Math.round(clamp(room * 0.35, 0, room) * 1000) / 1000;
    c.trimOut = Math.round(Math.min(src, c.trimIn + span) * 1000) / 1000;
  });

  // 총 길이 오차 보정 — 마지막으로 조절 가능한 클립에서 흡수해 목표에 딱 맞춤
  const totalNow = () => clips.reduce((a, c) => a + clipDur(c), 0);
  let diff = target - totalNow();
  for (let i = clips.length - 1; i >= 0 && Math.abs(diff) > 0.02; i--) {
    const c = clips[i];
    if (c.kind === 'image') {
      const cur = Number(c.duration) || 3;
      const nd = clamp(cur + diff, 0.3, 15);
      c.duration = Math.round(nd * 1000) / 1000;
      diff -= (c.duration - cur);
      continue;
    }
    const src = Math.max(0.3, Number(c.srcDuration) || clipDur(c));
    const speed = Math.max(0.25, Number(c.speed) || 1);
    const cur = clipDur(c);
    const nd = clamp(cur + diff, 0.3, src / speed);
    const span = nd * speed;
    c.trimIn = Math.round(clamp(Number(c.trimIn) || 0, 0, Math.max(0, src - span)) * 1000) / 1000;
    c.trimOut = Math.round(Math.min(src, c.trimIn + span) * 1000) / 1000;
    diff -= (clipDur(c) - cur);
  }

  ensureSegments();
  // 자막이 있으면 새 컷 경계에 '쓰던 글자 그대로' 다시 앉힙니다.
  //  (예전엔 글자를 다시 쪼개 새 구간을 만들어, 묶여 있던 나레이션·자막이 어긋났습니다 — v19)
  if (state.project.segments.some((s) => String(s.subtitle || s.narr || s.title || s.badge || '').trim())) {
    relayoutSegmentsToCuts();
  }
  // 나레이션도 새 타임라인에 1:1로 다시 맞춥니다. 길이가 달라졌는데 옛 대본으로 만든
  // 자동 전체 트랙이 남아 있으면 끕니다(자막과 다른 말이 흘러나오는 원인).
  const totalNowSec = totalDuration();
  const nar = state.project.audio && state.project.audio.narration;
  if (nar && nar.on !== false) {
    const auto = nar.auto || /^나레이션 전체/.test(String(nar.name || ''));
    const end = (Number(nar.start) || 0) + (Number(nar.duration) || 0);
    if (auto && Math.abs(end - totalNowSec) > 0.15) state.project.audio.narration = null;
    else if (!auto) nar.duration = Math.max(0.5, totalNowSec - (Number(nar.start) || 0));
  }
  syncNarrationToSegments({ prune: true });
  mixDirty();
  persist();
  emit('project', { panels: ['clips', 'text', 'audio'], select: true });
  renderList(); renderDetail(); renderMosaic();
  syncFitTargetUI();
  const total = totalNow();
  if (!silent) emit('toast', { msg: `총 ${total.toFixed(1)}초로 맞췄습니다 (클립 ${clips.length}개 · 목표 ${target}초)`, type: 'ok' });
  // 나레이션 음성이 새 자막 칸보다 길면 끝이 잘릴 수 있어 안내합니다(자막·음성 시각은 이미 1:1).
  try {
    const tight = tightSegments().length;
    if (!silent && tight) {
      emit('toast', { msg: `나레이션 ${tight}개가 자막 칸보다 길어 끝이 잘릴 수 있습니다 — 3번에서 배속을 올리거나 [음성에 맞추기]를 눌러 주세요.`, type: 'warn' });
    }
  } catch (e) { /* 음성 계산 실패는 무시 */ }
  return { total: Math.round(total * 10) / 10, target, clips: clips.length };
}

/** 목표 총 길이 버튼·입력칸을 저장된 값에 맞춰 보여줍니다. (패널을 다시 그려도 유지) */
export function syncFitTargetUI() {
  if (!pane) return;
  const target = fitTargetNow();
  const box = $('#fitTargets', pane);
  if (box) box.querySelectorAll('[data-fit]').forEach((x) => x.classList.toggle('on', Number(x.dataset.fit) === target));
  const custom = $('#fitCustom', pane);
  if (custom && document.activeElement !== custom) custom.value = String(target);
  const label = $('#fitTargetNow', pane);
  if (label) label.textContent = `${target}초`;
}

function runAutoFit(target) {
  try {
    autoFitCuts(target);
  } catch (e) {
    emit('toast', { msg: e.message || '자동 컷 맞추기에 실패했습니다.', type: 'err' });
  }
}

/** ✂ 분할 — 재생헤드 위치에서 지금 선택한 컷을 앞/뒤 두 개로 */
async function runClipSplit() {
  const p = state.project;
  if (!p || !p.clips.length) { emit('toast', { msg: '먼저 사진이나 영상을 추가하세요.', type: 'err' }); return; }
  const r = await splitAtPlayhead(state.time);
  if (!r.ok) {
    emit('toast', { msg: r.msg || '자를 수 없습니다.', type: 'err' });
    return;
  }
  state.sel.clip = r.newIndex;
  ensureSegments();
  mixDirty();
  emit('project', { panels: ['clips', 'text', 'audio'], select: true });
  renderList(); renderDetail(); renderSceneTable();
  emit('toast', { msg: `${r.index + 1}번 컷을 ${r.index + 1}·${r.newIndex + 1}번으로 나눴습니다.${r.audioNote || ''}`, type: 'ok' });
}

export function renderList() {
  if (!listEl) return;
  const p = state.project;
  $('#clipCount', pane).textContent = `${p.clips.length}개`;
  if (!p.clips.length) {
    listEl.innerHTML = `<div style="color:var(--muted);font-size:11px;padding:8px 2px">아직 클립이 없습니다. 위에서 사진·영상을 불러오세요.</div>`;
    return;
  }
  listEl.innerHTML = p.clips.map((c, i) => {
    const asset = getAsset(c.assetId);
    const thumb = asset && asset.thumb ? asset.thumb : '';
    const kindLabel = c.kind === 'video' ? '영상' : '사진';
    const speedTxt = c.kind === 'video' && c.speed !== 1 ? ` · ${c.speed}x` : '';
    const motion = kfOf(c).on ? ' · ◆키프레임' : (c.kind === 'video' ? '' : ` · ${MOTION_SHORT[c.motion] || ''}`);
    return `<div class="clip-item${state.sel.clip === i ? ' sel' : ''}" data-index="${i}" draggable="true">
      <span class="clip-idx">${i + 1}</span>
      <div class="clip-thumb">${thumb ? `<img src="${thumb}" alt="">` : ''}<span class="kind">${kindLabel}</span></div>
      <div class="clip-meta">
        <b>${escapeHtml(c.name || '')}</b>
        <small>${fmtSec(clipDur(c))}${speedTxt}${motion}</small>
      </div>
      <div class="clip-acts">
        <button data-act="up" title="앞으로 (순서 바꾸기)">◀</button>
        <button data-act="down" title="뒤로 (순서 바꾸기)">▶</button>
        <button data-act="dup" title="복제">⧉</button>
        <button data-act="replace" title="교체">⟳</button>
        <button data-act="del" class="del" title="삭제">✕</button>
      </div>
    </div>`;
  }).join('');
}

function rowSlider(label, field, value, min, max, step, unit, extra = '', dis = '') {
  return `<div class="row">
    <label>${label}</label>
    <input type="range" class="grow" data-field="${field}" min="${min}" max="${max}" step="${step}" value="${value}"${dis}>
    <span class="val" data-val="${field}">${value}${unit}</span>${extra}
  </div>`;
}

// ── ◆ 키프레임 모션 카드 ─────────────────────────────
function kfSlider(label, field, value, min, max, unit) {
  return `<div class="row">
    <label>${label}</label>
    <input type="range" class="grow" data-kfnum="${field}" min="${min}" max="${max}" step="1" value="${value}">
    <span class="val" data-kfval="${field}">${value}${unit}</span>
  </div>`;
}

function kfCard(clip, kf) {
  const side = kfSide === 'b' ? kf.b : kf.a;
  const presets = Object.entries(KF_PRESETS).map(([id, p]) =>
    `<button class="btn tiny ghost" type="button" data-kfact="preset" data-kfp="${id}">${p.label}</button>`).join('');
  return `
      <div class="kf-box${kf.on ? ' on' : ''}">
        <div class="row" style="gap:8px">
          <label class="switch"><input type="checkbox" data-kf="on" ${kf.on ? 'checked' : ''}> ◆ 키프레임 모션 켜기</label>
          <span class="grow"></span>
          <label class="switch" title="천천히 출발하고 천천히 멈춥니다"><input type="checkbox" data-kf="ease" ${kf.ease ? 'checked' : ''}> 부드럽게</label>
        </div>
        <div class="kf-presets">${presets}</div>
        <div class="seg-btns" style="margin-top:7px">
          <button type="button" data-kfside="a" class="${kfSide === 'a' ? 'on' : ''}">◆ 시작 화면</button>
          <button type="button" data-kfside="b" class="${kfSide === 'b' ? 'on' : ''}">◆ 끝 화면</button>
        </div>
        <div style="margin-top:7px">
          ${kfSlider('확대', 'zoom', Math.round(side.zoom), 100, 300, '%')}
          ${kfSlider('가로 X', 'x', Math.round(side.x), -50, 50, '%')}
          ${kfSlider('세로 Y', 'y', Math.round(side.y), -50, 50, '%')}
        </div>
        <div class="row" style="flex-wrap:wrap;gap:4px;margin-top:2px">
          <button class="btn tiny ghost" type="button" data-kfact="viewA">시작 보기</button>
          <button class="btn tiny ghost" type="button" data-kfact="viewB">끝 보기</button>
          <button class="btn tiny ghost" type="button" data-kfact="toAll">모든 클립에</button>
          <button class="btn tiny ghost" type="button" data-kfact="reset">초기화</button>
        </div>
        <div class="sec-note" style="margin:7px 0 0">
          <b>◆ 시작 화면</b>과 <b>◆ 끝 화면</b> 값을 다르게 두면 재생할 때 그 사이를 카메라처럼 부드럽게 이동합니다.
          프리셋은 이동 여백이 생기도록 <b>확대 125%</b>로 맞춰 두어 빈 곳이 보이지 않습니다.
          켜져 있는 동안은 위 <b>모션 효과·확대·위치</b> 대신 이 값이 쓰입니다.
        </div>
      </div>`;
}

function seekToKfSide(side) {
  const clip = currentClip();
  if (!clip) return;
  const start = clipStartSafe(state.sel.clip);
  const d = clipDur(clip);
  seek(side === 'b' ? Math.max(start, start + d - 0.05) : start);
  requestRender();
}

function applyKf(clip, next) {
  clip.kf = next;
  mixDirty();
  persist();
  emit('project', { panels: [], select: false });
  requestRender();
}

function onKfInput(e) {
  if (!detailEl || !detailEl.contains(e.target)) return;
  const clip = currentClip();
  if (!clip) return;
  const t = e.target;
  if (t.dataset.kf === 'on') {
    const kf = kfOf(clip);
    kf.on = !!t.checked;
    applyKf(clip, kf);
    if (kf.on) { kfSide = 'a'; seekToKfSide('a'); }
    renderDetail();
    emit('toast', { msg: kf.on ? '◆ 키프레임 모션을 켰습니다. 시작·끝 화면을 다르게 맞춰 보세요.' : '◆ 키프레임 모션을 껐습니다.', type: kf.on ? 'ok' : undefined });
    return;
  }
  if (t.dataset.kf === 'ease') {
    const kf = kfOf(clip);
    kf.ease = !!t.checked;
    applyKf(clip, kf);
    return;
  }
  const field = t.dataset.kfnum;
  if (!field) return;
  const side = kfSide === 'b' ? 'b' : 'a';
  const v = field === 'zoom' ? clamp(Number(t.value), 100, 300) : clamp(Number(t.value), -50, 50);
  const kf = kfOf(clip);
  kf[side][field] = v;
  applyKf(clip, kf);
  const label = detailEl.querySelector(`[data-kfval="${field}"]`);
  if (label) label.textContent = `${v}%`;
}

function onKfClick(e) {
  if (!detailEl || !detailEl.contains(e.target)) return;
  const sideBtn = e.target.closest('[data-kfside]');
  if (sideBtn) {
    kfSide = sideBtn.dataset.kfside === 'b' ? 'b' : 'a';
    renderDetail();
    seekToKfSide(kfSide);
    return;
  }
  const btn = e.target.closest('[data-kfact]');
  if (!btn) return;
  const clip = currentClip();
  if (!clip) return;
  const act = btn.dataset.kfact;
  if (act === 'preset') {
    const preset = KF_PRESETS[btn.dataset.kfp];
    if (!preset) return;
    const kf = kfOf(clip);
    kf.on = true;
    kf.ease = true;
    kf.a = { ...preset.a };
    kf.b = { ...preset.b };
    kfSide = 'a';
    applyKf(clip, kf);
    renderDetail();
    seekToKfSide('a');
    emit('toast', { msg: `${preset.label} 키프레임을 적용했습니다. ▶ 로 재생해 확인하세요.`, type: 'ok' });
    return;
  }
  if (act === 'viewA' || act === 'viewB') {
    kfSide = act === 'viewB' ? 'b' : 'a';
    renderDetail();
    seekToKfSide(kfSide);
    return;
  }
  if (act === 'toAll') {
    const copy = JSON.parse(JSON.stringify(kfOf(clip)));
    const i = state.sel.clip;
    state.project.clips.forEach((c, k) => { if (k !== i) c.kf = JSON.parse(JSON.stringify(copy)); });
    mixDirty();
    persist();
    emit('project', { panels: [], select: false });
    requestRender();
    emit('toast', { msg: `${state.project.clips.length}개 클립에 같은 키프레임 모션을 적용했습니다.`, type: 'ok' });
    return;
  }
  if (act === 'reset') {
    kfSide = 'a';
    applyKf(clip, { on: false, ease: true, a: { ...KF_DEFAULT.a }, b: { ...KF_DEFAULT.b } });
    renderDetail();
    emit('toast', { msg: '이 클립의 키프레임 모션을 초기화했습니다.' });
  }
}

export function renderDetail() {
  if (!detailEl) return;
  const clip = currentClip();
  if (!clip) {
    detailEl.innerHTML = `<div class="card" style="color:var(--muted);font-size:11px">클립을 선택하면 세부 설정이 나타납니다.</div>`;
    return;
  }
  const kf = kfOf(clip);
  const asset = getAsset(clip.assetId);
  const isVideo = clip.kind === 'video';
  // 3. 소리 탭의 전체 토글 — 꺼져 있으면 컷별 소리도 나오지 않습니다.
  const origOn = !!(state.project.audio && state.project.audio.origOn === true);
  const maxT = isVideo ? Math.max(0.2, clip.srcDuration || (asset && asset.duration) || 1) : 0;
  const speedBtns = [0.5, 0.75, 1, 1.25, 1.5, 2].map((s) =>
    `<button type="button" data-speed="${s}" class="${Number(clip.speed) === s ? 'on' : ''}">${s}x</button>`).join('');

  detailEl.innerHTML = `
    <div class="card">
      <div class="row">
        <label>파일</label>
        <span class="grow" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(clip.name || '')}</span>
        <button class="btn tiny" data-act="split" type="button" title="재생헤드 위치에서 이 컷을 두 개로 자릅니다">✂ 분할</button>
        <button class="btn tiny" data-act="replace" type="button">교체</button>
      </div>
      ${isVideo ? `
        <div class="row">
          <label>시작 지점</label>
          <button class="btn tiny ghost" data-step="trimIn:-0.1" type="button">−</button>
          <input type="range" class="grow" data-field="trimIn" min="0" max="${maxT}" step="0.1" value="${(clip.trimIn || 0).toFixed(1)}">
          <button class="btn tiny ghost" data-step="trimIn:0.1" type="button">＋</button>
          <span class="val" data-val="trimIn">${(clip.trimIn || 0).toFixed(1)}초</span>
        </div>
        <div class="row">
          <label>표시 길이</label>
          <button class="btn tiny ghost" data-step="duration:-0.1" type="button">−</button>
          <input type="range" class="grow" data-field="duration" min="0.3" max="${maxT}" step="0.1" value="${clipDur(clip).toFixed(1)}">
          <button class="btn tiny ghost" data-step="duration:0.1" type="button">＋</button>
          <span class="val" data-val="duration">${clipDur(clip).toFixed(1)}초</span>
        </div>
        <div class="row"><label>끝 지점</label><span class="grow" style="font-size:11px;color:var(--muted)"><b data-val="trimOut">${(clip.trimOut || maxT).toFixed(1)}초</b> / 원본 ${maxT.toFixed(1)}초</span></div>
        <div class="row"><label>재생 속도</label><div class="seg-btns grow" id="speedBtns">${speedBtns}</div></div>
        <div class="row">
          <label>원본 음성</label>
          <input type="range" class="grow" data-field="volume" min="0" max="100" step="5" value="${clip.volume ?? 100}" ${clip.muted || !origOn ? 'disabled' : ''}>
          <span class="val" data-val="volume">${clip.volume ?? 100}%</span>
          <button class="btn tiny ${clip.muted ? 'danger' : 'ghost'}" data-act="mute" type="button"${origOn ? '' : ' disabled'}>${clip.muted ? '이 컷 소리 켜기' : '이 컷 소리 끄기'}</button>
        </div>
        ${origOn ? '' : '<div class="sec-note" style="margin:0 0 6px">전체 원본 소리가 꺼져 있어 이 컷 소리도 나오지 않습니다 — 3. 소리 탭 맨 위에서 켜면 들립니다.</div>'}
      ` : `
        <div class="row">
          <label>표시 길이</label>
          <input type="range" class="grow" data-field="duration" min="0.5" max="15" step="0.1" value="${clip.duration || 3}">
          <span class="val" data-val="duration">${(clip.duration || 3).toFixed(1)}초</span>
        </div>
      `}
      <div class="row">
        <label>모션 효과</label>
        <select class="grow" data-field="motion" ${kf.on ? 'disabled title="◆ 키프레임 모션이 켜져 있어 키프레임이 우선합니다"' : ''}>
          ${MOTIONS.map((m) => `<option value="${m.id}"${clip.motion === m.id ? ' selected' : ''}>${m.label}</option>`).join('')}
        </select>
        <button class="btn tiny ghost" data-act="motionAll" type="button" title="사진 컷 모두에 이 모션을 적용">모두</button>
      </div>
      ${kfCard(clip, kf)}
      <div class="row">
        <label>컷 전환</label>
        <select class="grow" data-field="transition">
          ${TRANSITIONS.map((t) => `<option value="${t.id}"${(clip.transition || 'cut') === t.id ? ' selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
      <div class="row">
        <label>화면 맞춤</label>
        <select class="grow" data-field="fit">
          <option value="fill"${clipIsContain(clip) ? '' : ' selected'}>꽉 채우기 (Fill)</option>
          <option value="fit"${clipIsContain(clip) ? ' selected' : ''}>안 잘리게 축소 (Fit)</option>
        </select>
      </div>
      ${clipIsContain(clip) ? '<div class="sec-note" style="margin:0 0 8px">사진 전체가 보이게 축소하고, 남는 자리는 같은 사진을 흐리게 깔아 채웁니다. 제목·자막과 겹치지 않는 자리에 놓습니다.</div>' : ''}
      ${!clip.fitSet && clip.kind === 'image' && clipIsContain(clip) ? '<div class="sec-note" style="margin:0 0 8px;color:var(--muted)">카드·가로·정사각 사진이라 자동으로 맞춤에 두었습니다. 꽉 채우려면 위에서 바꾸세요.</div>' : ''}
      ${rowSlider('확대', 'zoom', clip.zoom ?? 100, 100, 250, 1, '%', '', kf.on ? ' disabled' : '')}
      <div class="row">
        <label>위치</label>
        <span style="font-size:10.5px;color:var(--muted)">X</span>
        <input type="number" data-field="offsetX" value="${clip.offsetX || 0}" min="-50" max="50" step="1" style="width:56px"${kf.on ? ' disabled' : ''}>
        <span style="font-size:10.5px;color:var(--muted)">Y</span>
        <input type="number" data-field="offsetY" value="${clip.offsetY || 0}" min="-50" max="50" step="1" style="width:56px"${kf.on ? ' disabled' : ''}>
        <span class="val">%</span>
      </div>
      ${kf.on ? '<div class="sec-note" style="margin:0 0 8px">◆ 키프레임 모션이 켜져 있어 확대·위치 값은 쓰이지 않습니다(끄면 다시 적용).</div>' : ''}
      <div class="sec-head" style="margin:10px 0 6px">기본 색감</div>
      ${rowSlider('밝기', 'brightness', clip.adjust?.brightness || 0, -50, 50, 1, '')}
      ${rowSlider('대비', 'contrast', clip.adjust?.contrast || 0, -50, 50, 1, '')}
      ${rowSlider('채도', 'saturate', clip.adjust?.saturate || 0, -50, 50, 1, '')}
      <div class="row" style="margin-top:2px">
        <span class="grow"></span>
        <button class="btn tiny ghost" data-act="resetAdjust" type="button">색감 초기화</button>
      </div>
    </div>
  `;
}

function onDetailInput(e) {
  const clip = currentClip();
  if (!clip) return;
  const field = e.target.dataset.field;
  if (!field) return;
  let v = e.target.value;
  if (e.target.type === 'range' || e.target.type === 'number') v = Number(v);
  applyField(clip, field, v);
  updateValLabel(field, v);
  afterEdit();
}

function updateValLabel(field, v) {
  const el = detailEl.querySelector(`[data-val="${field}"]`);
  const clip = currentClip();
  if (field === 'zoom' || field === 'volume') { if (el) el.textContent = `${Math.round(v)}%`; return; }
  if (el && field === 'duration') el.textContent = `${clipDur(clip).toFixed(1)}초`;
  if (el && field === 'trimIn') el.textContent = `${(Number(clip && clip.trimIn) || 0).toFixed(1)}초`;
  if (el && field === 'trimOut') el.textContent = `${(Number(clip && clip.trimOut) || 0).toFixed(1)}초`;
  if (el && !['duration', 'trimIn', 'trimOut', 'zoom', 'volume'].includes(field)) el.textContent = `${v}`;
  // 한 칸을 바꾸면 다른 칸 숫자도 같이 맞춰 줌
  if (clip && ['duration', 'trimIn', 'trimOut'].includes(field)) {
    const d = detailEl.querySelector('[data-val="duration"]');
    if (d) d.textContent = `${clipDur(clip).toFixed(1)}초`;
    const i = detailEl.querySelector('[data-val="trimIn"]');
    if (i) i.textContent = `${(Number(clip.trimIn) || 0).toFixed(1)}초`;
    const o = detailEl.querySelector('[data-val="trimOut"]');
    if (o) o.textContent = `${(Number(clip.trimOut) || 0).toFixed(1)}초`;
  }
}

function applyField(clip, field, value) {
  if (field === 'trimIn') {
    const src = Math.max(0.3, Number(clip.srcDuration) || videoCap(clip));
    const speed = Math.max(0.25, Number(clip.speed) || 1);
    const span = clipDur(clip) * speed; // 화면에 보이는 길이는 그대로 두고 창만 옮깁니다
    clip.trimIn = clamp(Number(value), 0, Math.max(0, src - span));
    clip.trimOut = Math.min(src, clip.trimIn + span);
  } else if (field === 'trimOut') {
    clip.trimOut = clamp(Number(value), (clip.trimIn || 0) + 0.1, clip.srcDuration || Number(value));
  } else if (field === 'duration') {
    if (clip.kind === 'video') {
      const src = Math.max(0.3, Number(clip.srcDuration) || videoCap(clip));
      const speed = Math.max(0.25, Number(clip.speed) || 1);
      const span = clamp(Number(value) * speed, 0.3, src);
      clip.trimIn = clamp(Number(clip.trimIn) || 0, 0, Math.max(0, src - span));
      clip.trimOut = Math.min(src, clip.trimIn + span);
    } else {
      clip.duration = clamp(Number(value), 0.5, 15);
    }
  } else if (field === 'volume') {
    clip.volume = clamp(Number(value), 0, 100);
  } else if (field === 'zoom') {
    clip.zoom = clamp(Number(value), 100, 250);
  } else if (field === 'offsetX') {
    clip.offsetX = clamp(Number(value), -50, 50);
  } else if (field === 'offsetY') {
    clip.offsetY = clamp(Number(value), -50, 50);
  } else if (['brightness', 'contrast', 'saturate'].includes(field)) {
    clip.adjust = clip.adjust || { brightness: 0, contrast: 0, saturate: 0 };
    clip.adjust[field] = clamp(Number(value), -50, 50);
  } else if (field === 'motion') {
    clip.motion = value;
    clip.motionSet = true;   // 직접 고른 모션은 자동 교차가 덮어쓰지 않습니다
  } else if (field === 'transition' || field === 'fit') {
    clip[field] = value;
    if (field === 'fit') clip.fitSet = true; // 직접 고른 값은 사진 비율과 상관없이 그대로
  }
}

function afterEdit() {
  mixDirty();
  emit('project', { panels: [], select: false });
  persist();
  renderFx();
  renderSceneTable();
}

function onListClick(e) {
  const item = e.target.closest('.clip-item');
  if (!item) return;
  const i = Number(item.dataset.index);
  const act = e.target.closest('button')?.dataset.act;
  const clips = state.project.clips;
  if (!act) {
    state.sel.clip = i;
    emit('select:clip', i);
    seek(clipStartSafe(i));
    renderList(); renderDetail(); renderMosaic();
    return;
  }
  if (act === 'up' && i > 0) {
    const j = moveClipOrder(i, -1);
    if (j >= 0) state.sel.clip = j;
  } else if (act === 'down' && i < clips.length - 1) {
    const j = moveClipOrder(i, 1);
    if (j >= 0) state.sel.clip = j;
  } else if (act === 'dup') {
    const copy = JSON.parse(JSON.stringify(clips[i]));
    copy.id = 'clip_' + Math.random().toString(36).slice(2, 9);
    clips.splice(i + 1, 0, copy);
    state.sel.clip = i + 1;
  } else if (act === 'replace') {
    replaceIndex = i;
    replacePicker.click();
    return;
  } else if (act === 'del') {
    const [removed] = clips.splice(i, 1);
    if (removed && !isAssetUsed(removed.assetId)) forgetAsset(removed.assetId);
    state.sel.clip = clamp(i, 0, Math.max(0, clips.length - 1));
  }
  mixDirty();
  ensureSegments();
  emit('project', { panels: ['clips', 'text'], select: true });
  renderList(); renderDetail(); renderMosaic();
}

// 세부 카드 내부 버튼 (속도/음소거/교체/초기화/미세조정)
document.addEventListener('click', (e) => {
  if (!detailEl || !detailEl.contains(e.target)) return;
  const speedBtn = e.target.closest('[data-speed]');
  if (speedBtn) {
    const clip = currentClip();
    if (clip) { clip.speed = Number(speedBtn.dataset.speed); afterEdit(); renderDetail(); }
    return;
  }
  const stepBtn = e.target.closest('[data-step]');
  if (stepBtn) {
    const [field, delta] = stepBtn.dataset.step.split(':');
    const clip = currentClip();
    if (!clip) return;
    applyField(clip, field, Number(clip[field] || 0) + Number(delta));
    afterEdit();
    renderDetail();
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const clip = currentClip();
  if (!clip) return;
  if (act === 'mute') { clip.muted = !clip.muted; afterEdit(); renderDetail(); }
  else if (act === 'motionAll') {
    let n = 0;
    for (const c of state.project.clips) {
      if (!c || c.kind !== 'image') continue;
      if (c.kf && c.kf.on) continue;
      c.motion = clip.motion;
      c.motionSet = true;
      n++;
    }
    afterEdit();
    renderList();
    renderDetail();
    emit('toast', { msg: `사진 ${n}컷에 '${MOTION_SHORT[clip.motion] || clip.motion}' 모션을 적용했습니다.`, type: 'ok' });
  }
  else if (act === 'replace') { replaceIndex = state.sel.clip; replacePicker.click(); }
  else if (act === 'split') { runClipSplit(); }
  else if (act === 'resetAdjust') { clip.adjust = { brightness: 0, contrast: 0, saturate: 0 }; clip.zoom = 100; clip.offsetX = 0; clip.offsetY = 0; afterEdit(); renderDetail(); }
});

function clipStartSafe(i) {
  let s = 0;
  const clips = state.project.clips;
  for (let k = 0; k < i && k < clips.length; k++) s += clipDur(clips[k]);
  return s;
}

// 드래그로 순서 이동
let dragFrom = null;
function onDragStart(e) {
  const item = e.target.closest('.clip-item');
  if (!item) return;
  dragFrom = Number(item.dataset.index);
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', String(dragFrom)); } catch (err) {}
}
function onDragOver(e) {
  const item = e.target.closest('.clip-item');
  if (!item || dragFrom == null) return;
  e.preventDefault();
  const r = item.getBoundingClientRect();
  const after = e.clientY > r.top + r.height / 2;
  $$('.clip-item', listEl).forEach((n) => n.classList.remove('dragover-before', 'dragover-after'));
  item.classList.add(after ? 'dragover-after' : 'dragover-before');
}
function onDragLeave(e) {
  const item = e.target.closest('.clip-item');
  if (item) item.classList.remove('dragover-before', 'dragover-after');
}
function onDrop(e) {
  e.preventDefault();
  const item = e.target.closest('.clip-item');
  if (!item || dragFrom == null) return;
  const to = Number(item.dataset.index) + (item.classList.contains('dragover-after') ? 1 : 0);
  const target = to > dragFrom ? to - 1 : to;
  const moved = moveClipTo(dragFrom, target);
  dragFrom = null;
  if (moved >= 0) state.sel.clip = moved;
  mixDirty();
  ensureSegments();
  emit('project', { panels: ['clips', 'text'], select: true });
  renderList(); renderDetail(); renderMosaic();
}

// ══ 제품 정보 → 자막 (v14) ═════════════════════════════
let prodRunning = false;

function prodStatus(msg, type = '') {
  const box = $('#prodStatus', pane);
  if (!box) return;
  box.classList.remove('hidden', 'ok', 'err', 'warn');
  if (!msg) { box.classList.add('hidden'); box.textContent = ''; return; }
  if (type) box.classList.add(type);
  box.textContent = msg;
}

// ── 비슷한 영상 찾기 (상품명 → 중국어 → 4개 플랫폼) ─────────
function simFields() {
  return {
    ko: $('#simKo', pane),
    zh: $('#simZh', pane),
    go: $('#simGo', pane),
    copy: $('#simCopy', pane),
  };
}

/** 상품명·중국어를 프로젝트에 저장합니다(앱을 닫아도 남음). */
function syncSimilarToProject() {
  const p = state.project;
  const f = simFields();
  if (!p || !f.ko) return;
  p.similar = { ko: (f.ko.value || '').trim(), zh: (f.zh ? f.zh.value || '' : '').trim() };
  persist();
}

/** 4개 버튼의 주소를 지금 검색어로 맞춥니다. 검색어가 없으면 눌리지 않게 둡니다. */
function updateSimLinks() {
  const f = simFields();
  if (!f.ko) return;
  const links = similarLinks(f.ko.value, f.zh ? f.zh.value : '');
  for (const l of links) {
    const a = $(`.sim-link[data-sim="${l.id}"]`, pane);
    if (!a) continue;
    const ready = !!l.query;
    a.href = ready ? l.url : '#';
    a.target = '_blank';
    a.rel = 'noopener';
    a.classList.toggle('off', !ready);
    a.setAttribute('aria-disabled', ready ? 'false' : 'true');
    a.title = ready ? l.url : '검색어를 먼저 입력하세요';
  }
}

function syncSimilarForm() {
  const p = state.project;
  if (!p || !pane) return;
  const s = p.similar || {};
  const f = simFields();
  if (!f.ko) return;
  // 저장된 값이 없으면 '제품 정보 → 제품명'을 그대로 가져와 바로 변환할 수 있게 합니다.
  if (document.activeElement !== f.ko) f.ko.value = s.ko || (p.product && p.product.name) || '';
  if (f.zh && document.activeElement !== f.zh) f.zh.value = s.zh || '';
  updateSimLinks();
}

async function runSimilarConvert() {
  const f = simFields();
  if (!f.ko) return;
  const ko = (f.ko.value || '').trim();
  const status = $('#simStatus', pane);
  if (!ko) {
    emit('toast', { msg: '상품명을 먼저 입력해 주세요.', type: 'err' });
    f.ko.focus();
    return;
  }
  const btn = f.go;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '변환 중…';
  if (status) { status.classList.remove('hidden'); status.textContent = '중국어로 바꾸는 중…'; }
  try {
    const { zh, via } = await toChineseKeyword(ko);
    if (f.zh) f.zh.value = zh;
    syncSimilarToProject();
    updateSimLinks();
    if (status) status.textContent = `'${ko}' → ${zh}${via === 'gemini' ? ' (Gemini)' : ' (무료 번역)'}`;
    emit('toast', { msg: `중국어 검색어: ${zh}`, type: 'ok' });
  } catch (e) {
    if (status) status.textContent = '중국어로 바꾸지 못했습니다: ' + (e.message || e);
    emit('toast', { msg: '중국어 변환 실패: ' + (e.message || e), type: 'err' });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function bindSimilarPanel() {
  const f = simFields();
  if (!f.ko) return;
  f.go.addEventListener('click', () => runSimilarConvert());
  f.ko.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runSimilarConvert(); }
  });
  const onEdit = () => { syncSimilarToProject(); updateSimLinks(); };
  f.ko.addEventListener('input', onEdit);
  if (f.zh) f.zh.addEventListener('input', onEdit);
  if (f.copy) {
    f.copy.addEventListener('click', async () => {
      const ok = await copyText(f.zh.value.trim());
      emit('toast', ok
        ? { msg: '중국어 검색어를 복사했습니다.', type: 'ok' }
        : { msg: '복사하지 못했습니다. 입력란에서 직접 복사해 주세요.', type: 'err' });
    });
  }
  const box = $('.sim-links', pane);
  if (box) {
    box.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-sim]');
      if (!a) return;
      updateSimLinks();   // 주소를 최신 검색어로 맞춘 뒤 기본 이동
      const link = similarLinks(f.ko.value, f.zh ? f.zh.value : '').find((l) => l.id === a.dataset.sim);
      if (!link || !link.query) {
        e.preventDefault();
        emit('toast', { type: 'err', msg: ['xhs', 'douyin'].includes(a.dataset.sim)
          ? '먼저 [중국어로]를 누르거나 중국어를 직접 입력해 주세요.'
          : '상품명을 먼저 입력해 주세요.' });
        return;
      }
      const ok = await copyText(link.query);
      emit('toast', ok
        ? { msg: `'${link.query}' 복사 완료 — 새 창에서 검색합니다.`, type: 'ok' }
        : { msg: '검색어 복사는 막혔지만 새 창에서 검색은 그대로 열립니다.', type: 'err' });
    });
  }
}

function syncProductForm() {
  const p = state.project;
  if (!p || !pane) return;
  const prod = p.product || {};
  const map = { prodName: prod.name || '', prodUrl: prod.url || '', prodNotes: prod.notes || '' };
  for (const [id, v] of Object.entries(map)) {
    const el = $(`#${id}`, pane);
    if (el && document.activeElement !== el) el.value = v;
  }
  const ks = $('#prodKeyState', pane);
  if (ks) ks.textContent = loadAiSettings().apiKey ? 'Gemini 키 있음 · 영상 화면까지 보고 자막' : '키 없음 · 기본 후기 자막(영상 분석은 키 필요)';
  renderPlanCard(p.shopPlan);
}

function saveProductForm() {
  const p = state.project;
  if (!p) return;
  p.product = {
    name: ($('#prodName', pane).value || '').trim(),
    url: ($('#prodUrl', pane).value || '').trim(),
    notes: $('#prodNotes', pane).value || '',
  };
  persist();
  syncProductForm();
}

function renderProdLines(lines, hint = '') {
  const box = $('#prodLines', pane);
  const hb = $('#prodHint', pane);
  if (hb) {
    hb.classList.toggle('hidden', !hint);
    hb.textContent = hint || '';
  }
  if (!box) return;
  if (!lines || !lines.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.classList.remove('hidden');
  box.innerHTML = lines.map((l, i) => (
    `<div class="prod-line"><b>${i + 1}</b><span>${escapeHtml(l).replace(/\n/g, '<br>')}</span></div>`
  )).join('');
}

/** 제품 정보 세 칸이 모두 비었는지 — 비었으면 영상·사진 장면으로 자막을 만듭니다. */
function productInfoEmpty(p) {
  const prod = (p && p.product) || {};
  return !prod.name && !prod.notes && !prod.url;
}

// ══ 쇼핑 숏폼 기획서 1~9번 (2026-12-01 지침) ═══════════
const PLAN_SECTION_TITLES = [
  '타깃 고객의 핵심 구매 고민 3가지',
  '이번 영상의 핵심 후킹 및 추천 자막 2개',
  '확보해야 할 핵심 영상 클립 4가지',
  '샤오홍슈·더우인 중국어 검색어 8개',
  '구매전환을 위한 15초 편집 타임라인',
  '한눈에 보는 최종 편집 순서',
  '타깃 맞춤 편집 팁 3가지',
  '실제 다운로드 소스 체크리스트',
  '광고 표현 및 비포애프터 주의사항',
];

const nl2br = (s) => escapeHtml(String(s == null ? '' : s)).replace(/\n/g, '<br>');

function planRow(label, value, cls = '') {
  if (!value) return '';
  return `<div class="plan-row ${cls}"><i>${escapeHtml(label)}</i><span>${nl2br(value)}</span></div>`;
}

/** 기획서 카드 — 1~9번 섹션 + 복사·타임라인 적용 */
function planRanges(plan) {
  let acc = 0;
  return (plan.timeline || []).map((t) => {
    const a = acc;
    acc = Math.round((acc + (Number(t.dur) || 0)) * 10) / 10;
    const f = (n) => String(Math.round(n * 10) / 10).replace(/\.0$/, '');
    return `${f(a)}~${f(acc)}`;
  }).join(' / ');
}

function renderPlanCard(plan) {
  const box = $('#shopPlan', pane);
  if (!box) return;
  if (!plan) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const viaLabel = { gemini: 'Gemini 작성', offline: '기본 쇼핑 틀' }[plan.via] || '기본 쇼핑 틀';
  const pains = plan.pains || [];
  const chosen = Number(plan.chosen) || 0;
  const sec = (n, body) => `<section class="plan-sec"><h4>${n}. ${escapeHtml(PLAN_SECTION_TITLES[n - 1])}</h4>${body}</section>`;

  const hook = plan.hook || {};
  const s1 = sec(1, `
    ${pains.map((p, i) => `<div class="plan-row"><i>${['①', '②', '③'][i]}</i><span>${escapeHtml(p)}</span></div>`).join('')}
    <div class="plan-pick">선정 ${['①', '②', '③'][chosen]} ${escapeHtml(pains[chosen] || '')}</div>
    <div class="plan-row"><i>선정 이유</i><span>${nl2br(plan.reason || '')}</span></div>
    <div class="plan-row"><i>타깃</i><span>${escapeHtml(plan.audience || '')}</span></div>`);

  const s2 = sec(2, `
    ${planRow('후킹 방향', hook.direction)}
    ${planRow('영상 구도', hook.shot)}
    <div class="plan-caps"><span class="plan-cap">${nl2br(hook.sub1)}</span><span class="plan-cap">${nl2br(hook.sub2)}</span></div>`);

  const s3 = sec(3, (plan.clips || []).map((c, i) => `
      <div class="plan-clip">
        <div class="plan-clip-head"><b>클립 ${i + 1}</b> ${escapeHtml(clipTitle(c))}<em>${escapeHtml(c.len || '')} · ${escapeHtml(c.at || '')}</em></div>
        ${planRow('필요한 영상', c.need)}
        ${planRow('찾을 장면', c.find)}
        ${planRow('효과', c.effect)}
      </div>`).join(''));

  const s4 = sec(4, `<div class="plan-searches">${(plan.searches || []).map((s, i) => `
      <div class="plan-search"><b>${i + 1}. ${escapeHtml(s.zh)}</b><span>${escapeHtml(s.ko || '')}</span><em>${escapeHtml(s.scene || '')}</em></div>`).join('')}</div>`);

  const s5 = sec(5, `<div class="plan-beats">${(plan.timeline || []).map((t) => `
      <div class="plan-beat">
        <div class="plan-beat-head"><b>${escapeHtml(t.at || '')}</b><span>${escapeHtml(t.label || '')}</span><em>${escapeHtml(t.clip || '')}</em></div>
        ${planRow('장면', t.scene)}
        ${planRow('자막', t.sub, 'cap')}
        ${planRow('TTS', `“${t.tts || ''}”`)}
        ${planRow('효과음', t.sfx)}
        ${planRow('효과', t.fx)}
      </div>`).join('')}</div>`);

  const s6 = sec(6, `<pre class="plan-order">${escapeHtml((plan.order || []).join('\n'))}</pre>`);
  const s7 = sec(7, `<ol class="plan-list">${(plan.tips || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ol>`);
  const s8 = sec(8, `<ul class="plan-check">${(plan.checklist || []).map((t) => `<li>☐ ${escapeHtml(t)}</li>`).join('')}</ul>`);
  const s9 = sec(9, `<ul class="plan-list">${(plan.cautions || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>`);

  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="plan-head">
      <b>🧭 쇼핑 숏폼 기획서</b>
      <span class="plan-tag">${escapeHtml(plan.name || '')} · ${planSeconds(plan)}초</span>
      <span class="grow"></span>
      <button class="btn tiny" data-plan="copy" type="button">복사</button>
      <button class="btn tiny primary" data-plan="apply" type="button">타임라인 적용</button>
      <button class="btn tiny ghost" data-plan="toggle" type="button">접기</button>
    </div>
    <div class="plan-note">${escapeHtml(viaLabel)} · 4구간 ${planRanges(plan)} · 자막은 한 줄 10자 이내</div>
    <div class="plan-body">${s1}${s2}${s3}${s4}${s5}${s6}${s7}${s8}${s9}</div>`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) { return false; }
  }
}

function onPlanClick(e) {
  const b = e.target.closest('[data-plan]');
  if (!b) return;
  const act = b.dataset.plan;
  const plan = state.project && state.project.shopPlan;
  if (act === 'toggle') {
    const body = $('#shopPlan .plan-body', pane);
    if (!body) return;
    const hidden = body.classList.toggle('hidden');
    b.textContent = hidden ? '펼치기' : '접기';
    return;
  }
  if (!plan) { prodStatus('기획서가 없습니다. [기획서 보기]를 먼저 눌러 주세요.', 'err'); return; }
  if (act === 'copy') {
    copyText(planToText(plan)).then((ok) => {
      emit('toast', { msg: ok ? '쇼핑 숏폼 기획서를 복사했습니다. 붙여 넣어 쓰세요.' : '복사하지 못했습니다. 기획서를 직접 선택해 복사해 주세요.', type: ok ? 'ok' : 'err' });
    });
    return;
  }
  if (act === 'apply') applyShopPlanNow(plan, { play: true, ad: !productInfoEmpty(state.project) });
}

/** 지금 프로젝트에 기획서 4구간을 적용합니다. */
function applyShopPlanNow(plan, { play: playAfter = false, ad = true } = {}) {
  const p = state.project;
  if (!p || !p.clips.length) { prodStatus('사진·영상을 먼저 올려 주세요. 올린 컷을 4구간에 나눠 앉힙니다.', 'err'); return null; }
  const sum = applyPlanToProject(plan, { ad, target: fitTargetNow() });
  if (!sum) { prodStatus('타임라인을 만들지 못했습니다.', 'err'); return null; }
  emit('project', { panels: ['clips', 'text', 'audio'], select: false });
  // 적용 뒤에는 기획서 본문을 접어 편집 컨트롤을 바로 볼 수 있게 합니다(헤더에서 다시 펼침).
  const body = $('#shopPlan .plan-body', pane);
  if (body) {
    body.classList.add('hidden');
    const tg = $('#shopPlan [data-plan="toggle"]', pane);
    if (tg) tg.textContent = '펼치기';
  }
  syncFitTargetUI();
  prodStatus(
    `기획서 4구간을 타임라인에 앉혔습니다 — 총 ${sum.seconds}초(목표 ${fitTargetNow()}초) · 컷 ${sum.clips}개 · 자막 ${sum.segments}개 · 효과음 ${sum.sfx}개.`
    + (sum.slow ? ` 영상이 짧아 느리게(0.8배속 아래) 보이는 컷 ${sum.slow}개는 사진·컷을 더 올리면 자연스러워져요.` : ''),
    'ok',
  );
  if (playAfter) { seek(0); setTimeout(() => { play().catch(() => {}); }, 240); }
  return sum;
}

/** 기획서만 만들기 — 제품명 + (있으면) 메모·사이트로 1~9번 전체 */
async function makeShoppingPlan() {
  if (prodRunning) return null;
  const btn = $('#shopPlanBtn', pane);
  prodRunning = true;
  if (btn) { btn.disabled = true; btn.textContent = '기획서 쓰는 중…'; }
  try {
    return await buildPlanCore();
  } finally {
    prodRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = '🧭 쇼핑 숏폼 기획서 (1~9번) 보기'; }
  }
}

/** 기획서 생성 본체(버튼 잠금 없이) — 자동 릴스와 [기획서 보기]가 같이 씁니다. */
async function buildPlanCore() {
  const p = state.project;
  if (!p) return null;
  saveProductForm();
  const prod = p.product || {};
  if (!prod.name && !prod.notes && !prod.url) {
    prodStatus('상품명을 먼저 적어 주세요. 상품명만 있으면 기획서 1~9번과 목표 길이 타임라인을 만듭니다.', 'err');
    return null;
  }
  prodStatus('쇼핑 숏폼 기획서(1~9번)를 만드는 중…', 'warn');
  try {
    let siteText = '';
    if (prod.url) {
      const m = await import('../productcopy.js');
      const r = await m.fetchSiteText(prod.url, { timeout: 9000 });
      if (r.ok) siteText = r.text;
    }
    const { plan, via, notice } = await generateShoppingPlan({
      name: prod.name, notes: prod.notes, siteText, target: fitTargetNow(),
      onStatus: (m) => prodStatus(m, 'warn'),
    });
    p.shopPlan = plan;
    persist();
    renderPlanCard(plan);
    prodStatus(
      `${via === 'gemini' ? 'Gemini가 쓴' : '기본 틀로 만든'} 쇼핑 기획서 1~9번입니다 — 고민 3가지 · 클립 4가지 · 중국어 검색어 8개 · ${planSeconds(plan)}초 4구간 타임라인.${notice ? ` ${notice}` : ''}`,
      via === 'gemini' ? 'ok' : 'warn',
    );
    return plan;
  } catch (e) {
    prodStatus(e.message || '기획서를 만들지 못했습니다.', 'err');
    return null;
  }
}

/** 영상·사진 장면 분석용 재료 — 파일명·프로젝트 제목을 힌트로 넘깁니다. */
function visualHints(p) {
  return {
    clipNames: (p.clips || []).map((c) => c.name || ''),
    kinds: (p.clips || []).map((c) => c.kind || ''),
    title: p.name && p.name !== '새 릴스' ? p.name : '',
  };
}

function setProdBusy(on, label) {
  prodRunning = on;
  const r = $('#prodOneReel', pane);
  const c = $('#prodOneCarousel', pane);
  const m = $('#prodMake', pane);
  [r, c, m].forEach((b) => { if (b) b.disabled = on; });
  if (r) r.textContent = on ? (label || '만드는 중…') : '⚡ 릴스 자동 만들기';
  if (m) m.textContent = on ? '만드는 중…' : '✍ 자막만 생성하기';
}

/**
 * 자막 생성 파이프라인 (v19) — '자막만 생성하기'와 '릴스 자동 만들기'가 같은 엔진을 씁니다.
 *  · 예전에는 릴스 자동 만들기가 상품명이 있으면 쇼핑 기획서의 15초 4구간으로 갈아타서,
 *    목표 길이가 20초여도 15초로 돌아가고 컷이 4개로 줄었습니다. 이제 두 버튼 모두
 *    generateProductCopy(장면까지 보고 쓰는 후기형 자막) + applyCaptions(자막·나레이션 동시 교체)를 씁니다.
 *  1) fit=true  → 목표 총 길이(저장값, 예: 20초)에 먼저 맞춤
 *  2) 4.5초 넘는 긴 영상은 약 3초 컷으로 분할(총 길이는 그대로, 컷 수만 늘림)
 *  3) 컷 수만큼 자막 생성 → 자막·나레이션을 같은 내용으로 함께 교체
 *  4) extras=true → 모션·전환·디자인·효과음
 *  5) 나레이션 TTS를 자막과 1:1로
 */
async function runCaptionPipeline({ fit = false, extras = false, withTts = true } = {}) {
  const p = state.project;
  if (!p) return { ok: false };
  saveProductForm();
  const emptyInfo = productInfoEmpty(p);
  const target = fitTargetNow();
  let cutNote = '';

  // 1) 목표 총 길이 — 저장된 목표(예: 20초)를 그대로 씁니다. 15초로 되돌리지 않습니다.
  if (fit) {
    try { autoFitCuts(target, { silent: true }); } catch (e) { console.warn(e); }
  }

  // 2) 긴 영상은 약 3초 컷으로 — 총 길이는 그대로, 자막·나레이션이 컷 수에 1:1로 들어갑니다.
  try {
    if (longClipCount() > 0) {
      const cr = await autoSplitLongClips({ onStatus: (m) => prodStatus(m, 'warn') });
      if (cr.added > 0) {
        cutNote = ` · 긴 영상 ${cr.split}개를 3초 컷으로 ${cr.added}칸 나눔`;
        emit('project', { panels: ['clips', 'text'], select: false });
      }
    }
  } catch (e) { console.warn('자동 컷 분할 실패', e); }

  // 3) 자막 — 두 버튼이 같은 프롬프트·같은 컷 수 분배를 씁니다.
  const res = await generateProductCopy({
    name: p.product.name, url: p.product.url, notes: p.product.notes, cuts: p.clips.length,
    ...visualHints(p),
    onStatus: (m) => prodStatus(m, 'warn'),
  });
  if (!res.lines || !res.lines.length) return { ok: false, notice: res.siteNotice || SITE_BLOCKED_NOTICE };
  const n = applyCaptions(res.lines, { title: res.title, badge: res.badge });
  if (p.ad && !emptyInfo) p.ad.on = true;   // 제품 정보로 만든 릴스는 광고(제휴) 고지를 기본으로 켬
  renderProdLines(res.lines, res.hint);

  // 4) 모션·전환·디자인·효과음 (릴스 자동 만들기)
  if (extras) {
    try {
      autoAssignMotions(p.clips, { force: true });
      // 한 장면을 이어 자른 컷(splitCont)은 페이드를 넣지 않습니다(깜빡임 방지).
      p.clips.forEach((c, i) => { if (i > 0 && !c.splitCont && (!c.transition || c.transition === 'cut')) c.transition = 'fade'; });
    } catch (e) { console.warn(e); }
    try { applyDesignSet(loadAiSettings().design || 'neon'); } catch (e) { console.warn(e); }
    p.audio.sfx = [];
    const addSfx = (key, t, volume) => p.audio.sfx.push({ id: uid('sfx'), key, t: Math.max(0, Math.round(t * 100) / 100), volume });
    addSfx('jjan', 0.08, 85);
    for (let i = 1; i < p.clips.length; i++) {
      if (i > 7) break;                       // 8컷이 넘으면 앞에서부터 8개만(소리가 겹치지 않게)
      addSfx('swish', clipStart(i), 65);
    }
    p.audio.sfx.sort((a, b) => a.t - b.t);
  }

  ensureSegments();
  mixDirty();
  persist();
  emit('project', { panels: ['clips', 'text', 'audio'], select: false });

  // 5) 나레이션 — 자막과 1:1로 한 목소리. 자막을 갈아치웠으므로 옛 대본 음성은 이미 함께 비워졌습니다.
  let ttsNote = '';
  if (withTts && loadAiSettings().apiKey) {
    prodStatus('나레이션을 자막과 1:1로 만드는 중…', 'warn');
    try {
      const r = await buildNarration({ mode: 'all', onProgress: (m) => prodStatus(m, 'warn') });
      ttsNote = r && (r.ok || r.total) ? ` · 나레이션 ${r.ok || r.total}개(1:1)` : ' · 나레이션 그대로';
    } catch (e) { ttsNote = ` · 나레이션 실패(${e.message || e})`; }
  } else if (withTts) {
    ttsNote = ' · 나레이션은 3번에서 Gemini 키로 만들 수 있어요';
  }

  emit('project', { panels: ['clips', 'text', 'audio'], select: false });
  return {
    ok: true, res, count: n, cutNote, ttsNote, target, emptyInfo,
    total: Math.round(totalDuration() * 10) / 10,
    clips: p.clips.length,
    via: { gemini: 'Gemini', 'local+site': '사이트 본문', local: '메모', video: '영상·사진 화면(Gemini)', default: '기본 후기 틀' }[res.via] || res.via,
  };
}

/**
 * 제품 정보만으로 릴스 한 번에 만들기(v19)
 *  목표 총 길이 → 긴 영상 3초 컷 → 자막(자막만 생성하기와 동일 엔진) → 모션·디자인·효과음 → 나레이션 → 재생
 */
async function oneClickReel() {
  if (prodRunning) return;
  const p = state.project;
  if (!p.clips.length) { prodStatus('사진·영상을 먼저 올려 주세요. 올린 컷 수만큼 자막을 만듭니다.', 'err'); return; }
  setProdBusy(true, '자동 편집 중…');
  prodStatus(`목표 ${fitTargetNow()}초에 맞춰 자막·나레이션·효과음을 한 번에 세팅하는 중…`, 'warn');
  try {
    const r = await runCaptionPipeline({ fit: true, extras: true, withTts: true });
    if (!r.ok) { prodStatus(r.notice || '자막을 만들지 못했습니다.', 'err'); return; }
    prodStatus(
      `릴스 자동 세팅 완료 — 목표 ${r.target}초 · 실제 ${r.total}초 · 컷 ${r.clips}개${r.cutNote} · 자막 ${r.count}개${r.ttsNote}. 바로 재생해 보고 2·3번에서 고치세요.`,
      'ok',
    );
    emit('toast', { msg: `릴스 자동 세팅 완료 — ${r.total}초 · 자막 ${r.count}개${r.ttsNote}`, type: 'ok' });
    seek(0);
    setTimeout(() => { play().catch(() => {}); }, 320);
  } catch (e) {
    prodStatus(e.message || '자동 세팅에 실패했습니다.', 'err');
  } finally {
    setProdBusy(false);
  }
}

/** 제품 정보 → 자막까지 채운 뒤 4번 탭에서 캐러셀 카드 만들기 */
async function oneClickCarousel() {
  if (prodRunning) return;
  const p = state.project;
  if (!p.clips.length) { prodStatus('사진·영상을 먼저 올려 주세요.', 'err'); return; }
  saveProductForm();
  setProdBusy(true, '만드는 중…');
  try {
    const hasText = (p.segments || []).some((sg) => String(sg.subtitle || '').trim());
    if (!hasText) {
      prodStatus(productInfoEmpty(p) ? '제품 정보 없이 올린 장면으로 카드 자막을 만드는 중…' : '카드에 넣을 자막을 먼저 만드는 중…', 'warn');
      const res = await generateProductCopy({
        name: p.product.name, url: p.product.url, notes: p.product.notes, cuts: p.clips.length,
        ...visualHints(p),
        onStatus: (m) => prodStatus(m, 'warn'),
      });
      if (res.lines && res.lines.length) {
        applyCaptions(res.lines, { title: res.title, badge: res.badge });
        renderProdLines(res.lines, res.hint);
      }
    }
    emit('project', { panels: ['clips', 'text', 'audio'], select: false });
    const tab = document.querySelector('.tab[data-tab="export"]');
    if (tab) tab.click();
    setTimeout(() => {
      const b = document.querySelector('#carFromClips');
      if (b) b.click();
      else emit('toast', { msg: '캐러셀 버튼을 찾지 못했습니다. 4번 내보내기에서 [지금 릴스 컷으로 카드 만들기]를 눌러 주세요.', type: 'err' });
    }, 260);
    prodStatus('4번 내보내기에서 캐러셀 카드를 만듭니다.', 'ok');
  } catch (e) {
    prodStatus(e.message || '캐러셀을 만들지 못했습니다.', 'err');
  } finally {
    setProdBusy(false);
  }
}

async function makeProductCaptions() {
  if (prodRunning) return;
  const p = state.project;
  if (!p) return;
  if (!p.clips.length) { prodStatus('사진·영상을 먼저 올려 주세요. 컷 수만큼 자막을 만듭니다.', 'err'); return; }
  saveProductForm();
  const emptyInfo = productInfoEmpty(p);
  const btn = $('#prodMake', pane);
  prodRunning = true;
  if (btn) { btn.disabled = true; btn.textContent = '자막 만드는 중…'; }
  prodStatus(emptyInfo ? '제품 정보 없이 올린 영상·사진 장면으로 자막을 만드는 중…' : '제품 정보로 자막을 만드는 중…', 'warn');
  try {
    // '릴스 자동 만들기'와 같은 엔진 — 컷 길이는 건드리지 않고(자막만) 길이 목표는 그대로 둡니다.
    const withTts = !($('#prodTts', pane) && !$('#prodTts', pane).checked);
    const r = await runCaptionPipeline({ fit: false, extras: false, withTts });
    if (!r.ok) { prodStatus(r.notice || '자막을 만들지 못했습니다.', 'err'); return; }
    prodStatus(
      `자막 ${r.count}개를 ${r.via} 기준으로 만들었습니다${r.cutNote} · 총 ${r.total}초${r.ttsNote}`
      + `${r.res.siteNotice ? ` · ${r.res.siteNotice}` : ''}`,
      r.res.siteNotice ? 'warn' : 'ok',
    );
    if (withTts && !loadAiSettings().apiKey) {
      emit('toast', { msg: '자막은 새로 넣었습니다. 나레이션 목소리를 만들려면 5번 AI 세팅에 Gemini 키를 넣어 주세요(지금은 옛 음성과 어긋나지 않게 비워 두었습니다).', type: 'warn' });
    }
  } catch (err) {
    prodStatus(err.message || '자막을 만들지 못했습니다.', 'err');
  } finally {
    prodRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = '✍ 자막만 생성하기'; }
  }
}

export function refreshClips() { renderList(); renderDetail(); renderMosaic(); renderFx(); renderSceneTable(); syncProductForm(); syncSimilarForm(); syncFitTargetUI(); renderSceneCut(); }
export function setSelectedClip(i) {
  state.sel.clip = i;
  renderList(); renderDetail(); renderMosaic(); renderFx(); renderSceneTable();
}

/**
 * 미리보기에서 블러 박스를 끌어 옮길 때, 패널의 슬라이더·숫자를 같이 따라오게 합니다.
 * (패널을 통째로 다시 그리지 않아 드래그가 끊기지 않습니다)
 */
export function syncMosaicControls(values = {}) {
  if (!pane) return;
  const box = $('#mosaicBox', pane);
  if (!box) return;
  for (const key of ['x', 'y']) {
    if (values[key] == null) continue;
    const v = Math.round(Number(values[key]));
    const input = box.querySelector(`input[data-mos="${key}"]`);
    if (input) input.value = String(v);
    const label = box.querySelector(`[data-moval="${key}"]`);
    if (label) label.textContent = `${v}%`;
  }
}

// ── 여러 영상 짜집기 — AI 장면 분할·중복 제거·목표 초수 선택 (v23) ─────────
//  예나님 지시(2026-12-14): "여러 개를 연달아 붙이지 말고, 영상을 분할로 선택해서 필요한 내용만,
//  중복되지 않게. 제품이 뭔지·사람들 고민이 뭔지 먼저 보고 그걸 해결하는 내용으로 자막까지."
let scRunning = false;
let scSig = '';

function scEl(id) { return pane ? $(`#${id}`, pane) : null; }

function scStatus(msg, type = '') {
  const el = scEl('scStatus');
  if (!el) return;
  if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.classList.remove('hidden');
  el.className = `ai-status ${type}`.trim();
  el.textContent = msg;
}

function scBusy(on, label) {
  const a = scEl('scAnalyze');
  const b = scEl('scApply');
  if (a) { a.disabled = on; a.textContent = on ? (label || '분석 중…') : '① 장면 쪼개서 분석'; }
  if (b && on) b.disabled = true;
  if (!on && b) b.disabled = !(state.project.sceneCut && (state.project.sceneCut.picks || []).length);
}

function bindSceneCut() {
  const card = scEl('scCard');
  if (!card) return;
  $('#scAnalyze', pane).addEventListener('click', () => runSceneAnalyze());
  $('#scApply', pane).addEventListener('click', () => runSceneApply());
  $('#scTgl', pane).addEventListener('click', () => {
    const hidden = card.classList.toggle('collapsed');
    $('#scTgl', pane).textContent = hidden ? '펼치기' : '접기';
  });
  $('#scTargets', pane).addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sct]');
    if (!btn) return;
    const sec = Number(btn.dataset.sct);
    setFitTarget(sec);
    syncFitTargetUI();
    if (state.project.sceneCut) {
      repick({ target: sec });
      scStatus(`목표를 ${sec}초로 바꿔 다시 골랐습니다. [② 고른 컷으로 다시 담기]를 누르면 타임라인에 반영됩니다.`, 'warn');
    }
    renderSceneCut(true);
  });
  const host = scEl('scCards');
  host.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest('[data-cut]');
    if (!el) return;
    e.preventDefault();
    el.click();
  });
  host.addEventListener('click', async (e) => {
    if (scRunning) return;
    const swap = e.target.closest('[data-swap]');
    const cardEl = e.target.closest('[data-cut]');
    if (!cardEl) return;
    const sc = state.project.sceneCut;
    if (!sc) return;
    if (swap) {
      e.stopPropagation();
      const idx = (sc.picks || []).findIndex((p) => p.cutId === cardEl.dataset.cut);
      if (idx < 0) return;
      const before = sc.picks[idx].label;
      swapPick(idx);
      const after = sc.picks[idx] && sc.picks[idx].label;
      scStatus(`장면을 바꿨습니다${after ? ` — ${after}` : ''}${before ? ` (이전: ${before})` : ''}. [②]를 누르면 타임라인에 반영됩니다.`, 'warn');
      renderSceneCut(true);
      return;
    }
    const id = cardEl.dataset.cut;
    const s = toggleCut(id);
    if (s) {
      scStatus(`컷을 ${sc.videos.some((v) => (v.cuts || []).some((c) => c.id === id && c.manual === 'out')) ? '뺐습니다' : '넣었습니다'} — 지금 ${s.picks}컷 ${s.seconds}초. [②]를 누르면 타임라인에 반영됩니다.`, 'warn');
      renderSceneCut(true);
    }
  });
}

function scChips(label, list, cls = '') {
  if (!list || !list.length) return '';
  return `<div class="sc-chiprow ${cls}"><b>${escapeHtml(label)}</b>${list.map((x) => `<span>${escapeHtml(x)}</span>`).join('')}</div>`;
}

/** 장면 카드·요약을 그립니다. force=false면 바뀐 게 없을 때 그리지 않습니다(타이핑 중 깜빡임 방지). */
function renderSceneCut(force = false) {
  const host = scEl('scCards');
  if (!host) return;
  const sc = state.project.sceneCut;
  const briefEl = scEl('scBrief');
  const sumEl = scEl('scSummary');
  const applyBtn = scEl('scApply');
  if (!sc) {
    host.innerHTML = '';
    if (briefEl) briefEl.innerHTML = '';
    if (sumEl) sumEl.classList.add('hidden');
    if (applyBtn) applyBtn.disabled = true;
    scSig = '';
    return;
  }
  const picks = sc.picks || [];
  const all = sc.videos.flatMap((v) => v.cuts || []);
  const sig = [sc.createdAt, sc.target, picks.map((p) => p.cutId).join(','), all.map((c) => `${c.id}:${c.manual || ''}:${c.label}`).join('|')].join('#');
  if (applyBtn) applyBtn.disabled = !picks.length;
  if (!force && sig === scSig) return;
  scSig = sig;

  if (briefEl) {
    const b = sc.brief || {};
    const pains = b.pains || [];
    const solves = b.solves || [];
    briefEl.innerHTML = `
      <div class="sc-brief-head"><b>${escapeHtml(b.name || state.project.product.name || '제품')}</b><span>${escapeHtml(b.oneLine || '')}</span></div>
      ${scChips('고민', pains)}
      ${scChips('해결', solves)}
      ${pains.length || solves.length ? '' : '<div class="sc-chiprow empty"><b>고민·해결</b><span>제품 정보의 메모에 고민·특장점을 적으면 그 문장으로 후킹을 만듭니다</span></div>'}
    `;
  }

  const pickedOrder = new Map();
  picks.forEach((p, i) => pickedOrder.set(p.cutId, i + 1));
  const usedByBeat = {};
  picks.forEach((p) => { usedByBeat[p.beat] = (usedByBeat[p.beat] || 0) + 1; });

  host.innerHTML = sc.videos.map((v, vi) => {
    const cuts = v.cuts || [];
    const used = cuts.filter((c) => pickedOrder.has(c.id)).length;
    return `
      <div class="sc-video">
        <div class="sc-video-head">
          <b>영상 ${vi + 1}</b>
          <span>${escapeHtml(v.name || '')}</span>
          <em>${Number(v.dur || 0).toFixed(1)}초 · ${cuts.length}컷 · ${used}컷 선택</em>
        </div>
        <div class="sc-grid">
          ${cuts.map((c) => {
            const ord = pickedOrder.get(c.id);
            const dup = !!c.dupOf;
            return `
              <div class="sc-cut${ord ? ' on' : ''}${dup ? ' dup' : ''}${c.manual === 'out' ? ' off' : ''}" data-cut="${c.id}" role="button" tabindex="0"
                   title="${escapeHtml(`${c.a.toFixed(1)}~${c.b.toFixed(1)}초 · ${c.label || '장면'}${dup ? ' · 중복 장면' : ''}`)}">
                <span class="sc-thumb">
                  ${c.thumb ? `<img src="${c.thumb}" alt="" loading="lazy">` : '<i class="sc-nothumb">?</i>'}
                  ${ord ? `<i class="sc-ord">${ord}</i>` : ''}
                  ${ord ? `<span class="sc-swap" data-swap="1" title="같은 단계의 다른 장면으로">↺</span>` : ''}
                </span>
                <span class="sc-met">
                  <b>${escapeHtml(c.label || (c.ai ? '장면' : '장면 (AI 이름표 없음)'))}</b>
                  <em>${c.a.toFixed(1)}–${c.b.toFixed(1)}초${c.tags && c.tags.length ? ` · ${escapeHtml(c.tags.slice(0, 2).join('·'))}` : ''}</em>
                </span>
                ${dup ? '<span class="sc-badge">중복 제외</span>' : ''}
                ${c.manual === 'out' ? '<span class="sc-badge off">뺌</span>' : ''}
              </div>`;
          }).join('')}
        </div>
      </div>`;
  }).join('');

  if (sumEl) {
    const seconds = Math.round(picks.reduce((a, p) => a + p.dur, 0) * 10) / 10;
    const dup = Number(sc.dup) || all.filter((c) => c.dupOf).length;
    const labeled = Number(sc.labeled) || all.filter((c) => c.ai).length;
    const beatLine = STORY_BEATS
      .map((b) => `${b.short || b.label} ${usedByBeat[b.key] || 0}`)
      .join(' · ');
    sumEl.classList.remove('hidden');
    sumEl.innerHTML = `
      <div><b>목표 ${sc.target}초</b> · 고른 컷 <b>${picks.length}개</b> · 합계 <b>${seconds}초</b></div>
      <div class="sc-beats">${escapeHtml(beatLine)}</div>
      <div class="sc-note">${all.length}컷 중 중복 ${dup}컷 제외${labeled ? ` · AI가 직접 본 장면 ${labeled}컷` : ' · Gemini 키를 넣으면 장면을 직접 보고 고릅니다'}${sc.applied ? ' · 지금 타임라인에 담김' : ''}</div>
      <div class="sc-note">카드를 누르면 컷을 빼고, ↺로 같은 단계의 다른 장면과 바꿉니다. 바꾼 뒤 <b>② 고른 컷으로 다시 담기</b>를 누르면 자막까지 새로 들어갑니다.</div>
    `;
  }
}

async function runSceneAnalyze() {
  if (scRunning) return;
  const p = state.project;
  if (!p.clips.length) { scStatus('영상을 먼저 올려 주세요. 여러 개를 올리면 장면을 골라 짜집기합니다.', 'err'); return; }
  if (!p.clips.some((c) => c.kind === 'video')) { scStatus('이 기능은 영상용입니다. 영상을 올려 주세요(사진은 지금처럼 컷으로 들어갑니다).', 'err'); return; }
  saveProductForm();
  scRunning = true;
  scBusy(true, '① 장면 쪼개는 중…');
  scStatus('제품·고민을 보고 영상 장면을 쪼개는 중…', 'warn');
  try {
    const r = await analyzeProjectScenes({ target: fitTargetNow(), onProgress: (m) => scStatus(m, 'warn') });
    scStatus(
      `${r.videos}개 영상 → ${r.cuts}컷으로 쪼갬 · 중복 ${r.dup}컷 제외`
      + `${r.labeled ? ` · AI가 직접 본 장면 ${r.labeled}컷` : ' · Gemini 키가 없어 화면 지문으로만 골랐습니다'}`
      + ` · 목표 ${r.target}초에 ${r.picks.length}컷(${r.seconds}초) 선택`,
      'ok',
    );
    syncFitTargetUI();
    renderSceneCut(true);
    scBusy(false);
    await runSceneApply();
  } catch (e) {
    scStatus(e.message || '장면을 분석하지 못했습니다.', 'err');
  } finally {
    scRunning = false;
    scBusy(false);
  }
}

async function runSceneApply() {
  const p = state.project;
  const sc = p.sceneCut;
  if (!sc || !(sc.picks || []).length) {
    scStatus('먼저 ① 장면 쪼개서 분석을 눌러 주세요.', 'err');
    return;
  }
  const wasRunning = scRunning;
  scRunning = true;
  scBusy(true, '담는 중…');
  try {
    const tts = scEl('scTts');
    const withTts = !(tts && !tts.checked);
    const r = await applySceneCut({ withTts, onStatus: (m) => scStatus(m, 'warn') });
    scStatus(
      `타임라인에 ${r.clips}컷 · ${r.seconds}초(목표 ${r.target}초) · 자막 ${r.captions}개(1:1) · `
      + `${r.via === 'gemini' ? 'Gemini가 장면 보고 쓴 대사' : '메모 기준 대사'}${r.ttsNote ? ` · ${r.ttsNote}` : ''}`,
      'ok',
    );
    emit('project', { panels: ['clips', 'text', 'audio'], select: true });
    renderSceneCut(true);
    seek(0);
    emit('toast', { msg: `${r.clips}컷 ${r.seconds}초로 담았습니다 — 자막 ${r.captions}개`, type: 'ok' });
  } catch (e) {
    scStatus(e.message || '타임라인에 담지 못했습니다.', 'err');
  } finally {
    scRunning = wasRunning ? true : false;
    scBusy(false);
  }
}
