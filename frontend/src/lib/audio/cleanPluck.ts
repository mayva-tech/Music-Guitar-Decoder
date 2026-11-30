/**
 * Clean acoustic guitar pluck — Karplus–Strong from Guitar Practice.
 *
 * Soft noise burst, averaged attack, feedback 0.997 / 0.994 (high notes die faster),
 * 1.8 s buffer with a 200 ms linear tail fade. One cached buffer per MIDI note.
 * Used as Music Decoder's clean / normal guitar voice; electricStrings stays for
 * bright/warm and amp-driven lead colours.
 */
import { midiToFreq } from "../music/theory";
import type { PolyVoice, VoiceOptions } from "./electricStrings";

type ToneModule = typeof import("tone");

const SAMPLE_LOW = 37;
const SAMPLE_HIGH = 91;

/** Guitar Practice Karplus–Strong → mono samples, peak ~1. */
export function renderCleanPluck(midi: number, sampleRate = 44100): Float32Array {
  const f = midiToFreq(midi);
  const len = Math.floor(sampleRate * 1.8);
  const d = new Float32Array(len);
  const N = Math.max(2, Math.round(sampleRate / f));
  const r = new Float32Array(N);
  let pv = 0;
  for (let i = 0; i < N; i++) {
    const x = Math.random() * 2 - 1;
    r[i] = (x + pv) / 2;
    pv = x;
  }
  let p = 0;
  const k = f > 500 ? 0.994 : 0.997;
  for (let i = 0; i < len; i++) {
    const nx = p + 1 === N ? 0 : p + 1;
    const v = r[p]!;
    d[i] = v;
    r[p] = k * 0.5 * (v + r[nx]!);
    p = nx;
  }
  const fd = Math.floor(sampleRate * 0.2);
  for (let i = 0; i < fd; i++) d[len - 1 - i]! *= i / fd;
  return d;
}

type Source = InstanceType<ToneModule["ToneBufferSource"]>;
type GainNode = InstanceType<ToneModule["Gain"]>;

interface Bank {
  sampleRate: number;
  buffers: Map<number, AudioBuffer>;
}

let bank: Bank | null = null;

function bankFor(raw: { sampleRate: number; createBuffer(c: number, n: number, sr: number): AudioBuffer }): Bank {
  const sampleRate = Math.min(raw.sampleRate || 44100, 48000);
  if (bank && bank.sampleRate === sampleRate) return bank;
  const buffers = new Map<number, AudioBuffer>();
  for (let m = SAMPLE_LOW; m <= SAMPLE_HIGH; m++) {
    const data = renderCleanPluck(m, sampleRate);
    const buf = raw.createBuffer(1, data.length, sampleRate);
    buf.getChannelData(0).set(data);
    buffers.set(m, buf);
  }
  bank = { sampleRate, buffers };
  return bank;
}

function nearestMidi(hz: number): number {
  const midi = Math.round(69 + 12 * Math.log2(Math.max(1, hz) / 440));
  return Math.max(SAMPLE_LOW, Math.min(SAMPLE_HIGH, midi));
}

class CleanPoly implements PolyVoice {
  readonly volume: { value: number };
  private readonly out: GainNode;
  private readonly live = new Set<Source>();
  private readonly release: number;

  constructor(
    private readonly Tone: ToneModule,
    private readonly b: Bank,
    dest: unknown,
    opts: VoiceOptions = {},
  ) {
    const db = opts.db ?? 0;
    const node = new Tone.Gain(10 ** (db / 20));
    node.connect(dest as import("tone").InputNode);
    this.out = node;
    let level = db;
    this.volume = {
      get value() {
        return level;
      },
      set value(v: number) {
        level = v;
        node.gain.value = 10 ** (v / 20);
      },
    };
    this.release = opts.release ?? 0.3;
  }

  triggerAttackRelease(notes: number | number[], duration: number, time?: number, velocity = 1): this {
    const at = time ?? this.Tone.now();
    for (const hz of Array.isArray(notes) ? notes : [notes]) {
      const key = nearestMidi(hz);
      const base = midiToFreq(key);
      const src = new this.Tone.ToneBufferSource({
        url: this.b.buffers.get(key)!,
        playbackRate: hz / base,
        fadeIn: 0,
        fadeOut: this.release,
        curve: "exponential",
        onended: (ended) => {
          this.live.delete(ended as Source);
        },
      });
      src.connect(this.out);
      this.live.add(src);
      src.start(at, 0, Math.max(0.02, duration), Math.max(0, velocity));
    }
    return this;
  }

  releaseAll(): this {
    const now = this.Tone.now();
    for (const src of [...this.live]) {
      try {
        src.stop(now);
      } catch {
        /* already ended */
      }
    }
    return this;
  }

  dispose(): this {
    for (const src of [...this.live]) {
      try {
        src.dispose();
      } catch {
        /* already gone */
      }
    }
    this.live.clear();
    try {
      this.out.dispose();
    } catch {
      /* already gone */
    }
    return this;
  }
}

/** Clean pluck poly voice, or null when Tone has no audio context (tests). */
export function mountCleanPluck(Tone: ToneModule, dest: unknown, opts?: VoiceOptions): PolyVoice | null {
  try {
    const raw = Tone.getContext().rawContext as unknown as {
      sampleRate: number;
      createBuffer(c: number, n: number, sr: number): AudioBuffer;
    };
    if (!raw || typeof raw.createBuffer !== "function") return null;
    if (typeof Tone.ToneBufferSource !== "function" || typeof Tone.Gain !== "function") return null;
    return new CleanPoly(Tone, bankFor(raw), dest, opts);
  } catch {
    return null;
  }
}
