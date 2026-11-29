// splitter.js — 재생헤드에서 클립을 자릅니다(캡컷식 ✂ 분할)
//
//  · 클립: 앞/뒤 두 클립으로 나눕니다. 원본 구간(trimIn/trimOut)이 그대로 이어지고,
//    나뉜 지점에는 전환을 넣지 않습니다(이어지는 장면이므로).
//  · 자막: 자막이 컷과 1:1이면 같은 지점에서 두 칸으로 나누고 글자를 그대로 복사합니다.
//  · 나레이션: 그 자막에 붙어 있던 음성도 같은 지점에서 두 토막으로 잘라 각각 붙입니다.
//    (그래서 전체를 이어 들으면 원래 음성이 그대로 들립니다 — 잘리거나 겹치지 않음)
import { state, clipDur, locate, persist, mixDirty } from './state.js';
import { splitClipAt, CLIP_MIN } from './ripple.js';
import { decodeAudio } from './media.js';
import { sliceBuffer, encodeWav } from './voicesplit.js';
import { addVoiceClip, removeVoiceClip, voiceClips } from './tts.js';
import { syncNarrationToSegments } from './narration.js';
import { emit } from './util.js';

/**
 * 재생헤드 위치에서 클립 하나를 자릅니다.
 * @param {number} t 자를 시각(초) — 보통 지금 재생헤드
 * @returns {Promise<{ok:boolean,msg?:string,index?:number,newIndex?:number,audioNote?:string}>}
 */
export async function splitAtPlayhead(t = state.time) {
  const p = state.project;
  if (!p || !(p.clips || []).length) return { ok: false, msg: '먼저 사진이나 영상을 추가하세요.' };
  const at = Math.round((Number(t) || 0) * 100) / 100;
  const loc = locate(at);
  if (!loc) return { ok: false, msg: '자를 위치를 찾지 못했습니다.' };
  const i = loc.index;
  const c = p.clips[i];
  const d = clipDur(c);
  if (loc.local < CLIP_MIN || d - loc.local < CLIP_MIN) {
    return { ok: false, msg: `재생헤드를 컷 안쪽(앞뒤 ${CLIP_MIN}초 이상)에 두고 눌러 주세요. 지금 위치는 ${loc.local.toFixed(2)}초 지점입니다.` };
  }

  const segsBefore = (p.segments || []).slice().sort((a, b) => a.start - b.start);
  const sameCount = segsBefore.length === p.clips.length;
  const segA0 = sameCount ? segsBefore[i] : null;
  const voice = segA0 ? voiceClips().find((v) => v.segId === segA0.id) : null;

  const cut = splitClipAt(i, at);
  if (!cut) return { ok: false, msg: '이 위치에서는 자를 수 없습니다.' };

  let audioNote = '';
  if (voice && cut.segA && cut.segB) {
    try {
      const base = Math.max(0.5, Math.min(2, Number(p.audio.narrRate) || 1));
      const buf = await decodeAudio(voice.assetId);
      if (!buf || !buf.duration) throw new Error('음성을 읽지 못했습니다.');
      const lead = Math.max(0, Number(voice.lead) || 0);
      const cutIn = Math.min(buf.duration - 0.02, lead + Math.max(0, (at - cut.segStartA) * base));
      if (cutIn > 0.06 && buf.duration - cutIn > 0.06) {
        const head = encodeWav(sliceBuffer(buf, 0, cutIn));
        const tail = encodeWav(sliceBuffer(buf, cutIn, buf.duration));
        removeVoiceClip(voice.id, { forget: true });
        await addVoiceClip({
          blob: head, name: `${voice.name} 1`, start: cut.segA.start, segId: cut.segA.id,
          kind: voice.kind || 'tts', voiceName: voice.voiceName || '', text: voice.text || '',
          lead: voice.lead == null ? null : lead, tail: 0,
        });
        await addVoiceClip({
          blob: tail, name: `${voice.name} 2`, start: cut.segB.start, segId: cut.segB.id,
          kind: voice.kind || 'tts', voiceName: voice.voiceName || '', text: voice.text || '',
          lead: 0, tail: voice.tail == null ? null : voice.tail,
        });
        audioNote = ' 나레이션 음성도 같은 지점에서 두 토막으로 나눴습니다.';
      } else {
        audioNote = ' 나레이션 음성은 조각이 너무 짧아 나누지 못했습니다(3번에서 다시 만들어 주세요).';
      }
    } catch (e) {
      console.warn('음성 분할 실패', e);
      audioNote = ' 나레이션 음성은 나누지 못했습니다(3번에서 확인해 주세요).';
    }
  }

  syncNarrationToSegments({ prune: false });
  mixDirty();
  persist();
  emit('project', { panels: ['clips', 'text', 'audio'], select: false });
  return { ok: true, index: i, newIndex: i + 1, at, audioNote };
}
