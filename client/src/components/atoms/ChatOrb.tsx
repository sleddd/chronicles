/*
 * The chat button as a little character: a soft teal-to-violet orb with two eyes, drawn as SVG and moved frame by frame (ported from the Smith app's
 * OrbView, the same timings and shapes).
 * - Idle (the chat closed): it floats and breathes, blinks, glances about, hops now and then.
 * - Listening (the chat open): it perks up, eyes wide, and tilts its head, curious.
 * - Thinking (a reply on its way): it looks up and scans side to side while the glow pulses.
 * - A face: when a reply has a cue in asterisks (*smiles*, *laughs*, *winks*…) it makes that face.
 * - A rub (drag back and forth across it): it giggles and wiggles.
 * Still (one calm frame) when the device asks for less motion, and paused while the tab is hidden.
 */
import { useEffect, useRef, useState } from 'react';

export type OrbMode = 'idle' | 'listening' | 'thinking';
export type OrbExpression = 'smile' | 'laugh' | 'wink' | 'frown' | 'surprised' | 'afraid' | 'blink';

/** A cue written in asterisks ("*smiles*", "*winks*") as a face, if it is one. */
export function expressionFromCue(text: string): OrbExpression | null {
  const m = text.match(/\*[^*\n]{1,40}\*/);
  if (!m) return null;
  const cue = m[0].toLowerCase();
  const words: [OrbExpression, string[]][] = [
    ['laugh', ['laugh', 'chuckl', 'giggl']], ['wink', ['wink']], ['smile', ['smil', 'grin', 'beam', 'warmly']],
    ['frown', ['frown', 'sigh', 'wince']], ['surprised', ['gasp', 'surprise', 'wow']], ['afraid', ['afraid', 'nervous', 'gulp', 'shiver']],
  ];
  return words.find(([, w]) => w.some(x => cue.includes(x)))?.[0] ?? null;
}

const TEAL = '#33c7b3';
const VIOLET = '#7d54fa';
const ROSE = '#f28c9e';
const INK = '#08080f';

/** A face's whole life: it eases in, holds, and eases out. */
const FACE_SECONDS = 4;
const GIGGLE_SECONDS = 1.5;
const STILL_MOMENT = 1;

type Mouth = { kind: 'curve'; c: number } | { kind: 'open' } | { kind: 'round' } | { kind: 'small' };

/** Where a face is at a moment (OrbFace in the Smith app). */
function faceAt(kind: OrbExpression | null, t: number, length = FACE_SECONDS) {
  const none = { kind: null as OrbExpression | null, amount: 0, blinkNow: false };
  if (!kind || t < 0 || t >= length) return none;
  const fade = 0.25;
  const amount = Math.min(1, t / fade, (length - t) / fade);
  const blinkNow = kind === 'blink' && ((t > 0.1 && t < 0.25) || (t > 0.45 && t < 0.6));
  return { kind, amount, blinkNow };
}

type Face = ReturnType<typeof faceAt>;
const lerp = (f: Face, to: number) => 1 + (to - 1) * f.amount;
const eyeScaleOf = (f: Face) => f.kind === 'surprised' ? lerp(f, 1.35) : f.kind === 'afraid' ? lerp(f, 1.25) : 1;
const eyeOpenOf = (f: Face) => f.kind === 'smile' ? lerp(f, 0.7) : f.kind === 'wink' || f.kind === 'frown' ? lerp(f, 0.8) : 1;
const eyeDropOf = (f: Face) => f.kind === 'frown' ? 0.015 * f.amount : f.kind === 'smile' || f.kind === 'laugh' ? -0.01 * f.amount : 0;
const browSlantOf = (f: Face) => f.kind === 'frown' ? 16 : f.kind === 'afraid' ? -16 : f.kind === 'surprised' ? 0 : null;
const browLiftOf = (f: Face) => f.kind === 'surprised' ? 0.05 * f.amount : f.kind === 'afraid' ? 0.025 * f.amount : 0;
const cheekGlowOf = (f: Face) => f.kind === 'smile' || f.kind === 'laugh' || f.kind === 'wink' ? 0.6 * f.amount : 0;
function mouthOf(f: Face): Mouth | null {
  if (f.amount <= 0) return null;
  switch (f.kind) {
    case 'smile': case 'wink': return { kind: 'curve', c: 1 };
    case 'laugh': return { kind: 'open' };
    case 'frown': return { kind: 'curve', c: -1 };
    case 'surprised': return { kind: 'round' };
    case 'afraid': return { kind: 'small' };
    default: return null;
  }
}

/** A giggle at a moment: a quick wiggle and little hops that settle away (OrbGiggle). */
function giggleAt(s: number) {
  if (s < 0 || s >= GIGGLE_SECONDS) return { active: false, wiggle: 0, shimmy: 0, hop: 0, squish: 0 };
  const shake = 2 * Math.PI * 5.5;
  const env = Math.min(1, s / 0.06) * Math.pow(1 - s / GIGGLE_SECONDS, 1.4);
  return {
    active: true,
    wiggle: Math.sin(s * shake) * env,
    shimmy: Math.sin(s * shake - Math.PI / 2) * env,
    hop: Math.abs(Math.sin(s * shake / 2)) * env,
    squish: Math.abs(Math.cos(s * shake / 2)) * env * 0.8,
  };
}

/** 0 outside the window; rises over the first quarter, holds, falls over the last. */
function bump(t: number, start: number, length: number) {
  const x = (t - start) / length;
  if (x <= 0 || x >= 1) return 0;
  const edge = 0.25;
  const v = x < edge ? x / edge : x > 1 - edge ? (1 - x) / edge : 1;
  return v * v * (3 - 2 * v);
}

/** Where the head points: yaw (turned left/right) and pitch (nodding / looking up), in degrees. */
function headPose(mode: OrbMode, t: number, scan: number) {
  switch (mode) {
    case 'idle': {
      const g = t % 16;
      const yaw = -22 * bump(g, 1.5, 2.4) + 22 * bump(g, 7.5, 2.4) - 12 * bump(g, 11.2, 1.0) + 4 * Math.sin(t * 0.3);
      const nod = bump(g, 4.6, 1.4) * Math.sin((g - 4.6) / 1.4 * Math.PI * 4) * 9;
      return { yaw, pitch: nod - 10 * bump(g, 13, 2.2) };
    }
    case 'listening': return { yaw: 8 * Math.sin(t * 0.35), pitch: -3 };
    case 'thinking': return { yaw: scan * 14, pitch: -6 + 2 * Math.sin(t * 2.8) };
  }
}

/** A curve across its box (FaceArc): c 1 bows down (a smile), -1 bows up (a frown, a happy eye). */
function arcPath(cx: number, cy: number, w: number, h: number, c: number, closed = false) {
  const minX = cx - w / 2, maxX = cx + w / 2, minY = cy - h / 2, maxY = cy + h / 2;
  const top = c > 0 ? minY : maxY, bottom = c > 0 ? maxY : minY;
  return `M${minX},${top} Q${cx},${bottom + (bottom - top)} ${maxX},${top}${closed ? ' Z' : ''}`;
}

function usePrefersReducedMotion() {
  const [reduce, setReduce] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const on = () => setReduce(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return reduce;
}

/** The time, ticking `fps` times a second while it can be seen and motion is welcome. Each
    tick redraws the orb, which sits on every page: idle it runs at half rate, its slow
    breathing and glances need no more (and phones and iPads keep their battery). */
function useClock(paused: boolean, fps: number) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (paused) return;
    let frame = 0;
    let last = 0;
    const tick = (ms: number) => {
      if (ms - last >= 1000 / fps && document.visibilityState === 'visible') { last = ms; setNow(ms); }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paused, fps]);
  return now;
}

/** Full rate while it listens, thinks, or shows a face or giggle (they move quickly) */
const BUSY_FPS = 30;
const IDLE_FPS = 15;
/** How long after a face or giggle begins it is drawn at full rate */
const LIVELY_MS = FACE_SECONDS * 1000;

export interface ChatOrbProps {
  mode: OrbMode;
  /** The orb's body, in pixels (the glow reaches a little beyond it). */
  size?: number;
  /** A face, and when it began (performance.now() milliseconds). */
  expression?: { kind: OrbExpression; at: number } | null;
  /** When the last giggle began (performance.now() milliseconds). */
  giggledAt?: number;
}

let nextGradient = 0;

export function ChatOrb({ mode, size = 40, expression = null, giggledAt = -Infinity }: ChatOrbProps) {
  const reduce = usePrefersReducedMotion();
  // Whether a face or giggle is still playing is read from the last tick (close enough to switch rate)
  const lastTick = useRef(performance.now());
  const lively = mode !== 'idle'
    || (expression !== null && lastTick.current - expression.at < LIVELY_MS)
    || lastTick.current - giggledAt < LIVELY_MS;
  const ms = useClock(reduce, lively ? BUSY_FPS : IDLE_FPS);
  lastTick.current = ms;
  const ids = useRef(`orb${nextGradient++}`).current;

  // Drawn in a 100-unit body; everything below follows the Smith app's numbers for size 100
  const S = 100;
  const t = reduce ? STILL_MOMENT : ms / 1000;
  const sinceFace = expression ? (ms - expression.at) / 1000 : -1;
  const sinceGiggle = (ms - giggledAt) / 1000;
  const giggle = reduce ? { active: giggleAt(sinceGiggle).active, wiggle: 0, shimmy: 0, hop: 0, squish: 0 } : giggleAt(sinceGiggle);
  const face = giggle.active ? faceAt('laugh', sinceGiggle, GIGGLE_SECONDS) : faceAt(expression?.kind ?? null, sinceFace);

  // Bounce: a small hop every ten seconds or so while idle, squashing as it lands; a pop as a face begins
  const hopCycle = t % 10.5;
  const hop = mode === 'idle' && hopCycle < 0.55 ? Math.sin(hopCycle / 0.55 * Math.PI) : 0;
  const landing = mode === 'idle' && hopCycle >= 0.55 && hopCycle < 0.8 ? Math.sin((hopCycle - 0.55) / 0.25 * Math.PI) : 0;
  const pop = expression && sinceFace >= 0 && sinceFace < 0.6 && !reduce ? Math.sin(sinceFace / 0.6 * Math.PI * 2.5) * Math.exp(-sinceFace * 5) : 0;
  const lift = hop * S * 0.09 + (mode === 'thinking' ? Math.sin(t * 3) * S * 0.015 : 0) + giggle.hop * S * 0.05;

  // Breathing: a slow squash and stretch, and a gentle float
  const breath = Math.sin(t * 1.5);
  const stretchX = 1 + 0.018 * breath + landing * 0.08 - hop * 0.03 + pop * 0.08 + giggle.squish * 0.06;
  const stretchY = 1 - 0.018 * breath + (mode === 'listening' ? 0.03 : 0) - landing * 0.08 + hop * 0.04 + pop * 0.08 - giggle.squish * 0.05;
  const float = mode === 'idle' ? Math.sin(t * 0.9) * S * 0.025 : mode === 'listening' ? Math.sin(t * 1.1) * S * 0.012 : 0;

  // A blink every few seconds (two close together now and then), and now and then a smile in the eyes
  const cycle = t % 4.6;
  const blinking = cycle < 0.13 || (cycle > 0.32 && cycle < 0.43 && Math.floor(t / 4.6) % 3 === 0);
  const lid = blinking || face.blinkNow ? 0.12 : 1;
  const smileCycle = t % 19;
  const eyeSmile = mode === 'idle' && face.kind === null && !reduce && smileCycle > 14.6 && smileCycle < 15.8;

  // Where it is looking
  let gx = 0, gy = 0;
  if (mode === 'idle') {
    const wander = 0.6 * Math.sin(t * 0.55) + 0.4 * Math.sin(t * 0.23 + 1.3);
    const g = t % 11;
    const dart = g > 7 && g < 7.9 ? 1 : g > 8.1 && g < 8.8 ? -1 : 0;
    gx = (dart !== 0 ? dart : wander) * S * 0.07;
    gy = 0.5 * Math.sin(t * 0.37 + 0.6) * S * 0.035;
  } else if (mode === 'listening') {
    gx = (0.6 * Math.sin(t * 0.5) + 0.4 * Math.sin(t * 0.21 + 2)) * S * 0.03;
    gy = -S * 0.01;
  } else {
    const sweep = Math.sin(t * 1.4);
    gx = sweep * (1.2 - 0.2 * sweep * sweep) * S * 0.08;
    gy = -S * 0.06 + S * 0.015 * Math.sin(t * 2.8);
  }
  const head = headPose(mode, t, mode === 'thinking' ? gx / (S * 0.08) : 0);
  const tilt = (mode === 'idle' || mode === 'thinking' ? (gx / S) * 40 : mode === 'listening' ? 5 * Math.sin(t * 0.4) : 0) + giggle.wiggle * 10;
  const glowPulse = mode === 'thinking' ? 0.12 * (1 + Math.sin(t * 2)) : 0;

  const eyeScale = (mode === 'listening' ? 1.22 : 1) * eyeScaleOf(face);
  const eyeW = S * 0.085 * eyeScale;
  const eyeH = S * 0.15 * eyeScale * lid * eyeOpenOf(face);
  const tremble = face.kind === 'afraid' && !reduce ? Math.sin(t * 38) * S * 0.006 * face.amount : 0;
  const laughing = (face.kind === 'laugh' && face.amount > 0.4) || eyeSmile;
  const winking = face.kind === 'wink' && face.amount > 0.3;
  const slant = browSlantOf(face);
  const mouth = mouthOf(face);

  // The face turns with the head: shifted toward the side it looks to, a little foreshortened, down or up with a nod
  const yawRad = (head.yaw * 0.9 * Math.PI) / 180;
  const faceShift = `translate(${(head.yaw / 20) * S * 0.11} ${(head.pitch / 10) * S * 0.045}) scale(${Math.cos(yawRad)} ${Math.cos((head.pitch * 0.9 * Math.PI) / 180)})`;

  const eyeY = -S * 0.06 + gy + eyeDropOf(face) * S;
  const eyeXs = [-(S * 0.1 + eyeW / 2), S * 0.1 + eyeW / 2];
  const cheekOpacity = Math.min(1, 1 + cheekGlowOf(face) + (eyeSmile ? 0.5 : 0)) * 0.45;

  // The body moves from its bottom: squash, stretch and tilt as in the app
  const bodyMove = `translate(${giggle.shimmy * S * 0.035} ${float - lift}) translate(0 50) rotate(${tilt}) scale(${stretchX} ${stretchY}) translate(0 -50)`;

  const view = 150;
  return (
    <svg
      width={size * view / S}
      height={size * view / S}
      viewBox={`${-view / 2} ${-view / 2} ${view} ${view}`}
      aria-hidden="true"
      focusable="false"
      style={{ overflow: 'visible', display: 'block', pointerEvents: 'none' }}
    >
      <defs>
        <radialGradient id={`${ids}-glow`}>
          <stop offset="0%" stopColor={VIOLET} stopOpacity={(mode === 'idle' ? 0.32 : 0.5) + glowPulse} />
          <stop offset="100%" stopColor={VIOLET} stopOpacity={0} />
        </radialGradient>
        <linearGradient id={`${ids}-body`} x1="-50" y1="-50" x2="50" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={TEAL} />
          <stop offset="100%" stopColor={VIOLET} />
        </linearGradient>
        <radialGradient id={`${ids}-shine`} cx="-18" cy="-24" r="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff" stopOpacity={0.35} />
          <stop offset="100%" stopColor="#fff" stopOpacity={0} />
        </radialGradient>
        <filter id={`${ids}-soft`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2" /></filter>
        <filter id={`${ids}-shadow`} x="-50%" y="-50%" width="200%" height="200%">
          <feDropShadow dx="0" dy="0" stdDeviation="9" floodColor={VIOLET} floodOpacity="0.55" />
        </filter>
      </defs>

      {/* Glow behind */}
      <circle r={72} fill={`url(#${ids}-glow)`} />

      <g transform={bodyMove}>
        <g filter={`url(#${ids}-shadow)`}>
          <circle r={50} fill={`url(#${ids}-body)`} />
        </g>
        <circle r={50} fill={`url(#${ids}-shine)`} />

        <g transform={faceShift}>
          {/* Cheeks */}
          {[-26.5, 26.5].map(x => (
            <ellipse key={x} cx={x + gx * 0.5} cy={S * 0.1 + gy * 0.5} rx={6.5} ry={3.75} fill={ROSE} opacity={cheekOpacity} filter={`url(#${ids}-soft)`} />
          ))}

          {/* Eyes, each with a small highlight; happy arcs when laughing */}
          {eyeXs.map((ex, i) => {
            const x = ex + gx + tremble;
            if (laughing) {
              return <path key={i} d={arcPath(x, eyeY, eyeW * 1.5, S * 0.06, -1)} fill="none" stroke={INK} strokeOpacity={0.88} strokeWidth={S * 0.03} strokeLinecap="round" />;
            }
            const shut = winking && i === 1;
            const h = shut ? S * 0.02 : Math.max(S * 0.02, eyeH);
            const d = eyeW * 0.36;
            return (
              <g key={i}>
                <rect x={x - eyeW / 2} y={eyeY - h / 2} width={eyeW} height={h} rx={Math.min(eyeW, h) / 2} fill={INK} fillOpacity={0.88} />
                {!blinking && !face.blinkNow && !shut && (
                  <circle cx={x + eyeW * 0.14} cy={eyeY - h / 2 + d / 2 + eyeH * 0.14} r={d / 2} fill="#fff" fillOpacity={0.85} />
                )}
              </g>
            );
          })}

          {/* Brows: only for a frown, surprise or fear */}
          {slant !== null && [-1, 1].map((side, i) => {
            const w = eyeW * 1.7;
            const cx = side * (S * 0.09 + w / 2) + gx + tremble;
            const cy = -S * 0.06 - eyeH * 0.5 - S * (0.07 + browLiftOf(face)) + gy;
            return (
              <rect key={side} x={cx - w / 2} y={cy - S * 0.012} width={w} height={S * 0.024} rx={S * 0.012}
                fill={INK} fillOpacity={0.75} opacity={face.amount} transform={`rotate(${i === 0 ? slant : -slant} ${cx} ${cy})`} />
            );
          })}

          {/* A mouth, for a face */}
          {mouth && (() => {
            const mx = gx * 0.6 + tremble, my = S * 0.15;
            switch (mouth.kind) {
              case 'curve': return <path d={arcPath(mx, my, S * 0.2, S * 0.07, mouth.c)} fill="none" stroke={INK} strokeOpacity={0.8} strokeWidth={S * 0.032} strokeLinecap="round" opacity={face.amount} />;
              case 'open': return <path d={arcPath(mx, my, S * 0.2, S * 0.11, 1, true)} fill={INK} fillOpacity={0.8} opacity={face.amount} />;
              case 'round': return <ellipse cx={mx} cy={my} rx={S * 0.045} ry={S * 0.055} fill={INK} fillOpacity={0.8} opacity={face.amount} />;
              case 'small': return <ellipse cx={mx} cy={my} rx={S * 0.05} ry={S * 0.0225} fill={INK} fillOpacity={0.8} opacity={face.amount} />;
            }
          })()}
        </g>
      </g>
    </svg>
  );
}
