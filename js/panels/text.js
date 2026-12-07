// panels/text.js — 탭2: 제목 · 배지 · 자막
import { $, $$, clamp, emit, uid, escapeHtml, isFontFile } from '../util.js';
import { state, TEXT_KEYS, TEXT_LABEL, defaultStyle, totalDuration, clipDur, clipStart, activeSegment, persist, mixDirty, posLinked, setPosLink, applyTextPos, applyPosAllSegments, AD_DEFAULT } from '../state.js';
import { syncNarrationToSegments, cleanNarrationTrack, voiceFor, voiceIsStale } from '../narration.js';
import { setSegmentTimes, narrLinked, growSegmentToVoice } from '../linkage.js';
import { fontOptionsHtml, allFonts, addCustomFont, ensureFont, fontInfo } from '../fonts.js';
import { seek, requestRender } from '../player.js';
import { PALETTE, PRESETS } from '../presets.js';
import { TEXT_ANIMS } from '../fx.js';

export { PRESETS };


let pane = null;
let fontBox = null;
let styleCard = null;
let segList = null;
let fontPicker = null;

export function initTextPanel(el) {
  pane = el;
  pane.innerHTML = `
    <div class="sec">
      <div class="sec-head">폰트 <span class="grow"></span>
        <button class="btn tiny" id="addFontBtn" type="button">+ 내 폰트 추가</button>
      </div>
      <input id="fontPicker" type="file" accept=".ttf,.otf,.woff,.woff2" hidden>
      <div class="font-grid" id="fontBox"></div>
      <button class="btn sm block" id="applyAllFonts" type="button" style="margin-top:7px">세 곳 모두 같은 폰트로 통일</button>
      <div class="sec-note" style="margin-top:7px">
        <b>내장 24종</b> — 한글 16종(Jua·Dongle·Gamja Flower·Gaegu·Single Day 등) · 영문 8종(Pacifico·Dancing Script·Caveat 등).
        <b>+ 내 폰트 추가</b>로 직접 가진 <b>.ttf · .otf · .woff2</b>도 올릴 수 있습니다(이 브라우저 IndexedDB에만 저장).
      </div>
    </div>

    <div class="sec">
      <div class="sec-head">글자 디자인 프리셋</div>
      <div class="presets" id="presets"></div>
    </div>

    <div class="sec">
      <div class="sec-head">세부 디자인 <span class="count" id="styleTarget">제목</span></div>
      <div class="seg-btns" id="textTabs">
        ${TEXT_KEYS.map((k) => `<button type="button" data-texttab="${k}">${TEXT_LABEL[k]}</button>`).join('')}
      </div>
      <div class="card" id="styleCard" style="margin-top:8px"></div>
    </div>

    <div class="sec">
      <div class="sec-head">🏷 우측 상단 고지 <span class="count">광고 표기</span></div>
      <div class="card" id="adCard"></div>
    </div>

    <div class="sec">
      <div class="sec-head">⚡ 자막 한 번에 넣기 <span class="count" id="bulkCount"></span></div>
      <div class="card">
        <textarea id="bulkSubs" rows="5" spellcheck="false" placeholder="한 줄에 한 컷씩 자막을 통으로 붙여넣으세요.&#10;예) 공용탕 말고 방 안 온천&#10;예) 문 닫으면 우리만의 탕"></textarea>
        <div class="row" style="margin-top:7px">
          <button class="btn sm" id="bulkLoadBtn" type="button">현재 자막 불러오기</button>
          <span class="grow"></span>
          <button class="btn sm primary" id="bulkApplyBtn" type="button">한 번에 적용</button>
        </div>
        <div class="seg-hint" id="bulkHint">한 줄이 한 컷입니다(빈 줄은 건너뜁니다). 두 줄 자막은 <b>⏎</b>로 표시되니 그대로 두면 두 줄로 들어갑니다. 줄 수가 지금 구간 수보다 많으면 총 길이를 그 줄 수만큼 나눠 구간을 새로 만들고, 적으면 남는 구간의 자막을 비웁니다.</div>
      </div>
    </div>

    <div class="sec">
      <div class="sec-head">구간 제목·배지·자막 <span class="count" id="segCount"></span><span class="grow"></span>
        <button class="btn tiny" id="addSegBtn" type="button">+ 구간 추가</button>
      </div>
      <div class="pos-link-row">
        <label class="switch"><input type="checkbox" id="posLinkTgl" checked> 전체 자막 위치 같이 움직이기</label>
        <span class="grow"></span>
        <button class="btn tiny" id="applyPosAllBtn" type="button">현재 위치를 전체 자막에 적용</button>
      </div>
      <div class="seg-hint" id="posLinkHint">자막을 하나 끌거나 X·Y를 바꾸면 모든 구간 자막이 같은 위치로 일렬 정렬됩니다.</div>
      <div class="seg-list" id="segList"></div>
      <div class="seg-hint">타임라인의 자막 블록을 끌어 옮기거나 양 끝을 끌면 그 블록만 0.1초 단위로 바뀌고, 나레이션도 그 자막만 따라갑니다(다른 줄은 그대로). 미리보기에서 글자를 끌면 위치가 바뀝니다.</div>
    </div>
  `;

  fontBox = $('#fontBox', pane);
  styleCard = $('#styleCard', pane);
  segList = $('#segList', pane);
  fontPicker = $('#fontPicker', pane);
  syncPosLinkUI();
  renderAdCard();
  const adCardEl = $('#adCard', pane);
  adCardEl.addEventListener('input', onAdInput);
  adCardEl.addEventListener('change', onAdInput);
  adCardEl.addEventListener('click', onAdClick);

  $('#addFontBtn', pane).addEventListener('click', () => fontPicker.click());
  fontPicker.addEventListener('change', async () => {
    const f = fontPicker.files && fontPicker.files[0];
    fontPicker.value = '';
    if (!f) return;
    if (!isFontFile(f)) { emit('toast', { msg: 'ttf · otf · woff2 파일만 올릴 수 있습니다.', type: 'err' }); return; }
    try {
      const { family, label } = await addCustomFont(f);
      state.project.texts[state.sel.text].font = family;
      await ensureFont(family, 800);
      renderFonts();
      renderStyleCard();
      emit('toast', { msg: `${label} 폰트를 추가했습니다.`, type: 'ok' });
      afterEdit(['text']);
    } catch (e) {
      emit('toast', { msg: '폰트를 읽지 못했습니다: ' + (e.message || e), type: 'err' });
    }
  });

  $('#applyAllFonts', pane).addEventListener('click', () => {
    const fam = state.project.texts[state.sel.text].font;
    for (const k of TEXT_KEYS) state.project.texts[k].font = fam;
    renderFonts();
    emit('toast', { msg: '제목·배지·자막 폰트를 통일했습니다.', type: 'ok' });
    afterEdit([]);
  });

  fontBox.addEventListener('change', (e) => {
    const key = e.target.dataset.font;
    if (!key) return;
    const family = e.target.value;
    state.project.texts[key].font = family;
    // 고른 그 줄의 미리보기만 바꿔 끼웁니다(선택 상자를 다시 그려 드롭다운이 닫히지 않게)
    const row = e.target.closest('.font-row');
    if (row) paintFontPreview(row, family);
    $('#applyAllFonts', pane) && ensureFont(family, 800).then(() => afterEdit([]));
  });

  $('#textTabs', pane).addEventListener('click', (e) => {
    const b = e.target.closest('[data-texttab]');
    if (!b) return;
    state.sel.text = b.dataset.texttab;
    renderStyleCard();
    emit('select:text', state.sel.text);
  });

  $('#presets', pane).addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    applyPreset(b.dataset.preset);
  });

  styleCard.addEventListener('input', onStyleInput);
  styleCard.addEventListener('change', onStyleInput);
  styleCard.addEventListener('click', onStyleClick);

  $('#bulkLoadBtn', pane).addEventListener('click', loadBulkSubs);
  $('#bulkApplyBtn', pane).addEventListener('click', applyBulkSubs);

  $('#addSegBtn', pane).addEventListener('click', () => {
    const p = state.project;
    const dur = totalDuration() || 4;
    const start = clamp(state.time, 0, Math.max(0, dur - 0.5));
    let end = Math.min(dur, start + 3);
    if (end - start < 0.5) { end = Math.min(dur, start + 1); }
    if (end <= start) { emit('toast', { msg: '구간을 추가할 시간이 부족합니다.', type: 'err' }); return; }
    const seg = { id: uid('seg'), start, end, title: '', badge: '', subtitle: '', pos: {} };
    p.segments.push(seg);
    p.segments.sort((a, b) => a.start - b.start);
    state.sel.segment = seg.id;
    renderSegments();
    afterEdit(['text']);
  });

  segList.addEventListener('click', onSegClick);
  segList.addEventListener('input', onSegInput);
  segList.addEventListener('keydown', (e) => {
    // 제목·자막 칸에서 Enter는 줄바꿈만 (폼 제출·구간 닫힘 없음)
    if (e.key === 'Enter' && e.target.matches && e.target.matches('textarea[data-segfield="title"], textarea[data-segfield="subtitle"]')) {
      e.stopPropagation();
    }
  });

  const linkTgl = $('#posLinkTgl', pane);
  linkTgl.addEventListener('change', () => {
    setPosLink(linkTgl.checked);
    if (linkTgl.checked) {
      const cur = effectivePos(state.sel.text);
      applyPosAllSegments(state.sel.text, cur.x, cur.y);
      emit('toast', { msg: '지금 위치로 모든 구간 자막을 일렬 정렬했습니다.', type: 'ok' });
    } else {
      emit('toast', { msg: '이제 자막을 하나씩 따로 옮길 수 있습니다.' });
    }
    syncPosLinkUI();
    afterEdit([]);
  });
  $('#applyPosAllBtn', pane).addEventListener('click', () => {
    const cur = effectivePos(state.sel.text);
    applyPosAllSegments(state.sel.text, cur.x, cur.y);
    emit('toast', { msg: `${TEXT_LABEL[state.sel.text]} 위치를 모든 구간에 똑같이 적용했습니다.`, type: 'ok' });
    afterEdit([]);
  });

  renderFonts();
  renderPresets();
  renderStyleCard();
  renderSegments();
}

export function renderAdCard() {
  const box = $('#adCard', pane);
  if (!box) return;
  const p = state.project;
  const ad = { ...AD_DEFAULT, ...(p.ad || {}), bg: { ...AD_DEFAULT.bg, ...((p.ad && p.ad.bg) || {}) } };
  const chips = ['광고', '유료광고', '협찬', '제휴'];
  box.innerHTML = `
    <label class="switch" style="margin:0 0 7px"><input type="checkbox" data-ad="on" ${ad.on ? 'checked' : ''}> 우측 상단에 고지 표시</label>
    <div class="row">
      <label>문구</label>
      <input type="text" class="grow" data-ad="text" value="${escapeHtml(ad.text || '광고')}" maxlength="12" placeholder="광고">
    </div>
    <div class="seg-btns" style="margin:0 0 7px">
      ${chips.map((c) => `<button type="button" data-adchip="${c}" class="${ad.text === c ? 'on' : ''}">${c}</button>`).join('')}
    </div>
    <div class="row">
      <label>글자 크기</label>
      <input type="range" class="grow" data-ad="size" min="14" max="90" step="1" value="${ad.size}">
      <span class="val" data-adval="size">${ad.size}px</span>
    </div>
    <div class="row">
      <label>투명도</label>
      <input type="range" class="grow" data-ad="opacity" min="20" max="100" step="1" value="${ad.opacity}">
      <span class="val" data-adval="opacity">${ad.opacity}%</span>
    </div>
    <div class="row">
      <label>오른쪽 여백</label>
      <input type="range" class="grow" data-ad="mx" min="0" max="300" step="2" value="${ad.mx}">
      <span class="val" data-adval="mx">${ad.mx}px</span>
    </div>
    <div class="row">
      <label>위 여백</label>
      <input type="range" class="grow" data-ad="my" min="0" max="400" step="2" value="${ad.my}">
      <span class="val" data-adval="my">${ad.my}px</span>
    </div>
    <div class="row">
      <label>배경 박스</label>
      <label class="switch"><input type="checkbox" data-ad="bg.on" ${ad.bg.on ? 'checked' : ''}> 사용</label>
      <span class="grow"></span>
      <button class="btn tiny ghost" data-adact="reset" type="button">기본값</button>
    </div>
    <div class="sec-note" style="margin:6px 0 0">
      <b>흰색 작은 글자</b>로 안전 여백 안 오른쪽 위에 고정됩니다 — 미리보기·MP4·썸네일이 모두 똑같이 그립니다.
      타임라인의 <b>고지</b> 블록을 끌면 보이는 구간을 바꿀 수 있습니다(기본: 영상 끝까지).
    </div>`;
}

function onAdInput(e) {
  const t = e.target;
  const key = t.dataset.ad;
  if (!key) return;
  const p = state.project;
  if (!p) return;
  p.ad = { ...AD_DEFAULT, ...(p.ad || {}), bg: { ...AD_DEFAULT.bg, ...((p.ad && p.ad.bg) || {}) } };
  const ad = p.ad;
  let val;
  if (t.type === 'checkbox') val = t.checked;
  else if (t.type === 'range' || t.type === 'number') val = Number(t.value);
  else val = t.value;
  if (key === 'bg.on') { ad.bg = { ...ad.bg, on: val }; }
  else if (key === 'text') { ad.text = String(val || '').slice(0, 12); }
  else ad[key] = val;
  const label = pane.querySelector(`[data-adval="${key}"]`);
  if (label) label.textContent = key === 'opacity' ? `${ad[key]}%` : `${ad[key]}px`;
  persist();
  emit('project', { panels: [], select: false });
  requestRender();
}

function onAdClick(e) {
  const chip = e.target.closest('[data-adchip]');
  if (chip) {
    const p = state.project;
    if (!p) return;
    p.ad = { ...AD_DEFAULT, ...(p.ad || {}), bg: { ...AD_DEFAULT.bg, ...((p.ad && p.ad.bg) || {}) } };
    p.ad.text = chip.dataset.adchip;
    p.ad.on = true;
    renderAdCard();
    persist();
    emit('project', { panels: [], select: false });
    requestRender();
    return;
  }
  const act = e.target.closest('[data-adact]')?.dataset.adact;
  if (act === 'reset') {
    const p = state.project;
    if (!p) return;
    p.ad = JSON.parse(JSON.stringify(AD_DEFAULT));
    renderAdCard();
    persist();
    emit('project', { panels: [], select: false });
    requestRender();
    emit('toast', { msg: '고지를 기본값(광고 · 우측 상단)으로 되돌렸습니다.' });
  }
}

function syncPosLinkUI() {
  const tgl = $('#posLinkTgl', pane);
  if (tgl) tgl.checked = posLinked();
  const hint = $('#posLinkHint', pane);
  if (hint) {
    hint.textContent = posLinked()
      ? '자막을 하나 끌거나 X·Y를 바꾸면 모든 구간 자막이 같은 위치로 일렬 정렬됩니다. (제목·배지·자막 각각)'
      : '지금은 구간마다 따로 움직입니다. 위 스위치를 켜면 모든 구간이 함께 정렬됩니다.';
  }
  const btn = $('#applyPosAllBtn', pane);
  if (btn) btn.textContent = `현재 위치를 전체 ${TEXT_LABEL[state.sel.text]}에 적용`;
}

function afterEdit(panels) {
  mixDirty();
  emit('project', { panels, select: false });
  persist();
}

function sampleFor(family) {
  const f = fontInfo(family);
  if (f && f.group === 'en') return { ko: '한글은 기본 고딕', en: 'Handwriting Aa' };
  return { ko: '가나다 한글 Aa', en: '가나다라 · Aa Bb 123' };
}

function paintFontPreview(row, family) {
  const pv = row.querySelector('.font-preview');
  if (!pv) return;
  const s = sampleFor(family);
  pv.style.fontFamily = `"${family}", "Noto Sans KR", sans-serif`;
  pv.innerHTML = `<span>${s.ko}</span><span class="en">${s.en}</span>`;
}


function renderFonts() {
  if (!fontBox) return;
  fontBox.innerHTML = TEXT_KEYS.map((k) => {
    const family = state.project.texts[k].font;
    const s = sampleFor(family);
    return `
    <div class="font-row">
      <label>${TEXT_LABEL[k]}</label>
      <select data-font="${k}">${fontOptionsHtml(family)}</select>
      <div class="font-preview" style="font-family:'${family}', 'Noto Sans KR', sans-serif;" title="이 글꼴로 글자가 이렇게 나옵니다"><span>${s.ko}</span><span class="en">${s.en}</span></div>
    </div>`;
  }).join('');
  // 미리보기 글꼴이 아직 안 받아졌으면 받은 뒤 그 글꼴로 다시 그립니다.
  Promise.all(TEXT_KEYS.map((k) => ensureFont(state.project.texts[k].font, 800))).catch(() => {});
}

export function refreshFontOptions() { renderFonts(); }

function renderPresets() {
  const el = $('#presets', pane);
  if (!el) return;
  el.innerHTML = PRESETS.map((p) => {
    const st = p.style;
    const color = st.color;
    const bg = st.bg && st.bg.on
      ? `background:${st.bg.color};border-radius:${Math.min(9, Math.max(3, (st.bg.radius || 0) / 6))}px;`
      : '';
    const shadow = st.shadow && st.shadow.on ? `text-shadow:0 1px 5px rgba(0,0,0,.9);` : '';
    const stroke = st.stroke && st.stroke.on ? `-webkit-text-stroke:.6px ${st.stroke.color};` : '';
    return `<button class="preset" type="button" data-preset="${p.id}" title="${p.name}">
      <span class="p-preview"><span class="p-badge" style="color:${color};${bg}${shadow}${stroke}">가나다</span></span>
      <span class="p-name">${p.name}</span>
    </button>`;
  }).join('');
}

function activeSeg() {
  const p = state.project;
  let seg = p.segments.find((s) => s.id === state.sel.segment);
  if (!seg) seg = activeSegment(state.time) || p.segments[0];
  return seg || null;
}

function currentStyle() { return state.project.texts[state.sel.text]; }

/** 지금 선택한 구간(없으면 전체 기본값)의 실제 위치 */
function effectivePos(key) {
  const st = state.project.texts[key];
  const seg = activeSeg();
  const p = seg && seg.pos && seg.pos[key];
  return p ? { x: p.x, y: p.y } : { x: st.x, y: st.y };
}

function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
function setPath(obj, path, val) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = val;
}

export function renderStyleCard() {
  if (!styleCard) return;
  const st = currentStyle();
  const key = state.sel.text;
  const pos = effectivePos(key);
  $('#styleTarget', pane).textContent = TEXT_LABEL[key];
  $$('#textTabs button', pane).forEach((b) => b.classList.toggle('on', b.dataset.texttab === key));

  const swatches = PALETTE.map((c) =>
    `<button class="swatch${st.color.toLowerCase() === c.toLowerCase() ? ' on' : ''}" type="button" data-color="${c}" style="background:${c}"></button>`).join('');

  styleCard.innerHTML = `
    <div class="row">
      <label>글자 크기</label>
      <input type="range" class="grow" data-style="size" min="18" max="170" step="1" value="${st.size}">
      <span class="val" data-sval="size">${st.size}px</span>
    </div>
    <div class="row">
      <label>글자 색</label>
      <div class="palette grow">${swatches}<input type="color" data-style="color" value="${toHex(st.color)}" title="직접 선택"></div>
    </div>
    <div class="row">
      <label>굵기</label>
      <select class="grow" data-style="weight">
        ${[[400, '보통 (400)'], [500, '중간 (500)'], [700, '굵게 (700)'], [800, '아주 굵게 (800)'], [900, '가장 굵게 (900)']]
          .map(([v, l]) => `<option value="${v}"${Number(st.weight) === v ? ' selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>

    <div class="row" style="margin-top:10px">
      <label>테두리</label>
      <label class="switch"><input type="checkbox" data-style="stroke.on" ${st.stroke.on ? 'checked' : ''}> 사용</label>
      <input type="color" data-style="stroke.color" value="${toHex(st.stroke.color)}" style="margin-left:auto">
      <span style="font-size:10.5px;color:var(--muted)">두께</span>
      <input type="number" data-style="stroke.width" value="${st.stroke.width}" min="0" max="14" step="1" style="width:52px">
    </div>

    <div class="row">
      <label>그림자</label>
      <label class="switch"><input type="checkbox" data-style="shadow.on" ${st.shadow.on ? 'checked' : ''}> 사용</label>
      <input type="color" data-style="shadow.color" value="${toHex(st.shadow.color)}" style="margin-left:auto">
      <span style="font-size:10.5px;color:var(--muted)">진하기</span>
      <input type="number" data-style="shadow.opacity" value="${st.shadow.opacity}" min="0" max="100" step="5" style="width:52px"><span style="font-size:10px;color:var(--muted)">%</span>
    </div>
    <div class="row">
      <label>그림자 거리</label>
      <span style="font-size:10.5px;color:var(--muted)">X</span>
      <input type="number" data-style="shadow.x" value="${st.shadow.x}" min="-40" max="40" step="1" style="width:52px">
      <span style="font-size:10.5px;color:var(--muted)">Y</span>
      <input type="number" data-style="shadow.y" value="${st.shadow.y}" min="-40" max="40" step="1" style="width:52px">
      <span style="font-size:10.5px;color:var(--muted)">번짐</span>
      <input type="number" data-style="shadow.blur" value="${st.shadow.blur}" min="0" max="80" step="1" style="width:52px">
    </div>

    <div class="row" style="margin-top:10px">
      <label>배경 박스</label>
      <label class="switch"><input type="checkbox" data-style="bg.on" ${st.bg.on ? 'checked' : ''}> 사용</label>
      <input type="color" data-style="bg.color" value="${toHex(st.bg.color)}" style="margin-left:auto">
      <span style="font-size:10.5px;color:var(--muted)">투명도</span>
      <input type="number" data-style="bg.opacity" value="${st.bg.opacity}" min="0" max="100" step="5" style="width:52px"><span style="font-size:10px;color:var(--muted)">%</span>
    </div>
    <div class="row">
      <label>둥글기</label>
      <input type="range" class="grow" data-style="bg.radius" min="0" max="99" step="1" value="${st.bg.radius}">
      <span class="val" data-sval="bg.radius">${st.bg.radius}px</span>
    </div>
    <div class="row">
      <label>여백</label>
      <span style="font-size:10.5px;color:var(--muted)">좌우</span>
      <input type="number" data-style="bg.padX" value="${st.bg.padX}" min="0" max="90" step="2" style="width:52px">
      <span style="font-size:10.5px;color:var(--muted)">상하</span>
      <input type="number" data-style="bg.padY" value="${st.bg.padY}" min="0" max="90" step="2" style="width:52px">
      <span style="font-size:10px;color:var(--muted)">px</span>
    </div>

    <div class="row">
      <label>등장 효과</label>
      <select class="grow" data-style="anim">
        ${TEXT_ANIMS.map((a) => `<option value="${a.id}"${(st.anim || 'rise') === a.id ? ' selected' : ''}>${a.label}</option>`).join('')}
      </select>
    </div>
    <div class="sec-note" style="margin:0 0 8px">컷이 바뀔 때 이 글자가 나타나는 방식입니다. 기본은 <b>부드럽게 떠오르기</b>이고, 영상에는 그대로 적용됩니다.</div>

    <div class="row" style="margin-top:10px">
      <label>위치 X · Y</label>
      <input type="number" data-pos="x" value="${Math.round(pos.x)}" min="0" max="1080" step="1" style="width:64px">
      <input type="number" data-pos="y" value="${Math.round(pos.y)}" min="0" max="1920" step="1" style="width:64px">
      <span class="val" style="min-width:auto">px</span>
    </div>
    <div class="row">
      <span class="grow" style="font-size:10px;color:#66707f">미리보기에서 글자를 끌어 옮길 수도 있습니다.</span>
      <button class="btn tiny" data-style-act="applyPos" type="button">현재 위치를 전체 ${TEXT_LABEL[key]}에 적용</button>
    </div>
    <div class="row">
      <span class="grow"></span>
      <button class="btn tiny ghost" data-style-act="reset" type="button">디자인 초기화</button>
    </div>
  `;
}

function toHex(c) {
  if (!c) return '#ffffff';
  if (c.startsWith('#')) return c.length === 4 ? '#' + c.slice(1).split('').map((x) => x + x).join('') : c;
  return '#ffffff';
}

function onStyleInput(e) {
  const t = e.target;
  const path = t.dataset.style;
  const posField = t.dataset.pos;
  const st = currentStyle();

  if (posField) {
    const v = clamp(Number(t.value) || 0, 0, posField === 'x' ? 1080 : 1920);
    const cur = effectivePos(state.sel.text);
    const segNow = activeSeg();
    applyTextPos(state.sel.text, posField === 'x' ? v : cur.x, posField === 'y' ? v : cur.y, segNow ? segNow.id : null);
    afterEdit([]);
    return;
  }
  if (!path) return;

  let val;
  if (t.type === 'checkbox') val = t.checked;
  else if (t.type === 'color') val = t.value;
  else if (t.type === 'number' || t.type === 'range') val = Number(t.value);
  else val = t.value;
  if (path === 'size') val = clamp(Number(val), 18, 170);
  setPath(st, path, val);

  const sval = styleCard.querySelector(`[data-sval="${path}"]`);
  if (sval) sval.textContent = path === 'size' || path === 'bg.radius' ? `${val}px` : `${val}`;

  if (path === 'color') {
    $$('.swatch', styleCard).forEach((b) => b.classList.toggle('on', b.dataset.color.toLowerCase() === String(val).toLowerCase()));
  }
  afterEdit(path === 'anim' ? ['clips'] : []);
}

function onStyleClick(e) {
  const colorBtn = e.target.closest('[data-color]');
  if (colorBtn) {
    const st = currentStyle();
    st.color = colorBtn.dataset.color;
    renderStyleCard();
    afterEdit([]);
    return;
  }
  const act = e.target.closest('[data-style-act]')?.dataset.styleAct;
  if (!act) return;
  const st = currentStyle();
  const key = state.sel.text;
  if (act === 'reset') {
    const def = defaultStyle(key);
    // 위치는 유지, 디자인만 초기화
    state.project.texts[key] = { ...def, x: st.x, y: st.y };
    renderStyleCard();
    emit('toast', { msg: `${TEXT_LABEL[key]} 디자인을 초기화했습니다.` });
    afterEdit([]);
  } else if (act === 'applyPos') {
    const seg = activeSeg();
    const src = (seg && seg.pos && seg.pos[key]) || { x: st.x, y: st.y };
    applyPosAllSegments(key, src.x, src.y);
    emit('toast', { msg: `${TEXT_LABEL[key]} 위치를 모든 구간에 똑같이 적용했습니다.`, type: 'ok' });
    afterEdit([]);
  }
}

function applyPreset(id) {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return;
  const st = currentStyle();
  st.color = preset.style.color;
  st.bg = { ...st.bg, ...preset.style.bg };
  st.stroke = { ...st.stroke, ...preset.style.stroke };
  st.shadow = { ...st.shadow, ...preset.style.shadow };
  renderStyleCard();
  emit('toast', { msg: `${TEXT_LABEL[state.sel.text]}에 '${preset.name}' 디자인을 적용했습니다.`, type: 'ok' });
  afterEdit([]);
}

// ── 자막 한 번에 넣기 (여러 컷 자막을 한 번에 붙여넣기) ──────────────
//  · 한 줄 = 한 구간(컷) 자막. 두 줄 자막은 ⏎ 로 표시해 한 줄 안에서 왕복합니다.
const BULK_BR = '⏎';

function bulkTextarea() { return pane ? $('#bulkSubs', pane) : null; }

function syncBulkCount() {
  const el = pane && $('#bulkCount', pane);
  if (!el) return;
  const n = ((state.project && state.project.segments) || []).length;
  el.textContent = `${n}구간`;
}

/** 입력한 글을 줄 단위로 나눕니다(빈 줄 제외 · 앞뒤 공백 제거 · ⏎ 는 두 줄로). */
function bulkLines() {
  const ta = bulkTextarea();
  if (!ta) return [];
  return String(ta.value || '')
    .split(/\r?\n/)
    .map((l) => l.split(BULK_BR).map((p) => p.trim()).join('\n').trim())
    .filter((l) => l.length > 0);
}

function loadBulkSubs() {
  const p = state.project;
  const ta = bulkTextarea();
  if (!p || !ta) return;
  const segs = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  ta.value = segs.map((s) => String(s.subtitle || '').trim().split('\n').join(` ${BULK_BR} `)).join('\n');
  syncBulkCount();
  emit('toast', { msg: `지금 구간 ${segs.length}개의 자막을 불러왔습니다. 고친 뒤 [한 번에 적용]을 누르세요.`, type: 'ok' });
}

const q10 = (n) => Math.round((Number(n) || 0) * 10) / 10;

function applyBulkSubs() {
  const p = state.project;
  if (!p) return;
  const lines = bulkLines();
  if (!lines.length) { emit('toast', { msg: '넣을 자막을 한 줄에 하나씩 붙여넣으세요.', type: 'err' }); return; }

  const segs = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  const clips = p.clips || [];
  const n = lines.length;
  let changed = 0;
  let emptied = 0;
  let rebuilt = false;
  let droppedNarr = 0;

  // 자막 한 칸 갈아끼우기 — 기존 단일 자막 수정처럼, 대본(narr)이 있던 구간은
  // 새 자막을 읽도록 대본을 비웁니다(1:1 유지).
  const putSub = (seg, text) => {
    const before = String(seg.subtitle || '');
    if (before === text) return;
    seg.subtitle = text;
    if (seg.narr) { delete seg.narr; droppedNarr++; }
    if (text) changed++; else emptied++;
  };

  if (n === segs.length) {
    // 1:1 — 입력한 순서대로 그 구간 자막만 바꿉니다(구간 시간은 그대로).
    segs.forEach((s, i) => putSub(s, lines[i]));
  } else if (n > segs.length) {
    // 줄이 더 많으면 총 길이를 줄 수만큼 나눠 구간을 만듭니다.
    //  · 줄 수 = 컷 수면 컷 경계에 그대로 맞추고, 아니면 총 길이 균등 분할.
    const byCuts = clips.length > 0 && clips.length === n;
    const span = totalDuration() > 0 ? totalDuration() : Math.max(4, ...segs.map((s) => Number(s.end) || 0));
    const each = span / n;
    let t0 = 0;
    const next = lines.map((text, i) => {
      const base = segs[i] || { id: uid('seg'), title: '', badge: '', pos: {} };
      if (base.t) delete base.t;   // 구간 시간이 바뀌므로 제목·배지도 새 구간 시간을 따르게
      const start = byCuts ? q10(clipStart(i)) : q10(t0);
      const end = byCuts ? q10(clipStart(i) + clipDur(clips[i])) : (i === n - 1 ? q10(span) : q10(t0 + each));
      base.start = Math.max(0, start);
      base.end = Math.max(base.start + 0.2, end);
      t0 += each;
      putSub(base, text);
      return base;
    });
    p.segments = next.sort((a, b) => a.start - b.start);
    rebuilt = true;
  } else {
    // 줄이 더 적으면 순서대로 채우고 남는 구간의 자막은 비웁니다(구간·제목·나레이션은 그대로).
    segs.forEach((s, i) => putSub(s, i < n ? lines[i] : ''));
  }

  if (!changed && !emptied && !rebuilt) {
    emit('toast', { msg: '지금 자막과 똑같아서 바뀐 것이 없습니다.' });
    return;
  }

  p.segments.sort((a, b) => a.start - b.start);
  if (state.sel.segment && !p.segments.some((s) => s.id === state.sel.segment)) {
    state.sel.segment = p.segments[0] ? p.segments[0].id : null;
  }
  // 자막 → 나레이션 1:1(대본·시작·길이) 동기화
  syncNarrationToSegments({ prune: rebuilt });
  afterEdit(['audio', 'text']);
  requestRender();
  emit('toast', {
    msg: `${n}줄을 자막에 넣었습니다 — 바뀐 구간 ${changed}개${emptied ? ` · 비운 구간 ${emptied}개` : ''}${rebuilt ? ` · 구간 ${p.segments.length}개로 다시 나눔` : ''}${droppedNarr ? ` · 나레이션 대본 ${droppedNarr}개 교체` : ''}`,
    type: 'ok',
  });
}

export function renderSegments() {
  if (!segList) return;
  syncBulkCount();
  const p = state.project;
  const dur = totalDuration();
  const segs = p.segments;
  $('#segCount', pane).textContent = `${segs.length}구간`;
  const active = activeSegment(state.time);
  const rate = Math.max(0.5, Math.min(2, Number(p.audio.narrRate) || 1));
  segList.innerHTML = segs.map((s, i) => {
    const open = state.sel.segment === s.id;
    const vc = voiceFor(s.id);
    const vBadge = vc
      ? (voiceIsStale(vc)
        ? '<span class="seg-vbadge stale" title="나레이션 대본이 지금 자막과 다릅니다 — 3번 음성·효과에서 다시 만들 수 있습니다">나레이션 대본 확인</span>'
        : '<span class="seg-vbadge" title="이 구간에는 자막과 1:1 나레이션이 있습니다">나레이션 1:1</span>')
      : '';
    const speak = Math.max(0.1, (Number(vc && vc.duration) || 0) - Math.max(0, Number(vc && vc.lead) || 0) - Math.max(0, Number(vc && vc.tail) || 0));
    const slot = s.end - s.start;
    const tight = vc && s.subtitle ? speak / rate > slot + 0.05 : false;
    const tightBadge = tight
      ? `<span class="seg-vbadge stale" title="이 자막(${slot.toFixed(1)}초)보다 음성(${(speak / rate).toFixed(1)}초)이 길어 끝이 잘립니다">음성 ${(speak / rate).toFixed(1)}초 · 잘림</span>
         <button class="btn tiny" data-segact="fitvoice" data-segid="${s.id}" type="button" title="이 자막을 음성 길이에 맞춰 늘립니다">음성에 맞추기</button>`
      : '';
    return `<div class="seg-item${open ? ' open sel' : ''}" data-segid="${s.id}">
      <div class="seg-head" data-seghead="${s.id}">
        <span class="num">${i + 1}</span>
        <span class="times">${s.start.toFixed(1)} ~ ${s.end.toFixed(1)}초</span>
        <span class="grow"></span>
        ${vBadge}
        ${active && active.id === s.id ? '<span style="font-size:9px;color:var(--accent)">재생 중</span>' : ''}
        <button class="icon-btn sm" data-segact="del" data-segid="${s.id}" type="button" title="구간 삭제">✕</button>
      </div>
      <div class="seg-body">
        <div class="seg-times">
          <label>시작(초)<input type="number" data-segfield="start" data-segid="${s.id}" value="${s.start.toFixed(1)}" min="0" max="${Math.max(0.2, dur).toFixed(1)}" step="0.1"></label>
          <label>끝(초)<input type="number" data-segfield="end" data-segid="${s.id}" value="${s.end.toFixed(1)}" min="0.2" max="${Math.max(0.2, dur || 60).toFixed(1)}" step="0.1"></label>
          <label>길이<span style="color:var(--text-2);font-size:11.5px;padding-top:5px">${(s.end - s.start).toFixed(1)}초</span></label>
          <span class="grow"></span>
          ${tightBadge}
        </div>
        <div class="seg-field"><label>제목 <span style="color:#66707f;font-weight:400">(Enter로 여러 줄 · 썸네일 문구)</span></label><textarea data-segfield="title" data-segid="${s.id}" rows="${Math.max(1, Math.min(4, String(s.title || '').split('\n').length))}" placeholder="Enter로 두 줄·세 줄을 넣으면 큰 글씨로 나뉘어 그려집니다&#10;예) 아직도 차에 가방 / 그냥 두세요?">${escapeHtml(s.title || '')}</textarea></div>
        <div class="seg-field"><label>배지</label><input type="text" data-segfield="badge" data-segid="${s.id}" value="${escapeHtml(s.badge || '')}" placeholder="예: BEST · 1+1"></div>
        <div class="seg-field"><label>자막</label><textarea data-segfield="subtitle" data-segid="${s.id}" rows="${Math.max(1, Math.min(4, String(s.subtitle || '').split('\n').length))}" placeholder="예: 일본 현지인 친구 추천 (Enter로 두 줄)">${escapeHtml(s.subtitle || '')}</textarea></div>
        <div class="seg-field"><label>나레이션 대본</label><input type="text" data-segfield="narr" data-segid="${s.id}" value="${escapeHtml(s.narr || '')}" placeholder="비우면 자막을 그대로 읽습니다"></div>
        <div class="seg-hint">${s.narr ? 'TTS는 자막 대신 이 대본을 읽습니다. 자막을 고치면 대본은 지워지고 자막을 다시 읽습니다.' : `이 구간(${s.start.toFixed(1)}~${s.end.toFixed(1)}초)에만 표시됩니다. 시작·끝을 0.1초 단위로 고치면 나레이션 시간도 똑같이 따라갑니다.`}</div>
      </div>
    </div>`;
  }).join('');
  // 타임라인에서 구간을 고르면 그 칸이 보이게 스크롤 (같은 구간을 반복 스크롤하지 않음)
  if (state.sel.segment && state.sel.segment !== lastScrolledSeg) {
    lastScrolledSeg = state.sel.segment;
    const el = segList.querySelector(`.seg-item[data-segid="${state.sel.segment}"]`);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
}

let lastScrolledSeg = null;

function onSegClick(e) {
  const fit = e.target.closest('[data-segact="fitvoice"]');
  if (fit) {
    const r = growSegmentToVoice(fit.dataset.segid);
    if (r) emit('toast', { msg: `자막을 음성 길이에 맞춰 ${r.start.toFixed(1)}~${r.end.toFixed(1)}초로 늘렸습니다.`, type: 'ok' });
    else emit('toast', { msg: '이미 음성이 들어갈 만큼 길거나, 음성이 없는 구간입니다.' });
    renderSegments();
    afterEdit(['audio', 'clips']);
    return;
  }
  const del = e.target.closest('[data-segact="del"]');
  if (del) {
    const id = del.dataset.segid;
    const p = state.project;
    if (p.segments.length <= 1) { emit('toast', { msg: '구간은 최소 1개가 필요합니다.', type: 'err' }); return; }
    p.segments = p.segments.filter((s) => s.id !== id);
    if (state.sel.segment === id) state.sel.segment = p.segments[0].id;
    // 사라진 구간의 나레이션도 같이 정리합니다(옛 목소리가 남아 겹치지 않게).
    const n = cleanNarrationTrack({ forget: true });
    syncNarrationToSegments({ prune: false });
    if (n) emit('toast', { msg: `구간을 지우면서 그 구간 나레이션 ${n}개도 같이 지웠습니다.` });
    renderSegments();
    afterEdit(['audio']);
    return;
  }
  const head = e.target.closest('[data-seghead]');
  if (!head) return;
  const id = head.dataset.seghead;
  state.sel.segment = state.sel.segment === id ? null : id;
  const seg = state.project.segments.find((s) => s.id === id);
  if (seg && state.sel.segment) {
    // 해당 구간으로 이동해 미리보기에서 바로 확인
    if (state.time < seg.start || state.time > seg.end) seek(seg.start + 0.05);
    renderStyleCard();
  }
  renderSegments();
}

function onSegInput(e) {
  const field = e.target.dataset.segfield;
  const id = e.target.dataset.segid;
  if (!field || !id) return;
  const seg = state.project.segments.find((s) => s.id === id);
  if (!seg) return;
  const dur = totalDuration();
  if (field === 'start' || field === 'end') {
    let v = Number(e.target.value);
    if (!isFinite(v)) return;
    v = Math.round(v * 10) / 10;
    const r = setSegmentTimes(id, field === 'start' ? { start: v } : { end: v });
    const item = e.target.closest('.seg-item');
    if (r && item) {
      const tEl = item.querySelector('.times');
      if (tEl) tEl.textContent = `${seg.start.toFixed(1)} ~ ${seg.end.toFixed(1)}초`;
      const sIn = item.querySelector('[data-segfield="start"]');
      const eIn = item.querySelector('[data-segfield="end"]');
      if (sIn && document.activeElement !== sIn) sIn.value = seg.start.toFixed(1);
      if (eIn && document.activeElement !== eIn) eIn.value = seg.end.toFixed(1);
      const len = item.querySelector('.seg-times label:last-of-type span');
      if (len) len.textContent = `${(seg.end - seg.start).toFixed(1)}초`;
    }
    afterEdit(['audio', 'text']);
    return;
  }
  seg[field] = e.target.value;
  // 자막을 고치면 그 구간의 나레이션 대본(narr)은 지우고 새 자막을 읽게 합니다(1:1 유지).
  if (field === 'subtitle' && seg.narr) {
    delete seg.narr;
    const narrIn = segList.querySelector(`input[data-segfield="narr"][data-segid="${id}"]`);
    if (narrIn) narrIn.value = '';
  }
  // 여러 줄 제목·자막은 입력한 만큼 칸이 늘어나게
  if ((field === 'subtitle' || field === 'title') && e.target.tagName === 'TEXTAREA') {
    const rows = Math.max(1, Math.min(4, String(e.target.value).split('\n').length));
    if (e.target.rows !== rows) e.target.rows = rows;
  }
  // 자막 글자를 고치면 그 구간 나레이션 대본·시작·길이도 즉시 같이 바뀝니다.
  const sync = syncNarrationToSegments({ prune: false });
  afterEdit(sync.changed ? ['audio'] : []);
}

/** 미리보기에서 드래그한 위치를 패널 숫자에 반영합니다. */
export function syncPositionInputs() {
  if (!styleCard) return;
  const pos = effectivePos(state.sel.text);
  const x = styleCard.querySelector('[data-pos="x"]');
  const y = styleCard.querySelector('[data-pos="y"]');
  if (x) x.value = String(Math.round(pos.x));
  if (y) y.value = String(Math.round(pos.y));
}

export function refreshTextPanel() {
  renderFonts();
  syncPosLinkUI();
  renderStyleCard();
  renderAdCard();
  renderSegments();
  syncBulkCount();
}
