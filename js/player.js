// player.js — 미리보기 재생 엔진 (오디오 믹스 + 캔버스 + 비디오 동기화)
import { $, clamp, debounce, emit } from './util.js';
import { state, totalDuration, locate, clipDur } from './state.js';
import { renderFrame, rememberClipStill, primeFrame } from './render.js';
import { buildMix, audioCtx } from './audio.js';
import { videoFor, seekVideo, waitVideoReady, allVideoEls } from './media.js';
import { stopAllSpeech } from './tts.js';
import { fitNarrationToSegments } from './narration.js';
import { transitionDur } from './fx.js';

const canvas = $('#preview');
const ctx = canvas.getContext('2d', { alpha: false });

let mixBuffer = null;
let mixPromise = null;
let sourceNode = null;
let gainNode = null;
let startCtxTime = 0;
let startPerf = 0;
let startPos = 0;
let raf = null;
let lastSeekKey = '';
let starting = false;
let lastSync = { clipId: null, assetId: null, trimOut: null };

export function invalidateMix() {
  state.mixDirty = true;
  mixBuffer = null;
}

export function getMix() { return mixBuffer; }

export async function ensureMix() {
  if (!state.mixDirty && mixBuffer) return mixBuffer;
  if (mixPromise) return mixPromise;
  state.mixDirty = false;
  mixPromise = buildMix(totalDuration())
    .then((b) => { mixBuffer = b; mixPromise = null; return b; })
    .catch((e) => { console.warn(e); mixPromise = null; return null; });
  return mixPromise;
}

function clockNow() {
  if (sourceNode) return startPos + (audioCtx().currentTime - startCtxTime);
  return startPos + (performance.now() - startPerf) / 1000;
}

function stopSource() {
  if (sourceNode) {
    try { sourceNode.onended = null; sourceNode.stop(); } catch (e) {}
    try { sourceNode.disconnect(); } catch (e) {}
    sourceNode = null;
  }
}

function syncVideos(t) {
  const p = state.project;
  if (!p) return;
  const loc = locate(t);
  const activeId = loc && loc.clip.kind === 'video' ? loc.clip.assetId : null;
  for (const [id, v] of allVideoEls()) {
    if (id !== activeId && !v.paused) { try { v.pause(); } catch (e) {} }
  }
  if (!activeId) { lastSync = { clipId: null, assetId: null, trimOut: null }; return; }
  const v = videoFor(activeId);
  if (!v) return;
  const clip = loc.clip;
  const speed = clamp(clip.speed || 1, 0.25, 4);
  const srcMax = Math.max(0, (v.duration || 1) - 0.03);
  const want = clamp((clip.trimIn || 0) + loc.local * speed, 0, srcMax);

  // ── 이어지는 컷은 절대 seek 하지 않습니다 (검은 프레임의 주범) ──────────────
  //  · 같은 원본을 autocut·✂ 분할로 나눈 연속 컷(|next.trimIn - prev.trimOut| < 0.15)은
  //    같은 <video> 가 이미 그 지점을 재생 중입니다. currentTime 을 다시 넣으면 seek 이 걸려
  //    readyState 가 1로 떨어지고 그 프레임이 검게 비었습니다.
  const prevClip = lastSync.clipId ? clipsOf().find((c) => c.id === lastSync.clipId) : null;
  const continuing = (prevClip && isContinuous(prevClip, clip)) ||
    (lastSync.clipId === clip.id && lastSync.assetId === activeId);

  if (state.playing) {
    if (v.paused) v.play().catch(() => {});
    if (v.readyState >= 2 && !v.seeking) {
      const behind = want - v.currentTime;        // +면 영상이 뒤처짐
      const ad = Math.abs(behind);
      if (continuing && ad <= 1.2) {
        // 끊김 없는 쪽으로 — seek 대신 재생 속도를 잠시 올리거나 낮춰 따라잡습니다.
        // (미리보기 영상은 늘 음소거라 소리 변화는 없습니다)
        const k = ad <= 0.45 ? clamp(1 + behind * 0.9, 0.88, 1.12)
                             : clamp(1 + behind * 0.5, 0.6, 1.4);
        v.playbackRate = clamp(speed * k, 0.25, 4);
      } else if (ad > 0.12) {
        // 장면이 실제로 건너뛰었거나(다른 구간) 크게 벌어졌을 때만 한 번 맞춥니다.
        try { v.currentTime = want; v.playbackRate = speed; } catch (e) {}
      } else {
        v.playbackRate = speed;
      }
    }
  } else {
    if (v.playbackRate !== speed) v.playbackRate = speed;
    if (v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - want) > 0.03) {
      try { v.currentTime = want; } catch (e) {}
    }
  }
  lastSync = { clipId: clip.id, assetId: activeId, trimOut: clip.trimOut };
  if (state.playing) { preSeekNext(loc); maybeCaptureStill(loc, v); }
}

function clipsOf() { return (state.project && state.project.clips) || []; }

/** 같은 원본을 시간 순서대로 이어 붙인 컷인가(무중단 재생 대상) */
function isContinuous(from, to) {
  if (!from || !to || from.kind !== 'video' || to.kind !== 'video') return false;
  if (from.assetId !== to.assetId) return false;
  return Math.abs((Number(to.trimIn) || 0) - (Number(from.trimOut) || 0)) < 0.15;
}

/**
 * 다음 컷이 다른 영상이면 컷 전 1초 안에 미리 trimIn 위치로 대기시켜 둡니다(프리시크).
 * 그 순간이 오면 바로 그려져 검은 틈이 생기지 않습니다.
 */
let preSeekedFor = '';
function preSeekNext(loc) {
  if (!loc) return;
  const next = clipsOf()[loc.index + 1];
  if (!next || next.kind !== 'video') return;
  if (next.assetId === loc.clip.assetId) return;            // 같은 원본은 그대로 이어집니다
  if (loc.dur - loc.local > 1.0) return;
  const key = `${next.id}:${next.trimIn}`;
  if (preSeekedFor === key) return;
  const el = videoFor(next.assetId);
  if (!el || el.readyState < 1 || el.seeking) return;
  const want = clamp(next.trimIn || 0, 0, Math.max(0, (el.duration || 1) - 0.03));
  if (Math.abs(el.currentTime - want) > 0.08) { try { el.currentTime = want; } catch (e) { return; } }
  preSeekedFor = key;
}

/**
 * 컷 전환(페이드·줌·슬라이드)이 곧 시작되면 '나가는 컷'의 마지막 화면을 담아 둡니다.
 * 같은 원본을 나눈 컷은 <video> 하나를 공유해 과거 프레임을 되살릴 수 없기 때문에,
 * 컷 직전에 담아 두지 않으면 전환 순간 앞 컷이 사라져 보입니다.
 */
function maybeCaptureStill(loc, v) {
  const p = state.project;
  if (!p || !loc || !v || v.readyState < 2 || v.seeking) return;
  const next = clipsOf()[loc.index + 1];
  if (!next) return;
  const type = next.transition || 'cut';
  if (type === 'cut' || type === 'none') return;
  const T = Math.min(transitionDur(p), clipDur(next) * 0.45, loc.dur * 0.45);
  if (!(T > 0.04)) return;
  const remain = loc.dur - loc.local;
  if (remain > T && remain <= T + 0.35) rememberClipStill(loc.clip, v);
}

function updateTimeUI(t) {
  const el = $('#timeNow');
  if (el) el.textContent = fmtClock(t);
  const totalEl = $('#timeTotal');
  if (totalEl) totalEl.textContent = fmtClock(totalDuration());
  const scrub = $('#scrub');
  if (scrub && document.activeElement !== scrub) {
    const dur = Math.max(0.001, totalDuration());
    scrub.value = String(Math.round((t / dur) * 1000));
  }
  emit('time', t);
}

function fmtClock(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

export function updatePlayButton() {
  const b = $('#btnPlay');
  if (!b) return;
  b.classList.toggle('playing', state.playing);
  b.setAttribute('aria-label', state.playing ? '일시정지' : '재생');
}

export async function play() {
  // 재생 직전에 '음성이 자막보다 긴 구간'을 음성 끝까지 늘려 둡니다 — 재생 중에 말이 끊기지 않게.
  const fit = fitNarrationToSegments({ pad: 0.06 });
  if (fit.grew) emit('project', { panels: [], select: false });
  const dur = totalDuration();
  if (dur <= 0.01) { emit('need:media'); return; }
  if (state.playing || starting) return;
  starting = true;
  try { await startPlayback(dur); } finally { starting = false; }
}

async function startPlayback(dur) {
  if (state.time >= dur - 0.02) state.time = 0;
  // 재생 전에 브라우저 음성·구간 음성 '듣기'·효과음 미리듣기를 모두 멈춥니다(두 목소리 겹침 방지).
  stopAllSpeech();
  lastSync = { clipId: null, assetId: null, trimOut: null };
  preSeekedFor = '';
  const from = clamp(state.time, 0, Math.max(0, dur - 0.01));
  // 첫 프레임을 미리 디코딩해 두고(캐시 포함), 그 프레임을 화면에 먼저 그려 둡니다.
  // → 재생 버튼을 누른 순간부터 영상이 비지 않습니다.
  const [mix] = await Promise.all([ensureMix(), prewarmAt(from)]);
  renderFrame(ctx, from, { guide: true });
  const ac = audioCtx();
  stopSource();
  if (mix) {
    sourceNode = ac.createBufferSource();
    sourceNode.buffer = mix;
    gainNode = ac.createGain();
    gainNode.gain.value = state.muted ? 0 : 1;
    sourceNode.connect(gainNode);
    gainNode.connect(ac.destination);
    const when = ac.currentTime + 0.06;
    try { sourceNode.start(when, Math.min(from, Math.max(0, mix.duration - 0.01))); } catch (e) { console.warn(e); }
    startCtxTime = when;
  } else {
    startPerf = performance.now();
  }
  startPos = from;
  state.playing = true;
  updatePlayButton();
  emit('play', true);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

export function pause() {
  state.playing = false;
  stopSource();
  cancelAnimationFrame(raf);
  raf = null;
  syncPauseMedia();
  updatePlayButton();
  emit('play', false);
  renderNow();
}

function syncPauseMedia() {
  const p = state.project;
  if (!p) return;
  for (const [id, v] of allVideoEls()) {
    if (!v.paused) { try { v.pause(); } catch (e) {} }
  }
}

function loop() {
  if (!state.playing) return;
  const dur = totalDuration();
  let t = clockNow();
  if (t >= dur) {
    state.time = dur;
    pause();
    seek(dur);
    return;
  }
  state.time = t;
  syncVideos(t);
  renderFrame(ctx, t, { guide: true });
  updateTimeUI(t);
  raf = requestAnimationFrame(loop);
}

export function togglePlay() {
  if (state.playing) pause(); else play();
}

/** 재생 위치 이동 — 재생 중이면 오디오도 그 지점부터 다시 시작합니다. */
export function seek(t) {
  const dur = totalDuration();
  const nt = clamp(t, 0, dur);
  state.time = nt;
  lastSeekKey = '';
  if (state.playing) {
    // 오디오 재시작
    const wasPlaying = state.playing;
    stopSource();
    state.playing = false;
    cancelAnimationFrame(raf);
    state.time = nt;
    if (wasPlaying) play();
  } else {
    lastSeekKey = '';
    renderNow();
    updateTimeUI(nt);
  }
  emit('seek', nt);
}

/** 현재 위치(또는 지정 위치)의 프레임을 그립니다. 텍스트는 즉시, 영상은 시크 후 한 번 더 그립니다. */
export async function renderAt(t, opts = {}) {
  const target = t == null ? state.time : t;
  // 1) 즉시 한 번 — 영상 프레임이 준비되지 않아도 글자·구도는 바로 보이게
  renderFrame(ctx, target, { guide: true });
  // 재생 중에는 여기서 <video> 를 seek 하지 않습니다. seek 하는 순간 readyState 가 떨어져
  // 그 프레임이 검게 비고(깜불임), 재생과 무관한 패널 조작·media-ready 마다 이 함수가 불리면
  // seek → seeked → media-ready → 다시 seek 로 이어져 영상이 계속 깜불입니다. (v15e)
  if (!opts.forceSeek && (state.playing || isPlaying())) return;

  const p = state.project;
  if (!p || opts.seekMedia === false) return;
  const loc = locate(target);
  if (!loc || loc.clip.kind !== 'video') return;
  const v = videoFor(loc.clip.assetId);
  if (!v) return;
  const want = clamp((loc.clip.trimIn || 0) + loc.local * (loc.clip.speed || 1), 0, Math.max(0, (v.duration || 1) - 0.03));
  const key = `${loc.clip.assetId}:${want.toFixed(2)}`;
  if (key === lastSeekKey) return;
  lastSeekKey = key;
  await waitVideoReady(v, 1500);
  await seekVideo(v, want);
  // 2) 정확한 영상 프레임으로 다시
  renderFrame(ctx, target, { guide: true });
}

const renderNow = debounce(() => { renderAt(state.time); updateTimeUI(state.time); }, 24);

/** 재생 시작 전 — 지금 위치의 영상 프레임을 디코딩해 캐시에 담아 둡니다. */
async function prewarmAt(t) {
  const loc = locate(t);
  if (!loc || loc.clip.kind !== 'video') return;
  const v = videoFor(loc.clip.assetId);
  if (!v) return;
  await waitVideoReady(v, 1500);
  const want = clamp((loc.clip.trimIn || 0) + loc.local * (loc.clip.speed || 1), 0, Math.max(0, (v.duration || 1) - 0.03));
  if (v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - want) > 0.05) {
    try { v.currentTime = want; } catch (e) {}
    await waitVideoReady(v, 900);
  }
  if (v.readyState >= 2 && v.videoWidth) primeFrame(loc.clip.assetId, v);
}

export function requestRender() { renderNow(); }

export function resizeCanvas(cssW, cssH) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
    renderNow();
  }
}

export function isPlaying() { return state.playing; }

export function setMuted(m) {
  state.muted = m;
  if (gainNode) gainNode.gain.value = m ? 0 : 1;
  const b = $('#btnMute');
  if (b) b.classList.toggle('active', m);
}

export function initPlayer() {
  const scrub = $('#scrub');
  if (scrub) {
    scrub.addEventListener('input', () => {
      const dur = totalDuration();
      const t = (Number(scrub.value) / 1000) * dur;
      if (state.playing) pause();
      state.time = t;
      emit('time', t);
      renderNow();
    });
  }
  window.addEventListener('media-ready', () => requestRender());
  window.addEventListener('resize', () => {
    const wrap = $('#canvasWrap');
    const c = $('#preview');
    if (!wrap || !c) return;
    const r = c.getBoundingClientRect();
    if (r.width && r.height) resizeCanvas(r.width, r.height);
  });
  const c = $('#preview');
  if (c) {
    // 첫 프레임
    requestAnimationFrame(() => {
      const r = c.getBoundingClientRect();
      if (r.width && r.height) resizeCanvas(r.width, r.height);
      renderNow();
      updateTimeUI(0);
    });
  }
}
