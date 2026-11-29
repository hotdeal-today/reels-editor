// timeline.js — 하단 멀티트랙 타임라인 (v14)
//  · 모든 블록(클립·제목·배지·자막·나레이션·BGM·효과음)을 클릭해 선택하고,
//    마우스로 끌어 시작 시간을 옮기고, 양쪽 끝 핸들을 끌어 길이를 0.1초 단위로 조절합니다.
//  · 자막 블록을 옮기면 그 구간 나레이션도 똑같이 따라갑니다(1:1 연동, 기본 ON).
//  · 배율은 0.25×~16× (슬라이더·−/＋·맞춤·Ctrl+휠) 로 0.1초 편집이 가능할 만큼 확대됩니다.
import { $, clamp, emit, round } from './util.js';
import { state, clipDur, clipStart, totalDuration, getAsset, persist, locate, segTimes, setSegTimes } from './state.js';
import { sfxDuration, sfxName } from './audio.js';
import { planVoiceLayout } from './voicelayout.js';
import { voiceIsStale } from './narration.js';
import { setSegmentTimes, snapSec, segById, narrLinked, setNarrLink, setClipDuration, moveClipOrder } from './linkage.js';
import { moveClipTo } from './ripple.js';
import { splitAtPlayhead } from './splitter.js';
import { seek } from './player.js';

const TRACKS = ['clips', 'title', 'badge', 'notice', 'subtitle', 'narration', 'bgm', 'sfx'];
const ZMIN = 0.25;
const ZMAX = 16;

let root = null;
let contentEl = null;
let playheadEl = null;
let tipEl = null;
let pps = 40;
let voiceLay = new Map();

const zoomOf = (v) => ZMIN * Math.pow(ZMAX / ZMIN, clamp(Number(v) || 0, 0, 1000) / 1000);
const sliderOf = (z) => Math.round((1000 * Math.log(clamp(z, ZMIN, ZMAX) / ZMIN)) / Math.log(ZMAX / ZMIN));

export function initTimeline() {
  root = $('#timeline');
  if (!root) return;
  state.tlZoom = clamp(Number(state.tlZoom) || 1, ZMIN, ZMAX);
  root.innerHTML = `
    <div class="tl-top">
      <b>타임라인</b>
      <span id="tlInfo">클립 0개 · 0.0초</span>
      <span class="tl-help">블록을 끌면 그 블록만 움직입니다(다른 줄은 그대로) · 컷 끝을 끌면 뒤 컷이 밀립니다</span>
      <span class="grow"></span>
      <div class="tl-tools">
        <button class="btn tiny" id="tlSplit" type="button" title="재생헤드(빨간 바) 위치에서 선택한 컷을 앞/뒤로 자릅니다 (S)">✂ 분할</button>
        <button class="tl-zbtn tl-order" id="tlOrderPrev" type="button" title="선택한 컷을 앞으로">◀</button>
        <button class="tl-zbtn tl-order" id="tlOrderNext" type="button" title="선택한 컷을 뒤로">▶</button>
      </div>
      <div class="tl-zoom">
        <span>배율</span>
        <button class="tl-zbtn" id="tlZout" type="button" title="축소">−</button>
        <input id="tlZoom" type="range" min="0" max="1000" step="1" value="${sliderOf(state.tlZoom)}">
        <button class="tl-zbtn" id="tlZin" type="button" title="확대">＋</button>
        <span class="tl-zval" id="tlZoomVal">1.0×</span>
        <button class="btn tiny ghost" id="tlFit" type="button" title="영상 전체가 화면에 꼭 맞게">맞춤</button>
      </div>
    </div>
    <div class="tl-selbar" id="tlSelBar">
      <span class="tag" id="tlSelName">블록을 눌러 선택</span>
      <label>시작<input id="tlSelStart" type="number" min="0" step="0.1" disabled></label>
      <label>끝<input id="tlSelEnd" type="number" min="0" step="0.1" disabled></label>
      <span class="len" id="tlSelLen">–</span>
      <span class="grow"></span>
      <label class="switch tl-link"><input type="checkbox" id="tlSelLink" ${narrLinked() ? 'checked' : ''}> 자막·나레이션 1:1</label>
      <span class="tl-help" title="블록을 끌면 그 블록만 움직입니다.">블록은 줄마다 따로</span>
      <span class="tl-selnudge">
        <button class="tl-zbtn" data-nudge="-0.1" type="button" title="0.1초 앞으로">◀</button>
        <button class="tl-zbtn" data-nudge="0.1" type="button" title="0.1초 뒤로">▶</button>
      </span>
    </div>
    <div class="tl-grid">
      <div class="tl-labels">
        <div class="corner"></div>
        <div class="tl-label t-clips">클립</div>
        <div class="tl-label t-title">제목</div>
        <div class="tl-label t-badge">배지</div>
        <div class="tl-label t-ad">고지</div>
        <div class="tl-label t-sub">자막</div>
        <div class="tl-label t-audio">나레이션</div>
        <div class="tl-label t-bgm">BGM</div>
        <div class="tl-label t-sfx">효과음</div>
      </div>
      <div class="tl-scroll" id="tlScroll">
        <div class="tl-content" id="tlContent">
          <div class="tl-ruler" id="tlRuler"></div>
          ${TRACKS.map((t) => `<div class="tl-track" data-track="${t}"></div>`).join('')}
          <div class="playhead" id="playhead" style="left:0px"></div>
          <div class="tl-tip hidden" id="tlTip"></div>
        </div>
      </div>
    </div>`;

  contentEl = $('#tlContent');
  playheadEl = $('#playhead');
  tipEl = $('#tlTip');

  const zoomRange = $('#tlZoom');
  zoomRange.addEventListener('input', () => setZoom(zoomOf(zoomRange.value)));
  $('#tlZin').addEventListener('click', () => setZoom(state.tlZoom * 1.5));
  $('#tlZout').addEventListener('click', () => setZoom(state.tlZoom / 1.5));
  $('#tlFit').addEventListener('click', () => setZoom(1));
  $('#tlSplit').addEventListener('click', () => runSplit());
  $('#tlOrderPrev').addEventListener('click', () => runOrder(-1));
  $('#tlOrderNext').addEventListener('click', () => runOrder(1));
  $('#tlSelLink').addEventListener('change', (e) => {
    setNarrLink(e.target.checked);
    persist();
    renderTimeline();
    emit('project', { panels: ['audio'] });
    emit('toast', { msg: e.target.checked ? '자막·나레이션 1:1 연동을 켰습니다 — 자막을 옮기면 나레이션도 같이 움직입니다.' : '1:1 연동을 껐습니다 — 나레이션을 따로 움직일 수 있습니다.' });
  });
  root.querySelectorAll('[data-nudge]').forEach((b) => {
    b.addEventListener('click', () => nudgeSelected(Number(b.dataset.nudge)));
  });
  ['tlSelStart', 'tlSelEnd'].forEach((id) => {
    const el = $(`#${id}`);
    el.addEventListener('change', () => applySelBar());
    el.addEventListener('input', () => { if (el.value !== '') applySelBar(); });
  });

  contentEl.addEventListener('pointerdown', onPointerDown);
  const scroll = $('#tlScroll');
  scroll.addEventListener('wheel', onWheelZoom, { passive: false });
  scroll.addEventListener('pointerdown', (e) => {
    if (e.button === 1) { e.preventDefault(); smoothScrollDragStart(e); }
  });
  window.addEventListener('resize', () => renderTimeline());
  updateZoomLabel();
  renderTimeline();
}

// ── 배율 ────────────────────────────────────────────────
function updateZoomLabel() {
  const el = $('#tlZoomVal');
  if (el) el.textContent = `${state.tlZoom.toFixed(2)}× · ${Math.round(pps)}px/s`;
  const rng = $('#tlZoom');
  if (rng && document.activeElement !== rng) rng.value = String(sliderOf(state.tlZoom));
}

function setZoom(z, anchorClientX = null) {
  const scroll = $('#tlScroll');
  const next = clamp(Number(z) || 1, ZMIN, ZMAX);
  if (Math.abs(next - state.tlZoom) < 1e-6) return;
  const view = scroll ? scroll.getBoundingClientRect() : null;
  const anchorX = anchorClientX != null && view ? anchorClientX : (view ? view.left + view.width / 2 : 0);
  const rect = contentEl.getBoundingClientRect();
  const anchorTime = pps > 0 ? (anchorX - rect.left) / pps : 0;
  state.tlZoom = next;
  renderTimeline();
  if (scroll && view) {
    const localX = anchorX - view.left;
    scroll.scrollLeft = Math.max(0, anchorTime * pps - localX);
  }
  updateZoomLabel();
}

function onWheelZoom(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
  setZoom(state.tlZoom * factor, e.clientX);
}

function smoothScrollDragStart() { /* 가운데 버튼은 브라우저 기본 가로 스크롤에 맡깁니다 */ }

function layoutWidth() {
  const scroll = $('#tlScroll');
  const dur = totalDuration();
  const avail = Math.max(120, (scroll ? scroll.clientWidth : 600) - 2);
  const fitted = dur > 0 ? avail / dur : avail;
  pps = clamp(fitted * (state.tlZoom || 1), 2, 3000);
  return Math.max(avail, dur * pps);
}

// ── 그리기 ──────────────────────────────────────────────
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function handleHtml() {
  return '<i class="tl-h l" data-h="l" role="separator" aria-label="시작 조절" title="끝을 끌어 시작 시각을 조절합니다"></i>'
    + '<i class="tl-h r" data-h="r" role="separator" aria-label="끝 조절" title="끝을 끌어 이 블록의 길이를 조절합니다"></i>';
}

function isSel(d) {
  const s = state.tlSel;
  if (!s || !d) return false;
  if (s.kind !== d.kind) return false;
  if (d.kind === 'clip') return s.index === d.index;
  if (d.kind === 'seg') return s.id === d.id && s.key === d.key;
  return s.id === d.id;
}

export function renderTimeline() {
  if (!contentEl) return;
  const w = layoutWidth();
  const dur = totalDuration();
  contentEl.style.width = `${Math.round(w)}px`;

  const p = state.project;
  const scroll = $('#tlScroll');
  const scrollLeft = scroll ? scroll.scrollLeft : 0;

  // 눈금
  const ruler = $('#tlRuler');
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60];
  const step = steps.find((s) => s * pps >= 54) || 60;
  const minor = step / (step >= 1 ? 5 : 2);
  let html = '';
  for (let t = 0; t <= dur + 1e-6; t += minor) {
    const x = t * pps;
    const major = Math.abs((t / step) - Math.round(t / step)) < 1e-6;
    html += `<div class="tick${major ? ' major' : ''}" style="left:${x}px"></div>`;
    if (major) html += `<div class="tick-label" style="left:${x}px">${formatTick(t)}</div>`;
  }
  ruler.innerHTML = html;

  // 클립
  const clipsTrack = trackEl('clips');
  if (!p || !p.clips.length) {
    clipsTrack.innerHTML = `<div class="tl-empty">클립을 추가하면 여기에 표시됩니다</div>`;
  } else {
    clipsTrack.innerHTML = p.clips.map((c, i) => {
      const asset = getAsset(c.assetId);
      const thumb = asset && asset.thumb ? `<img src="${asset.thumb}" alt="">` : '';
      const cls = `tl-block clip${isSel({ kind: 'clip', index: i }) ? ' sel' : ''}`;
      return `<div class="${cls}" data-kind="clip" data-index="${i}">${thumb}<span class="lbl">${esc(c.name || `컷 ${i + 1}`)}</span>${handleHtml()}</div>`;
    }).join('');
  }

  // 글자(제목·배지·자막)
  for (const [key, track] of [['title', 'title'], ['badge', 'badge'], ['subtitle', 'subtitle']]) {
    const el = trackEl(track);
    const segs = (p ? p.segments : []).filter((s) => (s[key] || '').trim());
    el.innerHTML = segs.map((s) => {
      const sel = isSel({ kind: 'seg', id: s.id, key }) ? ' sel' : '';
      return `<div class="tl-block seg-${key}${sel}" data-kind="seg" data-seg="${s.id}" data-key="${key}"><span class="lbl">${esc(s[key])}</span>${handleHtml()}</div>`;
    }).join('');
  }

  // 광고 고지 (우측 상단 표기)
  const adTrack = trackEl('notice');
  const ad = p && p.ad;
  if (adTrack) {
    adTrack.innerHTML = ad && ad.on && dur > 0
      ? `<div class="tl-block notice${isSel({ kind: 'notice', id: 'ad' }) ? ' sel' : ''}" data-kind="notice" data-id="ad"><span class="lbl">${esc(ad.text || '광고')}</span>${handleHtml()}</div>`
      : '';
  }

  // 나레이션 (전체 파일 + 구간 음성)
  const nTrack = trackEl('narration');
  const nar = p && p.audio.narration;
  const voices = (p && p.audio.voice) || [];
  const fullBlock = nar && nar.on !== false
    ? `<div class="tl-block audio${isSel({ kind: 'narration', id: 'narration' }) ? ' sel' : ''}" data-kind="narration" data-id="narration"><span class="lbl">${esc(nar.name || '나레이션')}</span>${handleHtml()}</div>`
    : '';
  nTrack.innerHTML = fullBlock + voices.map((v) => {
    const seg = v.segId ? (p.segments || []).find((s) => s.id === v.segId) : null;
    const live = seg ? String(seg.subtitle || seg.title || seg.badge || '').trim() : '';
    const stale = voiceIsStale(v);
    return `<div class="tl-block voice${stale ? ' stale' : ''}${isSel({ kind: 'voice', id: v.id }) ? ' sel' : ''}" data-kind="voice" data-id="${v.id}" title="${esc(live || v.name || '음성')}"><span class="lbl">${esc(live || v.name || '음성')}${stale ? ' ✎' : ''}</span>${handleHtml()}</div>`;
  }).join('');

  // BGM
  const bTrack = trackEl('bgm');
  const bgm = p && p.audio.bgm;
  bTrack.innerHTML = bgm && dur > 0
    ? `<div class="tl-block bgm${isSel({ kind: 'bgm', id: 'bgm' }) ? ' sel' : ''}" data-kind="bgm" data-id="bgm"><span class="lbl">${esc(bgm.name || 'BGM')}</span>${handleHtml()}</div>`
    : '';

  // 효과음
  const sTrack = trackEl('sfx');
  sTrack.innerHTML = ((p && p.audio.sfx) || []).map((it) => (
    `<div class="tl-block sfx${isSel({ kind: 'sfx', id: it.id }) ? ' sel' : ''}" data-kind="sfx" data-id="${it.id}"><span class="lbl">${esc(sfxName(it.key))}</span>${handleHtml()}</div>`
  )).join('');

  const info = $('#tlInfo');
  if (info) info.textContent = `클립 ${p ? p.clips.length : 0}개 · ${dur.toFixed(1)}초`;

  paint();
  updateSelBar();
  if (scroll) scroll.scrollLeft = scrollLeft;
  updateZoomLabel();
}

function trackEl(name) { return contentEl.querySelector(`.tl-track[data-track="${name}"]`); }

/** 모델 값 → 블록의 위치·폭(px). 드래그 중에도 이 함수 하나로 다시 칠합니다. */
function geomOf(d) {
  const p = state.project;
  if (!p) return null;
  const dur = totalDuration();
  if (d.kind === 'clip') {
    const i = Number(d.index);
    const c = p.clips[i];
    if (!c) return null;
    return { left: clipStart(i) * pps, width: Math.max(6, clipDur(c) * pps) };
  }
  if (d.kind === 'seg') {
    const s = (p.segments || []).find((x) => x.id === d.id);
    if (!s) return null;
    const tt = segTimes(s, d.key || 'subtitle');
    return { left: tt.start * pps, width: Math.max(4, (tt.end - tt.start) * pps) };
  }
  if (d.kind === 'voice') {
    const v = (p.audio.voice || []).find((x) => x.id === d.id);
    if (!v) return null;
    const l = voiceLay.get(v.id);
    const seg = v.segId ? (p.segments || []).find((s) => s.id === v.segId) : null;
    if (l && l.linked && seg) return { left: seg.start * pps, width: Math.max(4, (seg.end - seg.start) * pps) };
    const at = l ? l.start : (v.start || 0);
    const len = l ? l.played : (v.duration || 1);
    return { left: at * pps, width: Math.max(8, len * pps) };
  }
  if (d.kind === 'narration') {
    const n = p.audio.narration;
    if (!n || n.on === false) return null;
    return { left: (n.start || 0) * pps, width: Math.max(6, (n.duration || 2) * pps) };
  }
  if (d.kind === 'notice') {
    const ad = p.ad;
    if (!ad || !ad.on || dur <= 0) return null;
    const start = Math.max(0, Number(ad.start) || 0);
    const end = Number(ad.end) > 0 ? Math.min(dur, Number(ad.end)) : dur;
    return { left: start * pps, width: Math.max(8, (end - start) * pps) };
  }
  if (d.kind === 'bgm') {
    const b = p.audio.bgm;
    if (!b || dur <= 0) return null;
    const start = Number(b.start) || 0;
    const end = Number(b.end) > 0 ? Math.min(dur, Number(b.end)) : dur;
    return { left: start * pps, width: Math.max(6, (end - start) * pps) };
  }
  if (d.kind === 'sfx') {
    const it = (p.audio.sfx || []).find((x) => x.id === d.id);
    if (!it) return null;
    const len = Number(it.dur) > 0 ? Number(it.dur) : sfxDuration(it.key);
    return { left: (Number(it.t) || 0) * pps, width: Math.max(10, len * pps) };
  }
  return null;
}

/** 다시 그리지 않고 위치·폭만 갱신(드래그 중 끊김 없이). */
function paint() {
  if (!contentEl) return;
  const p = state.project;
  if (p) {
    voiceLay = planVoiceLayout(p.audio.voice || [], {
      duration: totalDuration(),
      baseRate: Number(p.audio.narrRate) || 1,
      segments: p.segments || [],
      link: p.linkNarr !== false,
    });
  }
  for (const el of contentEl.querySelectorAll('.tl-block')) {
    const d = descOf(el);
    const g = geomOf(d);
    if (!g) continue;
    el.style.left = `${round(g.left, 1)}px`;
    el.style.width = `${Math.max(4, round(g.width, 1))}px`;
    el.classList.toggle('sel', isSel(d));
  }
  setPlayhead(state.time);
}

function descOf(el) {
  return {
    kind: el.dataset.kind,
    id: el.dataset.id || el.dataset.seg || null,
    key: el.dataset.key || null,
    index: el.dataset.index != null ? Number(el.dataset.index) : null,
    el,
  };
}

export function setPlayhead(t) {
  if (!playheadEl) return;
  playheadEl.style.left = `${(t || 0) * pps}px`;
}

function formatTick(t) {
  if (t < 60) return `${Math.abs(t % 1) < 1e-6 ? t.toFixed(0) : t.toFixed(1)}s`;
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(Math.round(s)).padStart(2, '0')}`;
}

function xToTime(clientX) {
  const rect = contentEl.getBoundingClientRect();
  return clamp((clientX - rect.left) / pps, 0, totalDuration());
}

// ── 선택 ────────────────────────────────────────────────
const KIND_LABEL = { clip: '클립', seg: '자막', voice: '나레이션', narration: '나레이션 파일', bgm: 'BGM', sfx: '효과음', notice: '고지' };
const KEY_LABEL = { title: '제목', badge: '배지', subtitle: '자막' };

function selectBlock(d, { focus = false } = {}) {
  state.tlSel = { kind: d.kind, id: d.id, key: d.key, index: d.index };
  if (focus) {
    if (d.kind === 'clip') {
      state.sel.clip = Number(d.index);
      emit('select:clip', Number(d.index));
    } else if (d.kind === 'seg' || d.kind === 'voice') {
      const seg = d.kind === 'seg' ? segById(d.id) : segById(voiceSegId(d.id));
      if (seg) {
        state.sel.segment = seg.id;
        if (d.kind === 'seg') state.sel.text = d.key;
        emit('select:segment', seg.id);
      }
      if (d.kind === 'voice') emit('select:audio', 'voice');
    } else if (d.kind === 'sfx') {
      state.sel.sfx = d.id;
      emit('select:sfx', d.id);
    } else if (d.kind === 'bgm') {
      emit('select:audio', 'bgm');
    } else if (d.kind === 'narration') {
      emit('select:audio', 'narration');
    }
  }
  paint();
  updateSelBar();
}

/** 지금 고른 블록의 시간(초). */
function selectedTimes() {
  const s = state.tlSel;
  const p = state.project;
  if (!s || !p) return null;
  if (s.kind === 'seg') {
    const seg = segById(s.id);
    if (!seg) return null;
    return segTimes(seg, s.key || 'subtitle');
  }
  if (s.kind === 'voice') {
    // 1:1을 끈 상태에서는 나레이션 블록만 따로 움직입니다(자막은 그대로).
    if (!narrLinked()) {
      const v = (p.audio.voice || []).find((x) => x.id === s.id);
      if (!v) return null;
      const l = voiceLay.get(v.id);
      const st = l ? l.start : (Number(v.start) || 0);
      const len = l ? l.played : (Number(v.duration) || 1);
      return { start: round(st, 3), end: round(st + len, 3), own: true };
    }
    const seg = segById(voiceSegId(s.id));
    return seg ? { start: seg.start, end: seg.end } : null;
  }
  if (s.kind === 'clip') {
    const c = p.clips[Number(s.index)];
    if (!c) return null;
    const st = clipStart(Number(s.index));
    return { start: round(st, 3), end: round(st + clipDur(c), 3) };
  }
  if (s.kind === 'narration') {
    const n = p.audio.narration;
    if (!n) return null;
    return { start: Number(n.start) || 0, end: (Number(n.start) || 0) + (Number(n.duration) || 0) };
  }
  if (s.kind === 'bgm') {
    const b = p.audio.bgm;
    if (!b) return null;
    const end = Number(b.end) > 0 ? Number(b.end) : totalDuration();
    return { start: Number(b.start) || 0, end };
  }
  if (s.kind === 'notice') {
    const ad = p.ad;
    if (!ad) return null;
    const end = Number(ad.end) > 0 ? Number(ad.end) : totalDuration();
    return { start: Math.max(0, Number(ad.start) || 0), end };
  }
  if (s.kind === 'sfx') {
    const it = (p.audio.sfx || []).find((x) => x.id === s.id);
    if (!it) return null;
    const len = Number(it.dur) > 0 ? Number(it.dur) : sfxDuration(it.key);
    return { start: it.t, end: it.t + len };
  }
  return null;
}

function voiceSegId(voiceId) {
  const p = state.project;
  const v = ((p && p.audio.voice) || []).find((x) => x.id === voiceId);
  return v ? v.segId : null;
}

function selectedLabel() {
  const s = state.tlSel;
  if (!s) return '블록을 눌러 선택';
  if (s.kind === 'seg') {
    const idx = segList().findIndex((x) => x.id === s.id);
    return `${KEY_LABEL[s.key] || '자막'} ${idx + 1}`;
  }
  if (s.kind === 'voice') {
    const seg = segById(voiceSegId(s.id));
    const idx = seg ? segList().findIndex((x) => x.id === seg.id) : -1;
    return `나레이션 ${idx + 1}`;
  }
  if (s.kind === 'clip') return `클립 ${Number(s.index) + 1}`;
  return KIND_LABEL[s.kind] || '블록';
}

function segList() {
  const p = state.project;
  return ((p && p.segments) || []).slice().sort((a, b) => a.start - b.start);
}

export function updateSelBar() {
  const nameEl = $('#tlSelName');
  const sEl = $('#tlSelStart');
  const eEl = $('#tlSelEnd');
  const lenEl = $('#tlSelLen');
  if (!nameEl || !sEl) return;
  const t = selectedTimes();
  const key = state.tlSel ? `${state.tlSel.kind}:${state.tlSel.id || state.tlSel.index || ''}` : '';
  const selChanged = key !== lastSelKey;
  lastSelKey = key;
  nameEl.textContent = selectedLabel();
  if (!t) {
    sEl.value = ''; eEl.value = ''; sEl.disabled = true; eEl.disabled = true;
    if (lenEl) lenEl.textContent = '–';
    return;
  }
  const isClip = state.tlSel && state.tlSel.kind === 'clip';
  sEl.disabled = !!isClip;      // 클립 시작은 앞 컷이 정합니다(옵기려면 클립을 끌어 순서를 바꿉니다)
  eEl.disabled = false;
  // 다른 블록을 골랐으면 포커스가 남아 있어도 새 시간을 보입니다.
  if (selChanged || document.activeElement !== sEl) sEl.value = t.start.toFixed(1);
  if (selChanged || document.activeElement !== eEl) eEl.value = t.end.toFixed(1);
  if (lenEl) lenEl.textContent = `${(t.end - t.start).toFixed(1)}초`;
  sEl.dataset.step = String(Math.round(t.start * 10) / 10);
  eEl.dataset.step = String(Math.round(t.end * 10) / 10);
}

let lastSelKey = null;

/** 선택한 컷(없으면 재생헤드가 지나는 컷) */
function selectedClipIndex() {
  const s = state.tlSel;
  if (s && s.kind === 'clip' && s.index != null) return Number(s.index);
  const loc = locate(state.time);
  return loc ? loc.index : null;
}

/** ✂ 분할 — 재생헤드 위치에서 컷을 앞/뒤 두 개로 */
async function runSplit() {
  const p = state.project;
  if (!p || !p.clips.length) { emit('toast', { msg: '먼저 사진이나 영상을 추가하세요.', type: 'err' }); return; }
  const r = await splitAtPlayhead(state.time);
  if (!r.ok) { emit('toast', { msg: r.msg || '자를 수 없습니다.', type: 'err' }); return; }
  state.sel.clip = r.newIndex;
  state.tlSel = { kind: 'clip', id: null, key: null, index: r.newIndex };
  renderTimeline();
  emit('project', { panels: ['clips', 'text', 'audio'], select: false });
  emit('toast', { msg: `${r.index + 1}번 컷을 ${r.index + 1}·${r.newIndex + 1}번으로 나눴습니다.${r.audioNote || ''}`, type: 'ok' });
}

/** ◀ ▶ — 선택한 컷을 앞/뒤로 (시작 초는 순서에서 자동 계산) */
function runOrder(dir) {
  const p = state.project;
  if (!p || !p.clips.length) { emit('toast', { msg: '먼저 사진이나 영상을 추가하세요.', type: 'err' }); return; }
  const i = selectedClipIndex();
  if (i == null) { emit('toast', { msg: '타임라인에서 옮길 컷을 먼저 눌러 주세요.' }); return; }
  const j = moveClipOrder(i, dir);
  if (j < 0) { emit('toast', { msg: dir < 0 ? '이미 첫 번째 컷입니다.' : '이미 마지막 컷입니다.' }); return; }
  state.sel.clip = j;
  state.tlSel = { kind: 'clip', id: null, key: null, index: j };
  renderTimeline();
  emit('project', { panels: ['clips', 'text', 'audio'], select: false });
  emit('toast', { msg: `클립을 ${j + 1}번째로 옮겼습니다 — 시작 초도 다시 계산했습니다.`, type: 'ok' });
}

/** 블록 시간 바의 숫자 칸 → 모델 반영 */
function applySelBar() {
  const s = state.tlSel;
  if (!s) return;
  const sEl = $('#tlSelStart');
  const eEl = $('#tlSelEnd');
  const start = Number(sEl.value);
  const end = Number(eEl.value);
  if (s.kind === 'seg' || s.kind === 'voice') {
    // 1:1을 끈 나레이션은 이 블록만 따로
    if (s.kind === 'voice' && !narrLinked()) {
      const v = (state.project.audio.voice || []).find((x) => x.id === s.id);
      if (!v) return;
      if (Number.isFinite(start)) v.start = Math.max(0, round(start, 2));
      if (Number.isFinite(end)) v.len = Math.max(0.1, round(end - (v.start || 0), 2));
      afterEdit(['audio']);
      return;
    }
    const segId = s.kind === 'seg' ? s.id : voiceSegId(s.id);
    if (!segId) return;
    const cur = selectedTimes();
    if (!cur) return;
    if (Number.isFinite(end) && Math.abs(end - cur.end) > 1e-4) applySegBlockTimes(segId, s.kind === 'seg' ? s.key : null, { end });
    else if (Number.isFinite(start) && Math.abs(start - cur.start) > 1e-4) applySegBlockTimes(segId, s.kind === 'seg' ? s.key : null, { start });
    afterEdit(['text', 'audio']);
    return;
  }
  if (s.kind === 'clip') {
    const i = Number(s.index);
    const c = state.project.clips[i];
    if (!c || !Number.isFinite(end)) return;
    setClipDuration(c, end - clipStart(i));
    afterEdit(['clips', 'text', 'audio']);
    return;
  }
  if (s.kind === 'narration') {
    const n = state.project.audio.narration;
    if (!n) return;
    if (Number.isFinite(start)) n.start = Math.max(0, round(start, 2));
    if (Number.isFinite(end)) n.duration = Math.max(0.1, round(end - (n.start || 0), 2));
    afterEdit(['audio']);
    return;
  }
  if (s.kind === 'bgm') {
    const b = state.project.audio.bgm;
    if (!b) return;
    if (Number.isFinite(start)) b.start = clamp(round(start, 2), 0, Math.max(0, totalDuration() - 0.1));
    if (Number.isFinite(end)) b.end = clamp(round(end, 2), (b.start || 0) + 0.1, totalDuration());
    afterEdit(['audio']);
    return;
  }
  if (s.kind === 'notice') {
    const ad = state.project.ad;
    if (!ad) return;
    const dur = Math.max(0.1, totalDuration());
    if (Number.isFinite(start)) ad.start = clamp(round(start, 2), 0, dur - 0.1);
    if (Number.isFinite(end)) ad.end = clamp(round(end, 2), (ad.start || 0) + 0.1, dur);
    afterEdit([]);
    return;
  }
  if (s.kind === 'sfx') {
    const it = (state.project.audio.sfx || []).find((x) => x.id === s.id);
    if (!it) return;
    if (Number.isFinite(start)) it.t = clamp(round(start, 2), 0, Math.max(0, totalDuration()));
    if (Number.isFinite(end)) it.dur = clamp(round(end - it.t, 2), 0.05, sfxDuration(it.key));
    afterEdit(['audio']);
  }
}

/** ◀ ▶ 0.1초 미세 이동 (시작·끝을 같은 방향으로) */
function nudgeSelected(delta) {
  const s = state.tlSel;
  if (!s) return;
  const t = selectedTimes();
  if (!t) return;
  if (s.kind === 'seg' || s.kind === 'voice') {
    if (s.kind === 'voice' && !narrLinked()) {
      const v = (state.project.audio.voice || []).find((x) => x.id === s.id);
      if (v) { v.start = Math.max(0, round((Number(v.start) || 0) + delta, 2)); afterEdit(['audio']); }
      return;
    }
    const segId = s.kind === 'seg' ? s.id : voiceSegId(s.id);
    if (segId) applySegBlockTimes(segId, s.kind === 'seg' ? s.key : null, { move: t.start + delta });
    afterEdit(['text', 'audio']);
  } else if (s.kind === 'narration') {
    const n = state.project.audio.narration;
    if (!n) return;
    n.start = Math.max(0, round((n.start || 0) + delta, 2));
    afterEdit(['audio']);
  } else if (s.kind === 'bgm') {
    const b = state.project.audio.bgm;
    if (!b) return;
    const shift = delta;
    b.start = Math.max(0, round((b.start || 0) + shift, 2));
    if (Number(b.end) > 0) b.end = round(Number(b.end) + shift, 2);
    afterEdit(['audio']);
  } else if (s.kind === 'sfx') {
    const it = (state.project.audio.sfx || []).find((x) => x.id === s.id);
    if (!it) return;
    it.t = Math.max(0, round((it.t || 0) + delta, 2));
    afterEdit(['audio']);
  } else if (s.kind === 'notice') {
    const ad = state.project.ad;
    if (!ad) return;
    const dur = Math.max(0.1, totalDuration());
    ad.start = clamp(round((ad.start || 0) + delta, 2), 0, dur - 0.1);
    if (Number(ad.end) > 0) ad.end = clamp(round(Number(ad.end) + delta, 2), ad.start + 0.1, dur);
    afterEdit([]);
  } else if (s.kind === 'clip') {
    const i = Number(s.index);
    if (i > 0 || delta < 0) moveClipBy(i, delta);
  }
}

function afterEdit(panels = []) {
  persist();
  emit('project', { panels, select: false });
}

// ── 포인터: 선택 · 이동 · 양 끝 길이 조절 ────────────────
let scrubbing = false;
let drag = null;

function onPointerDown(e) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  const blockEl = e.target.closest('.tl-block');
  if (blockEl) {
    const d = descOf(blockEl);
    selectBlock(d, { focus: true });
    const mode = edgeMode(e, blockEl);
    if (mode === 'none') { e.preventDefault(); return; }
    const times = selectedTimes();
    if (!times) { e.preventDefault(); return; }
    drag = {
      d,
      el: blockEl,
      mode,
      x0: e.clientX,
      t0: times.start,
      t1: times.end,
      changed: false,
      reorder: null,
    };
    blockEl.classList.add('drag');
    document.body.classList.add('tl-dragging');
    // 터치에서도 끌기가 쫭득하게: 포인터를 블록에 붙잡아 둡니다(화면 밖으로 나가도 계속 추적).
    try { blockEl.setPointerCapture(e.pointerId); } catch (err) { /* 무시 */ }
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp, { once: true });
    window.addEventListener('pointercancel', onDragUp, { once: true });
    e.preventDefault();
    return;
  }
  // 빈 곳 → 재생 위치 이동
  scrubbing = true;
  seek(xToTime(e.clientX));
  try { contentEl.setPointerCapture(e.pointerId); } catch (err) { /* 무시 */ }
  e.preventDefault();
}

/** 왼쪽 끝/오른쪽 끝/이동 판정 (핸들 손가락·마우스 모두 10~14px) */
function edgeMode(e, el) {
  const h = e.target.closest('.tl-h');
  if (h) return h.dataset.h === 'l' ? 'start' : 'end';
  const r = el.getBoundingClientRect();
  const edge = Math.min(14, Math.max(6, r.width * 0.4));
  if (e.clientX - r.left <= edge) return 'start';
  if (r.right - e.clientX <= edge) return 'end';
  return 'move';
}

function dragTimes(d, dt) {
  const s = snapSec(drag.t0 + (drag.mode === 'end' ? 0 : dt));
  const e = snapSec(drag.t1 + (drag.mode === 'start' ? 0 : dt));
  return { start: Math.max(0, s), end: Math.max(0, e) };
}

/**
 * 구간 블록 하나의 시간을 적용합니다. (v15d)
 *  · 자막(subtitle)은 구간 시간을, 제목·배지는 그 키의 시간만 바꿉니다.
 *  · 어느 경우에도 다른 줄(제목·배지·고지·클립·나레이션)은 건드리지 않습니다.
 */
function applySegBlockTimes(segId, key, want = {}) {
  const seg = segById(segId);
  if (!seg) return null;
  if (!key || key === 'subtitle') return setSegmentTimes(segId, want);
  const tt = segTimes(seg, key);
  const dur = totalDuration();
  let start = tt.start;
  let end = tt.end;
  if (want.move != null) {
    const len = Math.max(0.2, tt.end - tt.start);
    start = Math.max(0, snapSec(want.move));
    end = start + len;
  } else {
    if (want.start != null) start = Math.max(0, snapSec(want.start));
    if (want.end != null) end = Math.max(start + 0.2, snapSec(want.end));
  }
  if (dur > 0) {
    end = Math.min(end, dur);
    start = Math.min(start, Math.max(0, end - 0.2));
  }
  setSegTimes(seg, key, start, Math.max(start + 0.2, end));
  return segTimes(seg, key);
}

function onDragMove(e) {
  applyDragMove(e);
  updateSelBar();
}

function applyDragMove(e) {
  if (!drag) return;
  const dt = (e.clientX - drag.x0) / pps;
  if (Math.abs(e.clientX - drag.x0) > 2) drag.changed = true;
  const d = drag.d;
  const t = dragTimes(d, dt);

  if (d.kind === 'seg' || d.kind === 'voice') {
    // 1:1을 끈 나레이션: 이 음성만 옮기고 길이를 조절합니다.
    if (d.kind === 'voice' && !narrLinked()) {
      const v = (state.project.audio.voice || []).find((x) => x.id === d.id);
      if (!v) return;
      const ownStart = Number(drag.t0) || 0;
      const ownLen = Math.max(0.1, drag.t1 - drag.t0);
      if (drag.mode === 'move') {
        v.start = Math.max(0, snapSec(ownStart + dt));
      } else if (drag.mode === 'start') {
        const ns = Math.max(0, snapSec(ownStart + dt));
        v.len = round(Math.max(0.1, ownStart + ownLen - ns), 2);
        v.start = ns;
      } else {
        v.len = round(Math.max(0.1, snapSec(drag.t1 + dt) - (Number(v.start) || 0)), 2);
      }
      paint();
      showTip(drag.el, `${(Number(v.start) || 0).toFixed(2)} ~ ${((Number(v.start) || 0) + (Number(v.len) || ownLen)).toFixed(2)}\ucd08`);
      return;
    }
    const segId = d.kind === 'seg' ? d.id : voiceSegId(d.id);
    if (!segId) return;
    if (d.kind === 'seg') {
      if (drag.mode === 'move') applySegBlockTimes(segId, d.key, { move: t.start });
      else if (drag.mode === 'start') applySegBlockTimes(segId, d.key, { start: t.start });
      else applySegBlockTimes(segId, d.key, { end: t.end });
    } else if (drag.mode === 'move') setSegmentTimes(segId, { move: t.start });
    else if (drag.mode === 'start') setSegmentTimes(segId, { start: t.start });
    else setSegmentTimes(segId, { end: t.end });
    paint();
    const seg = segById(segId);
    if (seg) {
      const tt = d.kind === 'seg' ? segTimes(seg, d.key || 'subtitle') : { start: seg.start, end: seg.end };
      showTip(drag.el, `${tt.start.toFixed(2)} ~ ${tt.end.toFixed(2)}초 · ${(tt.end - tt.start).toFixed(2)}초`);
    }
  } else if (d.kind === 'clip') {
    const i = Number(d.index);
    const c = state.project.clips[i];
    if (!c) return;
    if (drag.mode === 'move') {
      // 끌어서 컷 순서 바꾸기 — 놓을 때 실제로 옮깁니다.
      const center = drag.t0 + (drag.t1 - drag.t0) / 2 + dt;
      drag.reorder = reorderIndex(i, center);
      drag.el.style.transform = `translateX(${Math.round(dt * pps)}px)`;
      const n = drag.reorder + 1;
      showTip(drag.el, `${n}번째 컷으로 이동 (놓으면 적용)`);
      return;
    }
    if (setClipDuration(c, drag.mode === 'end' ? t.end - clipStart(i) : t.end - t.start)) {
      paint();
      const st = clipStart(i);
      showTip(drag.el, `${st.toFixed(2)} ~ ${(st + clipDur(c)).toFixed(2)}초 · ${clipDur(c).toFixed(2)}초`);
    }
  } else if (d.kind === 'narration') {
    const n = state.project.audio.narration;
    if (!n) return;
    if (drag.mode === 'move') n.start = Math.max(0, snapSec(drag.t0 + dt));
    else if (drag.mode === 'start') {
      const ns = Math.max(0, snapSec(drag.t0 + dt));
      n.duration = Math.max(0.1, round(drag.t1 - ns, 2));
      n.start = ns;
    } else n.duration = Math.max(0.1, round(t.end - (n.start || 0), 2));
    paint();
    showTip(drag.el, `${(n.start || 0).toFixed(2)} ~ ${((n.start || 0) + (n.duration || 0)).toFixed(2)}초 · ${(n.duration || 0).toFixed(2)}초`);
  } else if (d.kind === 'bgm') {
    const b = state.project.audio.bgm;
    if (!b) return;
    const dur = totalDuration();
    if (drag.mode === 'move') {
      const shift = clamp(snapSec(drag.t0 + dt) - drag.t0, -drag.t0, Math.max(0, dur - drag.t1));
      b.start = round(drag.t0 + shift, 2);
      b.end = round(drag.t1 + shift, 2);
    } else if (drag.mode === 'start') {
      b.start = clamp(snapSec(drag.t0 + dt), 0, drag.t1 - 0.1);
    } else {
      b.end = clamp(snapSec(drag.t1 + dt), (b.start || 0) + 0.1, dur);
    }
    paint();
    const st = Number(b.start) || 0;
    const en = Number(b.end) > 0 ? Number(b.end) : totalDuration();
    showTip(drag.el, `${st.toFixed(2)} ~ ${en.toFixed(2)}초 · ${(en - st).toFixed(2)}초`);
  } else if (d.kind === 'notice') {
    const ad = state.project.ad;
    if (!ad) return;
    const dur = totalDuration();
    if (drag.mode === 'move') {
      const shift = clamp(snapSec(drag.t0 + dt) - drag.t0, -drag.t0, Math.max(0, dur - drag.t1));
      ad.start = round(drag.t0 + shift, 2);
      ad.end = round(drag.t1 + shift, 2);
    } else if (drag.mode === 'start') {
      ad.start = clamp(snapSec(drag.t0 + dt), 0, drag.t1 - 0.1);
    } else {
      ad.end = clamp(snapSec(drag.t1 + dt), (ad.start || 0) + 0.1, dur);
    }
    paint();
    const st = Number(ad.start) || 0;
    const en = Number(ad.end) > 0 ? Number(ad.end) : totalDuration();
    showTip(drag.el, `${st.toFixed(2)} ~ ${en.toFixed(2)}초 · ${(en - st).toFixed(2)}초`);
  } else if (d.kind === 'sfx') {
    const it = (state.project.audio.sfx || []).find((x) => x.id === d.id);
    if (!it) return;
    const nat = sfxDuration(it.key);
    if (drag.mode === 'move') it.t = Math.max(0, snapSec(drag.t0 + dt));
    else if (drag.mode === 'start') {
      const ns = clamp(snapSec(drag.t0 + dt), 0, drag.t1 - 0.05);
      it.dur = round(drag.t1 - ns, 2);
      it.t = ns;
    } else it.dur = clamp(round(t.end - it.t, 2), 0.05, nat);
    paint();
    const len = Number(it.dur) > 0 ? Number(it.dur) : nat;
    showTip(drag.el, `${it.t.toFixed(2)} ~ ${(it.t + len).toFixed(2)}초 · ${len.toFixed(2)}초`);
  }
}

/** 클립을 t 위치로 옮겼을 때 들어갈 순서 */
function reorderIndex(from, center) {
  const clips = state.project.clips;
  const others = clips.filter((_, k) => k !== from);
  let acc = 0;
  for (let k = 0; k < others.length; k++) {
    const d = clipDur(others[k]);
    if (center < acc + d / 2) return k;
    acc += d;
  }
  return others.length;
}

function moveClipBy(index, delta) {
  const p = state.project;
  const i = Number(index);
  const clips = p.clips;
  if (!clips[i]) return;
  const seconds = delta;
  // 시작 시간을 옮기는 대신, 앞 컷과 길이를 주고받아 위치를 맞춥니다.
  if (seconds > 0 && i + 1 < clips.length) {
    const a = clips[i];
    const b = clips[i + 1];
    const take = Math.min(seconds, clipDur(b) - 0.3);
    if (take > 0.05) { setClipDuration(a, clipDur(a) + take); setClipDuration(b, clipDur(b) - take); }
  } else if (seconds < 0 && i > 0) {
    const a = clips[i - 1];
    const take = Math.min(-seconds, clipDur(a) - 0.3);
    if (take > 0.05) { setClipDuration(a, clipDur(a) - take); setClipDuration(clips[i], clipDur(clips[i]) + take); }
  }
  afterEdit(['clips', 'text', 'audio']);
}

function onDragUp() {
  window.removeEventListener('pointermove', onDragMove);
  document.body.classList.remove('tl-dragging');
  hideTip();
  if (!drag) return;
  const d = drag.d;
  const changed = drag.changed;
  const reorder = drag.reorder;
  if (drag.el) {
    drag.el.classList.remove('drag');
    drag.el.style.transform = '';
  }
  drag = null;
  if (d.kind === 'clip' && reorder != null && changed) {
    const p = state.project;
    const from = Number(d.index);
    if (reorder !== from && reorder >= 0 && reorder < p.clips.length) {
      const j = moveClipTo(from, reorder);
      if (j >= 0) {
        state.sel.clip = j;
        state.tlSel = { kind: 'clip', id: null, key: null, index: j };
        emit('toast', { msg: `클립을 ${j + 1}번째로 옮겼습니다.` });
      }
    }
  }
  if (!changed) { renderTimeline(); return; }
  const panels = d.kind === 'clip' ? ['clips', 'text', 'audio'] : (d.kind === 'seg' ? ['text', 'audio'] : ['audio']);
  persist();
  emit('project', { panels, select: false });
}

// 드래그 중 툴팁 (시작~끝 · 길이)
function showTip(el, text) {
  if (!tipEl || !el) return;
  tipEl.textContent = text;
  tipEl.classList.remove('hidden');
  const left = el.offsetLeft + Math.max(0, el.offsetWidth / 2);
  const top = el.offsetTop - 24;
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${Math.max(0, top)}px`;
}

function hideTip() {
  if (tipEl) tipEl.classList.add('hidden');
}

// 빈 곳 스크럽
window.addEventListener('pointermove', (e) => {
  if (!scrubbing || !contentEl) return;
  seek(xToTime(e.clientX));
});
window.addEventListener('pointerup', () => { scrubbing = false; });
