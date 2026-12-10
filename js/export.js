// exporter.js — 실제 MP4 내보내기 (WebCodecs + mp4-muxer, 실시간 MediaRecorder 폴백)
import { ArrayBufferTarget, Muxer } from '../vendor/mp4-muxer.mjs';
import { state, totalDuration, locate, clipDur, clipStart } from './state.js';
import { renderFrame, rememberClipStill, getClipStill } from './render.js';
import { buildMix } from './audio.js';
import { videoFor, imageFor, seekVideo, waitVideoReady } from './media.js';
import { clamp } from './util.js';
import { transitionDur } from './fx.js';
import { fitNarrationToSegments } from './narration.js';

const VIDEO_CANDIDATES = [
  { codec: 'avc1.640028', mux: 'avc', label: 'H.264 High' },
  { codec: 'avc1.4D0028', mux: 'avc', label: 'H.264 Main' },
  { codec: 'avc1.42E028', mux: 'avc', label: 'H.264 Baseline' },
  { codec: 'vp09.00.10.08', mux: 'vp9', label: 'VP9' },
];
const AUDIO_CANDIDATES = [
  { codec: 'mp4a.40.2', mux: 'aac', label: 'AAC' },
  { codec: 'opus', mux: 'opus', label: 'Opus' },
];

let cachedSupport = null;

export async function detectSupport(width = 1080, height = 1920, fps = 30, bitrate = 8000000) {
  const out = { video: null, audio: null, webcodecs: false, realtime: !!(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream) };
  if (typeof VideoEncoder !== 'undefined') {
    for (const c of VIDEO_CANDIDATES) {
      try {
        const r = await VideoEncoder.isConfigSupported({ codec: c.codec, width, height, bitrate, framerate: fps });
        if (r.supported) { out.video = c; break; }
      } catch (e) { /* 다음 후보 */ }
    }
  }
  if (out.video && typeof AudioEncoder !== 'undefined') {
    for (const c of AUDIO_CANDIDATES) {
      try {
        const r = await AudioEncoder.isConfigSupported({ codec: c.codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
        if (r.supported) { out.audio = c; break; }
      } catch (e) { /* 다음 후보 */ }
    }
  }
  out.webcodecs = !!(out.video && out.audio);
  cachedSupport = out;
  return out;
}

export function getSupport() { return cachedSupport; }

function exportCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  return { canvas: c, ctx };
}

async function seekClipVideo(clip, local) {
  if (!clip || clip.kind !== 'video') return;
  const v = videoFor(clip.assetId);
  if (!v) return;
  const want = clamp((clip.trimIn || 0) + local * (clip.speed || 1), 0, Math.max(0, (v.duration || 1) - 0.03));
  await waitVideoReady(v, 4000);
  await seekVideo(v, want);
  // 한 번에 못 맞추면 한 번만 더 — 컷 경계에서 엉뚝한 프레임이 잡히지 않게
  if (v.readyState >= 2 && Math.abs(v.currentTime - want) > 0.08) await seekVideo(v, want);
}

function mediaSource(clip) {
  if (!clip) return null;
  if (clip.kind === 'video') {
    const v = videoFor(clip.assetId);
    return v && v.readyState >= 2 && v.videoWidth ? v : null;
  }
  const img = imageFor(clip.assetId);
  return img && img.complete && img.naturalWidth ? img : null;
}

async function drawExportFrame(ctx, t) {
  const loc = locate(t);
  const p = state.project;
  if (loc) {
    const prev = loc.index > 0 ? p.clips[loc.index - 1] : null;
    const type = loc.clip.transition || 'cut';
    const T = prev ? Math.min(transitionDur(p), loc.dur * 0.45, clipDur(prev) * 0.45) : 0;
    const inTransition = !!(prev && T > 0.04 && type !== 'cut' && type !== 'none' && loc.local < T);
    if (inTransition && prev.kind === 'video' && !getClipStill(prev)) {
      // 나가는 컷의 마지막 화면을 먼저 담아 둡니다. 같은 원본을 나눈 컷이면 <video> 하나를
      // 공유해 이 순간을 놓치면 되살릴 수 없습니다(전환에서 앞 컷이 사라져 보임).
      await seekClipVideo(prev, Math.max(0, clipDur(prev) - 0.001));
      const src = mediaSource(prev);
      if (src) rememberClipStill(prev, src);
    }
    await seekClipVideo(loc.clip, loc.local);
  }
  renderFrame(ctx, t);
}

function waitQueue(encoder, max) {
  return new Promise((resolve) => {
    const check = () => {
      if (encoder.encodeQueueSize <= max) resolve();
      else setTimeout(check, 4);
    };
    check();
  });
}

/** WebCodecs 경로 — 프레임을 하나씩 정확히 그려서 인코딩합니다. */
async function exportWithWebCodecs({ width, height, fps, bitrate, support, onProgress, onLog }) {
  const duration = totalDuration();
  const { canvas, ctx } = exportCanvas(width, height);

  if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }

  const mix = await buildMix(duration);
  onLog(`오디오 믹스 완료 (${mix.duration.toFixed(1)}초)`);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    fastStart: 'in-memory',
    video: { codec: support.video.mux, width, height, frameRate: fps },
    audio: { codec: support.audio.mux, numberOfChannels: 2, sampleRate: 48000 },
  });

  let encodeError = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (e) { encodeError = e; } },
    error: (e) => { encodeError = e; },
  });
  const videoConfig = {
    codec: support.video.codec,
    width, height,
    bitrate: Math.round(bitrate),
    framerate: fps,
    latencyMode: 'quality',
  };
  if (support.video.mux === 'avc') videoConfig.avc = { format: 'avc' };
  venc.configure(videoConfig);

  const aenc = new AudioEncoder({
    output: (chunk, meta) => { try { muxer.addAudioChunk(chunk, meta); } catch (e) { encodeError = e; } },
    error: (e) => { encodeError = e; },
  });
  aenc.configure({ codec: support.audio.codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
  onLog(`코덱: ${support.video.label} + ${support.audio.label}`);

  // 1) 오디오 먼저 인코딩
  const CH = 2;
  const chunkFrames = 4800; // 0.1초
  const planars = [];
  for (let c = 0; c < CH; c++) planars.push(mix.getChannelData(Math.min(c, mix.numberOfChannels - 1)));
  for (let off = 0; off < mix.length; off += chunkFrames) {
    const n = Math.min(chunkFrames, mix.length - off);
    const data = new Float32Array(n * CH);
    for (let c = 0; c < CH; c++) data.set(planars[c].subarray(off, off + n), c * n);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: 48000,
      numberOfFrames: n,
      numberOfChannels: CH,
      timestamp: Math.round((off / 48000) * 1e6),
      data,
    });
    aenc.encode(audioData);
    audioData.close();
    if (aenc.encodeQueueSize > 20) await waitQueue(aenc, 10);
  }
  await aenc.flush();
  onLog('오디오 인코딩 완료');

  // 2) 비디오 프레임
  const total = Math.max(1, Math.round(duration * fps));
  const keyEvery = Math.max(1, Math.round(fps * 2));
  for (let i = 0; i < total; i++) {
    if (encodeError) throw encodeError;
    const t = Math.min(duration - 0.0005, i / fps);
    await drawExportFrame(ctx, t);
    const frame = new VideoFrame(canvas, {
      timestamp: Math.round((i / fps) * 1e6),
      duration: Math.round(1e6 / fps),
    });
    venc.encode(frame, { keyFrame: i % keyEvery === 0 });
    frame.close();
    if (i % 2 === 0) await waitQueue(venc, 6);
    onProgress(0.05 + 0.9 * ((i + 1) / total), `${i + 1} / ${total} 프레임`);
  }
  await venc.flush();
  if (encodeError) throw encodeError;
  muxer.finalize();
  onLog('MP4 컨테이너 완성');
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  return { blob, ext: 'mp4', codecInfo: `${support.video.label} + ${support.audio.label}` };
}

/**
 * 내보내는 동안 화면이 꺼지지 않게 잠급니다.
 *  화면이 꺼지거나 탭이 숨겨지면 브라우저가 rAF와 오디오를 멈춰서, 그 구간이
 *  '정지 화면 + 무음'으로 그대로 녹화됩니다(앞부분 1초 남짓이 멈추던 원인).
 */
async function requestScreenWakeLock() {
  try {
    if (navigator.wakeLock && navigator.wakeLock.request) return await navigator.wakeLock.request('screen');
  } catch (e) { /* 미지원이거나 거부됨 — 아래 안내 문구로 대신합니다 */ }
  return null;
}

/** MediaRecorder 실시간 녹화 경로 — WebCodecs 미지원 환경용. */
async function exportWithRecorder({ width, height, fps, bitrate, onProgress, onLog }) {
  const duration = totalDuration();
  const { canvas, ctx } = exportCanvas(width, height);
  if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }

  const mix = await buildMix(duration);
  onLog('오디오 믹스 완료 — 실시간으로 녹화합니다.');
  if (document.hidden) onLog('지금 이 화면이 가려져 있습니다 — 내보내는 동안 이 화면을 켜 두세요.');

  // ① 첫 프레임 워밍업 — 첫 컷 사진·영상을 미리 디코딩·시킹해 둡니다.
  //    이걸 건너뛰면 녹화 시작 직후 0.3~1.5초가 '정지 화면 + 무음'으로 찍혔습니다.
  await drawExportFrame(ctx, 0);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await drawExportFrame(ctx, 0);

  // ② 화면 꺼짐 잠금 (위 requestScreenWakeLock 설명)
  let wake = await requestScreenWakeLock();
  if (!wake) onLog('화면 꺼짐 잠금을 지원하지 않는 브라우저입니다 — 내보내는 동안 화면을 켜 두세요(다른 앱으로 이동하지 마세요).');

  const MIMES = [
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1.4D0028,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  // isTypeSupported는 '된다'고 하는데 실제 인코딩에서 실패하는 브라우저가 있습니다(예: AAC 인코더 없음).
  //  → 데이터가 하나도 안 나오면 다음 형식으로 한 번 더 시도합니다.
  const candidates = MIMES.filter((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)).concat('');

  let out = null;
  const warnings = [];
  for (let i = 0; i < candidates.length; i++) {
    const mime = candidates[i];
    if (i > 0) onLog(`다른 형식으로 다시 시도합니다 (${mime || '브라우저 기본값'}) — 다시 ${duration.toFixed(0)}초 녹화합니다.`);
    const r = await recordOnce({ mime, canvas, ctx, mix, duration, fps, bitrate, onProgress, onLog });
    warnings.push(...r.warnings);
    out = { ...r, mime };
    if (r.blob && r.blob.size > 0) break;
    onLog(`⚠ ${mime || '기본값'} 녹화에서 데이터가 나오지 않았습니다.`);
  }

  try { wake && wake.release && wake.release(); } catch (e) {}
  if (!out || !out.blob || !out.blob.size) {
    throw new Error('녹화된 데이터가 없습니다(이 브라우저의 영상 녹화가 실패했습니다). 브라우저를 새로 고친 뒤 다시 내보내 주세요.');
  }
  const ext = (out.mime || '').includes('mp4') ? 'mp4' : 'webm';
  if (ext === 'webm') warnings.push('이 브라우저에서는 MP4 녹화가 안 돼 webm으로 저장했습니다 — 인스타·유튜브 업로드가 안 될 수 있으니, 브라우저를 새로 고치거나 PC 크롬에서 다시 내보내 주세요.');
  onLog(`녹화 완료 (${(out.blob.size / 1024 / 1024).toFixed(1)}MB)`);
  warnings.forEach((w) => onLog(`⚠ ${w}`));
  return { blob: out.blob, ext, codecInfo: out.mime || 'MediaRecorder 기본값', warnings };
}

/** 한 가지 형식으로 실제 녹화해 봅니다(실패하면 빈 blob을 돌려줍니다). */
async function recordOnce({ mime, canvas, ctx, mix, duration, fps, bitrate, onProgress, onLog }) {
  const ac = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
  await ac.resume();
  const dest = ac.createMediaStreamDestination();
  const src = ac.createBufferSource();
  src.buffer = mix;
  const gain = ac.createGain();
  gain.gain.value = 1;
  src.connect(gain); gain.connect(dest);

  const videoStream = canvas.captureStream(fps);
  const stream = new MediaStream([...videoStream.getVideoTracks(), ...dest.stream.getAudioTracks()]);

  onLog(`MediaRecorder: ${mime || '기본값'}`);
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: Math.round(bitrate), audioBitsPerSecond: 192000 } : undefined);
  const chunks = [];
  const recErrors = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.onerror = (e) => {
    const msg = String((e && e.error && (e.error.message || e.error.name)) || 'recorder error');
    recErrors.push(msg);
    onLog(`⚠ 녹화 오류: ${msg}`);
  };
  const stopped = new Promise((res) => { rec.onstop = res; });

  await drawExportFrame(ctx, 0);

  const lead = 0.08;                 // 녹화기·오디오를 같은 순간에 붙이기 위한 최소 프리롤(사람이 못 느끼는 길이)
  let t0 = performance.now() + lead * 1000;
  let pausedAt = 0;
  let hideCount = 0;
  let stallCount = 0;
  let lastTick = performance.now();

  const onVisibility = () => {
    if (document.hidden) {
      // 숨겨지는 순간: 녹화와 오디오를 함께 멈춥니다(멈춘 구간은 파일에 안 들어갑니다).
      hideCount++;
      pausedAt = performance.now();
      try { if (rec.state === 'recording') rec.pause(); } catch (e) {}
      try { ac.suspend(); } catch (e) {}
      onLog('화면이 가려져 녹화를 잠시 멈춥니다 — 돌아오면 이어서 녹화합니다.');
    } else if (pausedAt) {
      // 돌아오는 순간: 멈춰 있던 시간만큼 시계를 밀어 오디오와 계속 맞춥니다.
      const gap = performance.now() - pausedAt;
      pausedAt = 0;
      t0 += gap;
      lastTick = performance.now();
      try { ac.resume(); } catch (e) {}
      try { if (rec.state === 'paused') rec.resume(); } catch (e) {}
      requestScreenWakeLock();   // 화면이 돌아오면 잠금을 다시 잡습니다
      onLog(`이어서 녹화합니다 (${(gap / 1000).toFixed(1)}초 쉼).`);
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  const anchor = ac.currentTime;
  rec.start(200);
  src.start(anchor + lead);
  onLog(`녹화 시작 — ${duration.toFixed(1)}초`);

  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      if (recErrors.length) { resolve(); return; }
      if (pausedAt) { lastTick = now; requestAnimationFrame(tick); return; }
      const gapMs = now - lastTick;
      lastTick = now;
      // 0.35초 넘게 프레임을 못 그렸다면 그 구간은 정지 화면으로 녹화됩니다 — 세어 두고 마지막에 알립니다.
      if (gapMs > 350) {
        stallCount++;
        onLog(`⚠ ${(gapMs / 1000).toFixed(1)}초 동안 화면이 멈췄습니다 — 이 구간은 정지 화면이 됩니다.`);
      }
      const t = (now - t0) / 1000;
      if (t >= duration) { resolve(); return; }
      if (t >= -lead) {
        const tt = clamp(t, 0, duration);
        // 비디오 엘리먼트 실시간 동기화
        const loc = locate(tt);
        if (loc && loc.clip.kind === 'video') {
          const v = videoFor(loc.clip.assetId);
          if (v && v.readyState >= 2 && !v.seeking) {
            const want = clamp((loc.clip.trimIn || 0) + loc.local * (loc.clip.speed || 1), 0, Math.max(0, (v.duration || 1) - 0.03));
            if (Math.abs(v.currentTime - want) > 0.3) { try { v.currentTime = want; } catch (e) {} }
            v.playbackRate = clamp(loc.clip.speed || 1, 0.25, 4);
            if (v.paused) v.play().catch(() => {});
          }
        }
        renderFrame(ctx, tt);
        onProgress(clamp(tt / duration, 0, 0.99), `${tt.toFixed(1)} / ${duration.toFixed(1)}초`);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  document.removeEventListener('visibilitychange', onVisibility);
  try { src.stop(); } catch (e) {}
  try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {}
  // 오류로 스스로 끝난 경우 onstop이 오지 않을 수 있어 오래 기다리지 않습니다.
  await Promise.race([stopped, new Promise((r) => setTimeout(r, 2500))]);
  try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
  try { await ac.close(); } catch (e) {}

  const blob = new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
  const warnings = [];
  if (stallCount) warnings.push(`녹화 중 화면이 ${stallCount}번 멈췄습니다 — 그 구간이 정지 화면이면 화면을 켜 둔 채로 한 번 더 내보내 주세요.`);
  if (hideCount) warnings.push(`내보내는 동안 화면이 ${hideCount}번 가려졌습니다 — 멈춘 구간은 빼고 녹화했지만, 처음부터 끝까지 이 화면을 켜 두면 가장 깨끗합니다.`);
  return { blob, warnings };
}

/** 내보내기 진입점 */
export async function exportVideo(opts) {
  const {
    width = 1080, height = 1920, fps = 30, bitrate = 8000000,
    realtime = false, onProgress = () => {}, onLog = () => {},
  } = opts || {};
  // 내보내기 직전에 '음성이 자막보다 긴 구간'을 음성 끝까지 늘려 둡니다 — MP4에서도 말이 끊기지 않게.
  const grow = fitNarrationToSegments({ pad: 0.06 });
  if (grow.grew) onLog(`나레이션이 긴 ${grow.grew}구간의 자막·컷을 음성 끝까지 늘렸습니다 (+${(grow.added || 0).toFixed(2)}초).`);
  const duration = totalDuration();
  if (duration <= 0.05) throw new Error('먼저 사진이나 영상을 추가하세요.');

  const support = await detectSupport(width, height, fps, bitrate);
  if (realtime || !support.webcodecs) {
    if (!support.realtime) throw new Error('이 브라우저에서는 내보내기를 지원하지 않습니다. Chrome 최신 버전을 사용해 주세요.');
    if (!support.webcodecs) onLog('WebCodecs를 쓸 수 없어 실시간 녹화 모드로 내보냅니다.');
    return exportWithRecorder({ width, height, fps, bitrate, onProgress, onLog });
  }
  try {
    return await exportWithWebCodecs({ width, height, fps, bitrate, support, onProgress, onLog });
  } catch (e) {
    console.warn('WebCodecs 내보내기 실패 → 실시간 모드로 재시도', e);
    onLog(`WebCodecs 실패(${e.message || e}) → 실시간 모드로 다시 시도합니다.`);
    onProgress(0, '다시 시도 중…');
    return exportWithRecorder({ width, height, fps, bitrate, onProgress, onLog });
  }
}

/** 현재 프리뷰 프레임을 JPG 썸네일로 저장합니다. */
export async function saveThumbnail({ width = 1080, height = 1920, quality = 0.92 } = {}) {
  const { canvas, ctx } = exportCanvas(width, height);
  const t = clamp(state.time, 0, Math.max(0, totalDuration() - 0.001));
  await drawExportFrame(ctx, t);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
  });
}
