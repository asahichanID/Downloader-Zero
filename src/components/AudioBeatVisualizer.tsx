import React, { useEffect, useRef } from 'react';

export type VisualizerTheme = 'ytm' | 'spotify';

// Cache AudioContext and MediaElementAudioSourceNodes globally so we never create
// duplicate source nodes for the same <audio>/<video> element (which throws InvalidStateError).
let sharedAudioCtx: AudioContext | null = null;
const connectedSources = new WeakMap<HTMLMediaElement, { source: MediaElementAudioSourceNode; analyser: AnalyserNode }>();

function getOrCreateAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx) {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      sharedAudioCtx = new AudioCtx();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

function isSameOriginUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof window === 'undefined') return false;
  try {
    const parsed = new URL(rawUrl, window.location.href);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Must be called synchronously inside a user click/tap gesture so mobile Safari
 * and Chrome allow Web Audio API to enter 'running' state without muting audio.
 */
export function unlockSharedAudioContext(): void {
  const ctx = getOrCreateAudioCtx();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

function connectAnalyserSafely(
  el: HTMLMediaElement,
  srcUrl?: string | null
): AnalyserNode | null {
  // Only connect Web Audio API to same-origin (or already-connected) media elements
  // so cross-origin direct CDN streams without CORS headers are never muted/silenced.
  const existing = connectedSources.get(el);
  if (existing) return existing.analyser;
  if (!isSameOriginUrl(srcUrl || el.currentSrc || el.src)) {
    return null;
  }
  const ctx = getOrCreateAudioCtx();
  // CRITICAL: Never route an <audio>/<video> through a suspended AudioContext
  // because browsers output complete silence while the context is suspended!
  if (!ctx || ctx.state !== 'running') {
    return null;
  }
  try {
    const source = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.72;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    connectedSources.set(el, { source, analyser });
    return analyser;
  } catch {
    return null;
  }
}

export interface BeatVisualizerController {
  /** Ref callback/object for the 7-bar visualizer inside the cover/video area */
  stageBarsRef: React.RefObject<(HTMLSpanElement | null)[]>;
  /** Ref callback/object for the 5-bar visualizer inside the playback controller bar */
  playerBarsRef: React.RefObject<(HTMLSpanElement | null)[]>;
  /** Ref for the artwork wrapper that gently thumps on every bass kick */
  beatScaleRef: React.RefObject<HTMLDivElement | null>;
  /** Ref for the soft NCS-style glowing aura ring behind the artwork */
  beatGlowRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * High-performance 60fps audio-reactive beat engine (zero React re-renders per frame).
 * - Uses genuine Web Audio API FFT spectrum + bass kick detection whenever the active
 *   stream is same-origin (e.g. /api/proxy-download?inline=1).
 * - Falls back seamlessly to a lively, musical multi-band beat model synced to media
 *   currentTime for direct cross-origin CDN streams (so playback is never blocked by CORS).
 */
export function useAudioBeatVisualizer(
  mediaElRef: React.RefObject<HTMLMediaElement | null>,
  isPlaying: boolean,
  activeSrcUrl: string | undefined,
  stageBarCount = 7,
  playerBarCount = 5
): BeatVisualizerController {
  const stageBarsRef = useRef<(HTMLSpanElement | null)[]>([]);
  const playerBarsRef = useRef<(HTMLSpanElement | null)[]>([]);
  const beatScaleRef = useRef<HTMLDivElement | null>(null);
  const beatGlowRef = useRef<HTMLDivElement | null>(null);

  const stageLevelsRef = useRef<number[]>(new Array(stageBarCount).fill(0.16));
  const playerLevelsRef = useRef<number[]>(new Array(playerBarCount).fill(0.2));
  const bassPulseRef = useRef<number>(0);

  useEffect(() => {
    let rafId = 0;
    let freqBuf: Uint8Array<ArrayBuffer> | null = null;
    let analyser: AnalyserNode | null = null;
    let lastTime = performance.now();
    let silentFrames = 0;

    // Visual arc weights so outer bars taper naturally while center bars lead the melody
    const getArcWeight = (idx: number, count: number): number => {
      const center = (count - 1) / 2;
      const dist = Math.abs(idx - center) / Math.max(1, center);
      return 1 - dist * 0.32;
    };

    const applyDomVisuals = (stageVals: number[], playerVals: number[], bass: number) => {
      const stageNodes = stageBarsRef.current;
      for (let i = 0; i < stageBarCount; i++) {
        const node = stageNodes[i];
        if (!node) continue;
        const v = Math.max(0.12, Math.min(1, stageVals[i] ?? 0.12));
        const px = Math.round(5 + v * 29); // 5px calm resting dot -> 34px lively peak bar
        node.style.height = `${px}px`;
        node.style.opacity = String(0.62 + v * 0.38);
        if (v > 0.55) {
          node.style.filter = `brightness(${(1 + (v - 0.55) * 0.55).toFixed(2)})`;
        } else {
          node.style.filter = 'brightness(1)';
        }
      }

      const playerNodes = playerBarsRef.current;
      for (let i = 0; i < playerBarCount; i++) {
        const node = playerNodes[i];
        if (!node) continue;
        const v = Math.max(0.18, Math.min(1, playerVals[i] ?? 0.18));
        const px = Math.round(4 + v * 16); // 4px calm resting dot -> 20px lively peak bar
        node.style.height = `${px}px`;
        node.style.opacity = String(0.6 + v * 0.4);
      }

      if (beatScaleRef.current) {
        const scale = 1 + bass * 0.036;
        beatScaleRef.current.style.transform = `scale(${scale.toFixed(4)})`;
      }
      if (beatGlowRef.current) {
        const glowOpacity = 0.22 + bass * 0.72;
        const glowScale = 0.98 + bass * 0.075;
        beatGlowRef.current.style.opacity = glowOpacity.toFixed(3);
        beatGlowRef.current.style.transform = `scale(${glowScale.toFixed(4)})`;
      }
    };

    if (isPlaying) {
      const el = mediaElRef.current;
      if (el) {
        analyser = connectAnalyserSafely(el, activeSrcUrl);
        if (analyser) {
          const ctx = getOrCreateAudioCtx();
          if (ctx && ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        }
      }
    }

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      const el = mediaElRef.current;
      const stageTarget = new Array<number>(stageBarCount).fill(0.14);
      const playerTarget = new Array<number>(playerBarCount).fill(0.2);
      let rawBass = 0;
      let usedRealFft = false;

      if (isPlaying && analyser && freqBuf) {
        analyser.getByteFrequencyData(freqBuf);
        let totalSum = 0;
        for (let i = 0; i < freqBuf.length; i++) totalSum += freqBuf[i];
        if (totalSum > 8) {
          silentFrames = 0;
          usedRealFft = true;
          // Sub-bass / kick bins (first 5 bins) drive the NCS-style thump pulse
          let bassSum = 0;
          const bassBins = Math.min(5, freqBuf.length);
          for (let b = 0; b < bassBins; b++) bassSum += freqBuf[b];
          rawBass = Math.pow(bassSum / (bassBins * 255), 1.18);

          // Distribute real frequency spectrum logarithmically across 7 stage bars
          // Order symmetrically: mids/highs outer -> punchy bass/low-mids center
          const bandRanges: Array<[number, number]> = [
            [18, 30], // outer high-mid
            [8, 17],  // mid
            [3, 8],   // low-mid
            [0, 4],   // center bass kick
            [3, 8],   // low-mid
            [10, 20], // mid-high
            [22, 38]  // outer sparkle
          ];
          for (let i = 0; i < stageBarCount; i++) {
            const [lo, hi] = bandRanges[i % bandRanges.length];
            const end = Math.min(freqBuf.length, hi + 1);
            let sum = 0;
            let count = 0;
            for (let b = lo; b < end; b++) {
              sum += freqBuf[b];
              count++;
            }
            const norm = count > 0 ? sum / (count * 255) : 0;
            stageTarget[i] = Math.min(1, Math.pow(norm * 1.12, 0.92) * getArcWeight(i, stageBarCount) + rawBass * 0.14);
          }

          // Distribute across 5 player bars (outer highs -> center bass)
          const pRanges: Array<[number, number]> = [
            [14, 28],
            [4, 11],
            [0, 5],
            [5, 13],
            [16, 34]
          ];
          for (let i = 0; i < playerBarCount; i++) {
            const [lo, hi] = pRanges[i % pRanges.length];
            const end = Math.min(freqBuf.length, hi + 1);
            let sum = 0;
            let count = 0;
            for (let b = lo; b < end; b++) {
              sum += freqBuf[b];
              count++;
            }
            const norm = count > 0 ? sum / (count * 255) : 0;
            playerTarget[i] = Math.min(1, Math.pow(norm * 1.16, 0.95) * getArcWeight(i, playerBarCount) + rawBass * 0.12);
          }
        } else {
          silentFrames++;
        }
      }

      // Musical beat-synced fallback when cross-origin CDN doesn't expose CORS FFT data
      if (isPlaying && (!usedRealFft || silentFrames > 10)) {
        const t = el && !isNaN(el.currentTime) && el.currentTime > 0 ? el.currentTime : now / 1000;
        // ~124 BPM rhythmic pulse with natural song-section energy variation
        const beatPhase = (t * 2.066) % 1;
        const barPhase = (t * 0.516) % 1;
        const energyEnvelope = 0.72 + 0.28 * Math.sin(t * 0.37) * Math.cos(t * 0.19);
        const kick = Math.exp(-beatPhase * 5.2); // sharp punchy attack, smooth exponential drop
        const offBeat = Math.exp(-(((beatPhase + 0.5) % 1) * 7.5)) * 0.45;
        const snare = Math.exp(-(((barPhase + 0.5) % 0.5) * 9.0)) * 0.38;

        rawBass = Math.min(1, (kick * 0.95 + offBeat * 0.28) * energyEnvelope);

        for (let i = 0; i < stageBarCount; i++) {
          const arc = getArcWeight(i, stageBarCount);
          const centerDist = Math.abs(i - (stageBarCount - 1) / 2);
          const wave =
            0.5 +
            0.5 * Math.sin(t * (5.2 + i * 1.35) + i * 1.15) * 0.65 +
            0.5 * Math.cos(t * (9.1 - i * 0.75) - i * 0.8) * 0.35;
          const kickWeight = Math.max(0.28, 1 - centerDist * 0.24);
          const raw = (rawBass * kickWeight * 0.72 + snare * (centerDist === 2 ? 0.5 : 0.22) + wave * 0.36) * energyEnvelope;
          stageTarget[i] = Math.max(0.16, Math.min(1, raw * arc + 0.08));
        }

        for (let i = 0; i < playerBarCount; i++) {
          const arc = getArcWeight(i, playerBarCount);
          const centerDist = Math.abs(i - (playerBarCount - 1) / 2);
          const wave = 0.5 + 0.5 * Math.sin(t * (6.1 + i * 1.55) + i * 0.95);
          const kickWeight = Math.max(0.32, 1 - centerDist * 0.28);
          const raw = (rawBass * kickWeight * 0.75 + wave * 0.38) * energyEnvelope;
          playerTarget[i] = Math.max(0.2, Math.min(1, raw * arc + 0.08));
        }
      }

      // Snappy attack / velvety exponential decay (authentic NCS visualizer feel)
      const attack = Math.min(1, dt * 22);
      const decay = Math.min(1, dt * 8.5);

      const sLevels = stageLevelsRef.current;
      for (let i = 0; i < stageBarCount; i++) {
        const cur = sLevels[i] ?? 0.14;
        const tgt = isPlaying ? stageTarget[i] : 0.12;
        sLevels[i] = cur + (tgt - cur) * (tgt > cur ? attack : decay);
      }

      const pLevels = playerLevelsRef.current;
      for (let i = 0; i < playerBarCount; i++) {
        const cur = pLevels[i] ?? 0.2;
        const tgt = isPlaying ? playerTarget[i] : 0.18;
        pLevels[i] = cur + (tgt - cur) * (tgt > cur ? attack : decay);
      }

      const bassCur = bassPulseRef.current;
      const bassTgt = isPlaying ? rawBass : 0;
      bassPulseRef.current = bassCur + (bassTgt - bassCur) * (bassTgt > bassCur ? Math.min(1, dt * 26) : Math.min(1, dt * 6.5));

      applyDomVisuals(sLevels, pLevels, bassPulseRef.current);

      // Keep running smoothly while playing OR while decaying back to rest after pause
      const stillSettling =
        bassPulseRef.current > 0.008 ||
        sLevels.some((v) => v > 0.14) ||
        pLevels.some((v) => v > 0.2);

      if (isPlaying || stillSettling) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [mediaElRef, isPlaying, activeSrcUrl, stageBarCount, playerBarCount]);

  return {
    stageBarsRef,
    playerBarsRef,
    beatScaleRef,
    beatGlowRef
  };
}

interface EqualizerBarsProps {
  barsRef: React.RefObject<(HTMLSpanElement | null)[]>;
  count: number;
  theme: VisualizerTheme;
  variant: 'stage' | 'player';
  isPlaying: boolean;
}

/**
 * Rounded pill-shaped vertical equalizer bars with rich platform-themed gradients
 * and live glow intensity driven directly by the beat controller.
 */
export const EqualizerBars: React.FC<EqualizerBarsProps> = React.memo(({
  barsRef,
  count,
  theme,
  variant,
  isPlaying
}) => {
  const isStage = variant === 'stage';

  // Rich multi-stop gradient bars (not flat single-color or cheap rainbow RGB)
  const getBarClass = (idx: number): string => {
    const center = (count - 1) / 2;
    const isCenter = Math.abs(idx - center) <= 0.6;
    if (theme === 'ytm') {
      if (isCenter) {
        return 'bg-gradient-to-t from-[#ff0000] via-[#ff3b30] to-[#ffd1cf] shadow-[0_0_12px_rgba(255,40,40,0.65)]';
      }
      return idx % 2 === 0
        ? 'bg-gradient-to-t from-[#b91c1c] via-[#ff1e1e] to-[#ff857d] shadow-[0_0_9px_rgba(255,30,30,0.45)]'
        : 'bg-gradient-to-t from-[#dc2626] via-[#ff4b4b] to-[#ffb3ad] shadow-[0_0_10px_rgba(255,60,60,0.5)]';
    }
    // Spotify theme: deep emerald -> iconic Spotify green -> luminous mint-lime tip
    if (isCenter) {
      return 'bg-gradient-to-t from-[#0f8a3c] via-[#1DB954] to-[#c7ffdb] shadow-[0_0_12px_rgba(29,185,84,0.65)]';
    }
    return idx % 2 === 0
      ? 'bg-gradient-to-t from-[#0d6e30] via-[#19b34f] to-[#74f29e] shadow-[0_0_9px_rgba(29,185,84,0.45)]'
      : 'bg-gradient-to-t from-[#138f40] via-[#1ed760] to-[#a9f7c3] shadow-[0_0_10px_rgba(30,215,96,0.5)]';
  };

  return (
    <div
      className={`flex items-end ${
        isStage ? 'gap-[5px] h-10 px-2.5 py-2 rounded-full bg-black/45 backdrop-blur-md border border-white/12' : 'gap-[3px] h-6'
      } transition-opacity duration-300 ${
        isPlaying ? 'opacity-100' : isStage ? 'opacity-70' : 'opacity-55'
      }`}
      aria-hidden="true"
    >
      {Array.from({ length: count }).map((_, idx) => (
        <span
          key={idx}
          ref={(el) => {
            barsRef.current[idx] = el;
          }}
          style={{ height: isStage ? '6px' : '5px' }}
          className={`${isStage ? 'w-[5px]' : 'w-[3.5px]'} rounded-full will-change-[height,opacity,filter] ${getBarClass(idx)}`}
        />
      ))}
    </div>
  );
});
