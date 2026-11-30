// Tone.js playback of a Schedule. Melody / solo / lead / rhythm are electric guitar strings
// through the saved amp (band.ts). Bass is the shared bass voice. Drums are the acoustic kit.
// Without an audio context the old oscillator plucks stand in.
import type { Articulation, Schedule, TrackName, TrackToggles } from "./timeline";
import { midiToFreq } from "../music/theory";
import { mountAcousticHit, type AcousticHit } from "./acousticDrums";
import { buildGuitarAmp, ensureSavedBand, mountBass, savedBand } from "./band";
import { mountCleanPluck } from "./cleanPluck";
import { mountStrings, type LeadSynth, type PolyVoice } from "./electricStrings";
import { isBassStringMidi, TONES, warmToneKind, type WarmToneKind } from "./guitarTone";

type ToneModule = typeof import("tone");
type T = typeof import("tone");
type PolyPluck = PolyVoice;

interface HitVoice {
  triggerAttackRelease(...args: number[]): void;
  dispose(): unknown;
  volume: { value: number };
}

let tonePromise: Promise<ToneModule> | null = null;
export function loadTone(): Promise<ToneModule> {
  if (!tonePromise) tonePromise = import("tone");
  return tonePromise;
}

/** Extra sine thump layered under E/A/D/G attacks for weight. */
interface Punch {
  synth: InstanceType<T["MembraneSynth"]>;
  last: number;
}

interface Voices {
  melody: PolyPluck;
  melodyLow: PolyPluck;
  melodyG: PolyPluck;
  solo: PolyPluck;
  soloLow: PolyPluck;
  soloG: PolyPluck;
  lead: LeadSynth;
  leadLow: LeadSynth;
  leadG: LeadSynth;
  backing: PolyPluck;
  /** Guitar voices are string samples: they carry their own pick attack, so no sine thump. */
  sampled: boolean;
  bass: InstanceType<T["MonoSynth"]>;
  kick: HitVoice;
  snare: HitVoice;
  hat: HitVoice;
  crash: HitVoice;
  click: InstanceType<T["MembraneSynth"]>;
  punch: Record<"melody" | "solo" | "lead" | "backing", Punch>;
  punchG: Record<"melody" | "solo" | "lead", Punch>;
  fx: { dispose(): unknown }[];
}

/**
 * Guitar tracks sum into one amp (mounted separately). Bass and drums keep their own channels.
 */
function buildVoices(Tone: ToneModule, ch: Record<TrackName, InstanceType<T["Channel"]>>): Voices {
  const fx: { dispose(): unknown }[] = [];
  const keep = <N extends { dispose(): unknown }>(n: N) => (fx.push(n), n);
  const strings = mountStrings(Tone);
  const poly = (dest: import("tone").InputNode, opts: typeof TONES.melody, maxPolyphony: number, db: number, release: number): PolyPluck =>
    strings
      ? strings.poly(dest, { db, release })
      : new Tone.PolySynth({ voice: Tone.MonoSynth, options: opts, maxPolyphony }).connect(dest);
  const mono = (dest: import("tone").InputNode, opts: typeof TONES.lead, db: number): LeadSynth =>
    strings ? strings.lead(dest, { db, release: 0.07 }) : new Tone.MonoSynth(opts).connect(dest);
  const makePunch = (dest: import("tone").InputNode, db: number): Punch => {
    const synth = keep(new Tone.MembraneSynth({
      pitchDecay: 0.018, octaves: 1.4,
      oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 0.055, sustain: 0, release: 0.04 },
    }));
    synth.connect(dest);
    synth.volume.value = db;
    return { synth, last: -1 };
  };

  // Track channels are mute switches into the shared amp. Level sits on the voice.
  const melody = poly(ch.melody, TONES.melody, 48, -4, 0.5);
  const melodyLow = poly(ch.melody, TONES.melodyLow, 32, -4, 0.5);
  // Clean guitar (*G) = Guitar Practice Karplus–Strong pluck.
  const melodyG =
    mountCleanPluck(Tone, ch.melody, { db: -4, release: 0.5 }) ??
    poly(ch.melody, TONES.melodyG, 48, -4, 0.5);

  const solo = poly(ch.solo, TONES.solo, 48, -4, 0.3);
  const soloLow = poly(ch.solo, TONES.soloLow, 32, -4, 0.3);
  const soloG =
    mountCleanPluck(Tone, ch.solo, { db: -4, release: 0.3 }) ??
    poly(ch.solo, TONES.soloG, 48, -4, 0.3);

  const lead = mono(ch.lead, TONES.lead, -4);
  const leadLow = mono(ch.lead, TONES.leadLow, -4);
  const leadG = mono(ch.lead, TONES.leadG, -4);

  // Rhythm chords ring for their whole length, so they sit further back than the melody.
  const backing = poly(ch.backing, TONES.backing, 32, -9, 0.12);

  // Short same-register attack layer — pick weight without a bass-guitar sub.
  const punch = {
    melody: makePunch(ch.melody, -16),
    solo: makePunch(ch.solo, -15),
    lead: makePunch(ch.lead, -15),
    backing: makePunch(ch.backing, -18),
  };
  const punchG = {
    melody: makePunch(ch.melody, -17),
    solo: makePunch(ch.solo, -16),
    lead: makePunch(ch.lead, -16),
  };

  const bassLp = keep(new Tone.Filter({ type: "lowpass", frequency: 900, rolloff: -24 }));
  bassLp.connect(ch.bass);
  const bass = mountBass(Tone, bassLp, 0);

  // Acoustic kit one-shots. Synth fallback is only for environments without an audio context.
  const drum = (kind: AcousticHit, db: number, fallback: () => HitVoice): HitVoice =>
    mountAcousticHit(Tone, ch.drums, kind, db) ?? fallback();
  const kick = drum("kick", -2, () => {
    const s = new Tone.MembraneSynth({
      pitchDecay: 0.06, octaves: 4,
      oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 0.25, sustain: 0, release: 0.08 },
    }).connect(ch.drums);
    s.volume.value = -4;
    return s;
  });
  const snare = drum("snare", -3, () => {
    const snareLp = keep(new Tone.Filter({ type: "lowpass", frequency: 2800 }));
    snareLp.connect(ch.drums);
    const s = new Tone.NoiseSynth({
      noise: { type: "pink" },
      envelope: { attack: 0.001, decay: 0.14, sustain: 0 },
    }).connect(snareLp);
    s.volume.value = -8;
    return s;
  });
  const hat = drum("hat", -18, () => {
    const s = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.03, sustain: 0 },
    }).connect(ch.drums);
    s.volume.value = -28;
    return s;
  });
  const crash = drum("crash", -5, () => hat);
  const click = new Tone.MembraneSynth({
    pitchDecay: 0.01, octaves: 2,
    oscillator: { type: "sine" },
    envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.02 },
  }).connect(ch.click);
  click.volume.value = -14;
  return {
    melody, melodyLow, melodyG, solo, soloLow, soloG, lead, leadLow, leadG,
    backing, sampled: !!strings, bass, kick, snare, hat, crash, click, punch, punchG, fx,
  };
}

/** Short attack weight at ~note pitch (not a sub-octave bass thump). */
function thump(p: Punch, at: number, midi: number, velocity: number) {
  if (at - p.last < 0.014) return;
  p.last = at;
  const freq = midiToFreq(midi) * 0.92;
  const vel = Math.min(0.5, velocity * 0.38);
  try {
    p.synth.triggerAttackRelease(freq, 0.05, at, vel);
  } catch { /* ignore */ }
}

function disposeVoices(v: Voices) {
  for (const x of [
    v.melody, v.melodyLow, v.melodyG, v.solo, v.soloLow, v.soloG, v.lead, v.leadLow, v.leadG,
    v.backing, v.bass, v.kick, v.snare, v.hat, v.crash, v.click,
    v.punch.melody.synth, v.punch.solo.synth, v.punch.lead.synth, v.punch.backing.synth,
    v.punchG.melody.synth, v.punchG.solo.synth, v.punchG.lead.synth,
    ...v.fx,
  ]) {
    try {
      x.dispose();
    } catch {
      /* already disposed */
    }
  }
}

function polyFor(v: Voices, part: "melody" | "solo", kind: WarmToneKind): PolyPluck {
  if (part === "melody") return kind === "bass" ? v.melodyLow : kind === "g" ? v.melodyG : v.melody;
  return kind === "bass" ? v.soloLow : kind === "g" ? v.soloG : v.solo;
}

function leadFor(v: Voices, kind: WarmToneKind) {
  return kind === "bass" ? v.leadLow : kind === "g" ? v.leadG : v.lead;
}

function punchFor(v: Voices, part: "melody" | "solo" | "lead", kind: WarmToneKind): Punch | null {
  if (v.sampled) return null;
  if (kind === "bass") return v.punch[part];
  if (kind === "g") return v.punchG[part];
  return null;
}

/**
 * Tone's monophonic voices (MonoSynth/MembraneSynth/NoiseSynth) keep a
 * single "started" state per voice and assert that every start time is strictly
 * greater than the previous one on that same voice. Two hits landing on the same
 * voice at the same instant — e.g. the arrangement puts a crash AND a hat on
 * beat 0, and both are played by the hat NoiseSynth — therefore throw
 * "Start time must be strictly greater than previous start time" and kill playback.
 *
 * Returns the monophonic voice an event plays on, or null for polyphonic tracks
 * (which can freely sound several notes at once).
 */
export function monoVoiceKey(e: Schedule["events"][number]): string | null {
  if (e.track === "drums") return e.drum === "crash" ? "snare" : (e.drum ?? "drums"); // crash plays as snare
  // Lead / bass / click are monophonic: two starts at the same instant throw in Tone.js
  // and abort the rest of the schedule (silence + desync).
  if (e.track === "bass" || e.track === "lead" || e.track === "click") return e.track;
  return null;
}

/**
 * Claim a start time on a monophonic voice. Returns false when another hit was
 * already claimed at (practically) the same instant — one hit is what you'd hear
 * anyway, so the duplicate is dropped instead of crashing Tone.
 */
export function claimMonoStart(claimed: Map<string, number>, voice: string, at: number): boolean {
  const prev = claimed.get(voice);
  if (prev !== undefined && at <= prev + 1e-4) return false;
  claimed.set(voice, at);
  return true;
}

/**
 * The events that can actually be scheduled: polyphonic events untouched,
 * monophonic collisions removed (same-instant repeats on one voice are dropped).
 * Crash now plays as snare, so a hat can sit on the same beat.
 */
export function playableEvents(events: Schedule["events"]): Schedule["events"] {
  const claimed = new Map<string, number>();
  return events.filter((e) => {
    const voice = monoVoiceKey(e);
    return !voice || claimMonoStart(claimed, voice, e.time);
  });
}

/** Bump when the output graph changes so a stale silent bus is rebuilt. */
const GRAPH_GEN = 22;
const ENGINE_STOP_FADE_SEC = 0.12;

export class PlaybackEngine {
  private Tone: ToneModule | null = null;
  private channels: Record<TrackName, InstanceType<T["Channel"]>> | null = null;
  private room: InstanceType<T["Reverb"]> | null = null;
  private master: InstanceType<T["Limiter"]> | null = null;
  private outBus: InstanceType<T["Gain"]> | null = null;
  private voices: Voices | null = null;
  private guitarSum: InstanceType<T["Gain"]> | null = null;
  private ampTrim: InstanceType<T["Gain"]> | null = null;
  private ampFx: { dispose(): unknown }[] = [];
  private ampSig = "";
  private graphGen = 0;
  private startedAt = 0;
  private playing = false;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private fadeRestoreTimer: ReturnType<typeof setTimeout> | null = null;

  async init(): Promise<void> {
    const Tone = await loadTone();
    this.Tone = Tone;
    await Tone.start();
    if (!this.channels || this.graphGen !== GRAPH_GEN) {
      try { this.room?.dispose(); } catch { /* ignore */ }
      try { this.master?.dispose(); } catch { /* ignore */ }
      try { this.outBus?.dispose(); } catch { /* ignore */ }
      try {
        if (this.voices) disposeVoices(this.voices);
      } catch { /* ignore */ }
      try {
        if (this.channels) Object.values(this.channels).forEach((c) => c.dispose());
      } catch { /* ignore */ }
      for (const n of this.ampFx) {
        try { n.dispose(); } catch { /* already gone */ }
      }
      try { this.guitarSum?.dispose(); } catch { /* already gone */ }
      try { this.ampTrim?.dispose(); } catch { /* already gone */ }
      this.voices = null;
      this.channels = null;
      this.guitarSum = null;
      this.ampTrim = null;
      this.ampFx = [];
      this.ampSig = "";
      this.room = null;
      this.master = null;
      this.outBus = null;
      // Out bus lets Stop fade to silence instead of clicking on a hard cut.
      this.outBus = new Tone.Gain(1).toDestination();
      this.master = new Tone.Limiter(-2).connect(this.outBus);
      this.room = new Tone.Reverb({ decay: 1.0, preDelay: 0.01, wet: 0.06 }).connect(this.master);
      await this.room.ready;
      const mk = (db: number, roomy = true) => {
        const c = new Tone.Channel().connect(roomy ? this.room! : this.master!);
        c.volume.value = db;
        return c;
      };
      // Guitar tracks only mute here. They sum into one amp, then a trim brings the mix back down.
      this.guitarSum = new Tone.Gain(1);
      this.ampTrim = new Tone.Gain(10 ** (-12 / 20)).connect(this.room);
      const mkGuitar = () => {
        const c = new Tone.Channel().connect(this.guitarSum!);
        c.volume.value = 0;
        return c;
      };
      this.channels = {
        melody: mkGuitar(), solo: mkGuitar(), lead: mkGuitar(), backing: mkGuitar(),
        bass: mk(-5), drums: mk(-10), click: mk(-10, false),
      };
      this.graphGen = GRAPH_GEN;
    }
    if (!this.voices) this.voices = buildVoices(Tone, this.channels);
    await ensureSavedBand();
    this.mountAmp();
  }

  /** Guitar → the amp saved in settings. Rebuilt when that amp changes. */
  private mountAmp() {
    if (!this.Tone || !this.guitarSum || !this.ampTrim) return;
    const band = savedBand();
    if (this.ampSig === band.signature) return;
    for (const n of this.ampFx) {
      try { n.dispose(); } catch { /* already gone */ }
    }
    this.ampFx = [];
    try { this.guitarSum.disconnect(); } catch { /* not connected yet */ }
    const keep = <N extends { dispose(): unknown }>(n: N) => (this.ampFx.push(n), n);
    const input = buildGuitarAmp(this.Tone, this.ampTrim, band.tone, band.amp, keep);
    this.guitarSum.connect(input);
    this.ampSig = band.signature;
  }

  /** Open the output bus fully (after a soft stop fade). */
  private restoreOutBus() {
    if (this.fadeRestoreTimer) {
      clearTimeout(this.fadeRestoreTimer);
      this.fadeRestoreTimer = null;
    }
    if (!this.outBus || !this.Tone) return;
    try {
      const g = this.outBus.gain;
      const now = this.Tone.now();
      g.cancelScheduledValues(now);
      g.setValueAtTime(1, now);
    } catch { /* ignore */ }
  }

  setTracks(t: TrackToggles) {
    if (!this.channels) return;
    (Object.keys(t) as (keyof TrackToggles)[]).forEach((k) => (this.channels![k].mute = !t[k]));
  }

  /** Seconds since the schedule started, or -1 when stopped. */
  position(): number {
    if (!this.playing || !this.Tone) return -1;
    // Transport timeline matches ScheduledEvent.time (includes count-in).
    return Math.max(0, this.Tone.Transport.seconds);
  }

  isPlaying() {
    return this.playing;
  }

  async play(schedule: Schedule, tracks: TrackToggles, onEnd?: () => void): Promise<void> {
    this.stop();
    await this.init();
    this.restoreOutBus();
    const Tone = this.Tone!;
    const v = this.voices!;
    this.setTracks(tracks);
    // Drop any lingering fret-tap notes so they don't stack under the full arrangement.
    this.releaseHeld();
    v.punch.melody.last = -1;
    v.punch.solo.last = -1;
    v.punch.lead.last = -1;
    v.punch.backing.last = -1;
    v.punchG.melody.last = -1;
    v.punchG.solo.last = -1;
    v.punchG.lead.last = -1;

    const events = playableEvents(schedule.events);
    // Use Transport so heavy custom-partial scheduling can't push note times into the past
    // (that made Learn / riff silent while short decoder previews still worked).
    Tone.Transport.stop();
    Tone.Transport.cancel(0);
    Tone.Transport.seconds = 0;
    Tone.Transport.bpm.value = 120; // event times are absolute seconds; bpm is unused for schedule()

    const f = (ms: number[]) => ms.map((m) => midiToFreq(m));
    const safe = (fn: () => void) => {
      try {
        fn();
      } catch {
        /* one bad hit must not abort the rest of the arrangement */
      }
    };

    for (const e of events) {
      // Leave a little room for release so triggerAttackRelease doesn't slam to silence.
      const dur = Math.max(0.05, e.duration);
      Tone.Transport.schedule((time) => {
        switch (e.track) {
          case "melody":
            safe(() => {
              const midi = e.midis[0] ?? 60;
              const kind = warmToneKind(e.string, midi);
              const vel = Math.min(0.75, e.velocity * 0.9);
              polyFor(v, "melody", kind).triggerAttackRelease(f(e.midis), dur, time, vel);
              const p = punchFor(v, "melody", kind);
              if (p) thump(p, time, midi, vel);
            });
            break;
          case "solo":
            safe(() => {
              const midi = e.midis[0] ?? 60;
              const kind = warmToneKind(e.string, midi);
              const vel = Math.min(0.75, e.velocity * 0.9);
              polyFor(v, "solo", kind).triggerAttackRelease(f(e.midis), dur, time, vel);
              const p = punchFor(v, "solo", kind);
              if (p) thump(p, time, midi, vel);
            });
            break;
          case "lead":
            safe(() => {
              const midi = e.midis[0];
              const kind = warmToneKind(e.string, midi);
              const vel = Math.min(0.75, e.velocity * 0.9);
              playLead(leadFor(v, kind), midi, time, dur, vel, e.art);
              // Palm-muted chugs always get a pick thump; legato hammers stay soft.
              if (!e.art?.legato || (e.art.palmMute ?? 0) > 0.2) {
                const p = punchFor(v, "lead", kind);
                if (p) thump(p, time, midi, vel * (1 + Math.min(0.35, (e.art?.palmMute ?? 0) * 0.35)));
              }
            });
            break;
          case "backing":
            safe(() => {
              v.backing.triggerAttackRelease(f(e.midis), dur, time, Math.min(0.7, e.velocity * 0.65));
              const root = e.midis[0];
              if (!v.sampled && root != null && isBassStringMidi(root)) thump(v.punch.backing, time, root, e.velocity);
            });
            break;
          case "bass":
            safe(() => v.bass.triggerAttackRelease(midiToFreq(e.midis[0]), dur, time, Math.min(1, e.velocity)));
            break;
          case "click":
            safe(() => v.click.triggerAttackRelease(e.velocity > 0.8 ? 1200 : 800, 0.06, time, Math.min(0.7, e.velocity)));
            break;
          case "drums":
            safe(() => {
              const dv = Math.min(0.8, e.velocity);
              if (e.drum === "kick") v.kick.triggerAttackRelease(38, 0.32, time, dv);
              else if (e.drum === "snare" || e.drum === "crash") v.snare.triggerAttackRelease(0.18, time, dv * 0.9);
              else v.hat.triggerAttackRelease(0.03, time, dv * 0.3);
            });
            break;
        }
      }, e.time);
    }

    this.startedAt = Tone.now();
    this.playing = true;
    Tone.Transport.start("+0.05");
    // Soft-end: release voices before killing Transport so the last notes don't click off.
    this.endTimer = setTimeout(() => {
      this.releaseHeld();
      setTimeout(() => {
        this.playing = false;
        try {
          Tone.Transport.stop();
          Tone.Transport.cancel(0);
        } catch { /* ignore */ }
        onEnd?.();
      }, 280);
    }, Math.max(0, schedule.durationSec - 0.05) * 1000);
  }

  /** Play one note (practice / fret taps). Uses the long-ring melody voice so taps sustain
   * without forcing Play’s solo/lead envelopes to stack dozens of long notes (audio crash). */
  async preview(
    midi: number,
    part: "solo" | "lead" | "melody" = "solo",
    seconds = 3.5,
    art?: Articulation,
    string?: number,
  ) {
    await this.init();
    this.restoreOutBus();
    this.channels!.melody.mute = false;
    if (part === "lead" || part === "solo") this.channels![part].mute = false;
    const v = this.voices!;
    const at = this.Tone!.now() + 0.02;
    const kind = warmToneKind(string, midi);
    const vel = kind !== "bright" ? 1 : 0.85;
    const gate = Math.max(seconds, art?.bendSemitones ? 3.2 : 3.5);
    if (part === "lead" && art && (art.bendSemitones || art.slideFromMidi != null || art.vibrato || art.release)) {
      playLead(leadFor(v, kind), midi, at, gate, vel, art);
    } else {
      // Long melody ring (~9s decay) — full tone without overloading arrangement playback.
      polyFor(v, "melody", kind).triggerAttackRelease(midiToFreq(midi), gate, at, vel);
    }
  }

  private releaseHeld() {
    if (!this.voices) return;
    try {
      this.voices.melody.releaseAll();
      this.voices.melodyLow.releaseAll();
      this.voices.melodyG.releaseAll();
      this.voices.solo.releaseAll();
      this.voices.soloLow.releaseAll();
      this.voices.soloG.releaseAll();
      this.voices.backing.releaseAll();
      this.voices.lead.triggerRelease();
      this.voices.leadLow.triggerRelease();
      this.voices.leadG.triggerRelease();
    } catch { /* ignore */ }
  }

  /**
   * Soft stop for Learn / Riffs / Decoder: fade the out bus first, then release
   * voices (release-at-full-volume was the hard cut). Same idea as Theory/By ear.
   */
  stop() {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.playing = false;
    if (this.Tone) {
      try {
        this.Tone.Transport.stop();
        this.Tone.Transport.cancel(0);
        this.Tone.Transport.seconds = 0;
      } catch { /* ignore */ }
    }
    if (this.outBus && this.Tone) {
      try {
        const now = this.Tone.now();
        const g = this.outBus.gain;
        const cur = typeof g.value === "number" ? g.value : 1;
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(cur, 0.0001), now);
        g.linearRampToValueAtTime(0, now + ENGINE_STOP_FADE_SEC);
      } catch { /* ignore */ }
      if (this.fadeRestoreTimer) clearTimeout(this.fadeRestoreTimer);
      const fadeMs = Math.ceil(ENGINE_STOP_FADE_SEC * 1000);
      // Release under silence so envelopes don't click.
      this.fadeRestoreTimer = setTimeout(() => {
        this.releaseHeld();
        this.restoreOutBus();
      }, fadeMs + 40);
    } else {
      this.releaseHeld();
    }
  }
}

/** Schedule one lead note with pitch glides for bends, slides and vibrato. */
export function playLead(synth: LeadSynth, midi: number, at: number, dur: number, vel: number, art?: Articulation) {
  const f = synth.frequency;
  const bend = art?.bendSemitones ?? 0;
  const mute = Math.max(0, Math.min(1, art?.palmMute ?? 0));
  // Palm mute: choke the ring into a short metal chug; punch the pick attack.
  const gate = mute > 0.02 ? Math.max(0.028, Math.min(dur, 0.038 + (1 - mute) * 0.12)) : dur;
  const attackVel = mute > 0.02
    ? Math.min(1, vel * (1.1 + mute * 0.4))
    : (art?.legato ? vel * 0.55 : vel);
  let startMidi = midi;
  if (art?.slideFromMidi != null) startMidi = art.slideFromMidi;
  else if (bend && !art?.release) startMidi = midi - bend;
  synth.triggerAttack(midiToFreq(startMidi), at, attackVel, { legato: !!art?.legato && mute <= 0.02, mute });
  f.cancelScheduledValues(at);
  f.setValueAtTime(midiToFreq(startMidi), at);
  let t = at;
  if (art?.slideFromMidi != null) {
    t = at + Math.min(0.09, gate * 0.4);
    f.exponentialRampToValueAtTime(midiToFreq(midi), t);
  }
  if (bend && mute < 0.45) {
    if (art?.release) {
      const up = at + gate * 0.3, down = at + gate * 0.75;
      f.setValueAtTime(midiToFreq(midi), at + gate * 0.08);
      f.exponentialRampToValueAtTime(midiToFreq(midi + bend), up);
      f.setValueAtTime(midiToFreq(midi + bend), down - gate * 0.15);
      f.exponentialRampToValueAtTime(midiToFreq(midi), down);
      t = down;
    } else {
      t = at + Math.min(0.22, gate * 0.35);
      f.exponentialRampToValueAtTime(midiToFreq(midi), t);
    }
  }
  // Vibrato needs sustain — skip it on choked chugs.
  if (art?.vibrato && mute < 0.35) {
    const rate = 5.5, depth = 0.3; // semitones
    let k = 0;
    for (let x = Math.max(t, at + gate * 0.35); x < at + gate - 0.05; x += 1 / (2 * rate), k++) {
      f.linearRampToValueAtTime(midiToFreq(midi + (k % 2 ? -depth : depth) / 2), x);
    }
  }
  // Freeze pitch at release so leftover glide automation can't pop when the oscillator stops.
  const end = at + gate;
  try {
    const cur = Number(f.getValueAtTime(end));
    f.cancelScheduledValues(end);
    f.setValueAtTime(cur, end);
  } catch { /* ignore */ }
  synth.triggerRelease(end);
}

let shared: PlaybackEngine | null = null;
export function getEngine(): PlaybackEngine {
  if (!shared) shared = new PlaybackEngine();
  return shared;
}
