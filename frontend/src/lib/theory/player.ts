/**
 * Plays TheoryExample events through Tone, lighting visuals via onHighlight.
 * Guitar (lead, chords, single notes) goes through the saved amp. Bass and drums are the shared band.
 */
import {
  ampSignature, masterDb, muteFromAmp, normalizeAmp, type AmpKnobs,
} from "@/lib/audio/amp";
import { buildGuitarAmp, ensureSavedBand, mountBass, savedBand } from "@/lib/audio/band";
import { getEngine, loadTone, playLead } from "@/lib/audio/engine";
import { mountAcousticHit, type AcousticHit } from "@/lib/audio/acousticDrums";
import { mountCleanPluck } from "@/lib/audio/cleanPluck";
import { mountStrings, type LeadSynth, type PolyVoice } from "@/lib/audio/electricStrings";
import { type LeadTone } from "@/lib/audio/leadTone";
import { articulation, palmMuteGate, withPalmMute } from "@/lib/audio/timeline";
import { midiToFreq } from "@/lib/music/theory";
import { TONES, warmToneKind, type WarmToneKind } from "@/lib/audio/guitarTone";
import type { PlayableNote } from "@/lib/types";
import type { TheoryEvent, Timbre } from "./content";
import type { Sound } from "./ear";

type ToneMod = typeof import("tone");

/** A Sound that may carry its own lead line (beats relative to its start). */
export type LeadSound = Sound & { lead?: PlayableNote[] };

export interface PlayOptions {
  /** Lead line (lick notes, beats relative to the example start) played with playLead + articulation. */
  lead?: PlayableNote[];
  /** Amp tone for the lead voice (clean / crunch / distortion / wah / blues). */
  leadTone?: LeadTone;
  /** Amp knobs (0–10). Defaults to the amp saved in settings. */
  amp?: AmpKnobs;
  /** Reschedule the example back to back until stop(). */
  loop?: boolean;
  /**
   * Looping only: called at the start of every pass after the first to get the example to play
   * (so a tempo change applies from the next loop). Falls back to the original example.
   */
  nextExample?: () => LeadSound;
}

export interface TheoryPlayer {
  /** Accepts a full TheoryExample or a Sound (drills have no visual). */
  play(ex: LeadSound, onHighlight: (id: string, on: boolean) => void, opts?: PlayOptions): Promise<void>;
  stop(): void;
  readonly playing: boolean;
}

/** Drum one-shot: acoustic sample, or the synth fallback used in tests. */
interface HitVoice {
  triggerAttackRelease(...args: number[]): void;
  dispose(): unknown;
  volume: { value: number };
}

interface Kit {
  bus: import("tone").Gain;
  pluckBright: PolyVoice;
  pluckWarm: PolyVoice;
  pluckNormal: PolyVoice;
  bass: import("tone").MonoSynth;
  /** Every guitar voice sums here, then the saved amp. */
  guitarSend: import("tone").Gain;
  ampFx: { dispose(): unknown }[];
  ampSig: string;
  kick: HitVoice;
  snare: HitVoice;
  hat: HitVoice;
  click: import("tone").MembraneSynth;
  /** Backing-track kit pieces (open hat, ride, rim click, crash). */
  ohat: HitVoice;
  ride: HitVoice;
  ridePing: HitVoice;
  rim: HitVoice;
  crash: HitVoice;
  /** Built on demand (only when a lead line is played). Two voices per string family so double stops can sound together. */
  lead: LeadRig | null;
  fx: { dispose(): unknown }[];
}

interface LeadVoice {
  synth: LeadSynth;
  /** Seconds (Tone time) until which this voice is busy. */
  busyUntil: number;
}
interface LeadRig {
  tone: LeadTone;
  /** Rebuild when model or knobs change. */
  signature: string;
  pools: Record<"bass" | "g", LeadVoice[]>;
}

/** Connect every guitar voice to the one amp. Rebuilt when the saved (or page) amp changes. */
function ensureAmp(Tone: ToneMod, kit: Kit, tone: LeadTone, ampIn?: AmpKnobs): void {
  const amp = normalizeAmp(ampIn);
  const sig = ampSignature(tone, amp);
  if (kit.ampSig === sig) return;
  for (const n of kit.ampFx) {
    try { n.dispose(); } catch { /* already gone */ }
  }
  kit.ampFx = [];
  try { kit.guitarSend.disconnect(); } catch { /* nothing connected yet */ }
  const keep = <N extends { dispose(): unknown }>(n: N) => (kit.ampFx.push(n), n);
  const input = buildGuitarAmp(Tone, kit.bus, tone, amp, keep);
  kit.guitarSend.connect(input);
  kit.ampSig = sig;
}

function buildLeadRig(Tone: ToneMod, kit: Kit, tone: LeadTone, ampIn?: AmpKnobs): LeadRig {
  const amp = normalizeAmp(ampIn);
  const keep = <N extends { dispose(): unknown }>(n: N) => (kit.fx.push(n), n);
  const vol = masterDb(tone, amp);
  const strings = mountStrings(Tone);
  const mk = (opts: typeof TONES.lead): LeadVoice[] => {
    return [0, 1].map(() => {
      const synth: LeadSynth = keep(
        strings ? strings.lead(kit.guitarSend, { release: 0.07 }) : new Tone.MonoSynth(opts).connect(kit.guitarSend),
      );
      // A string keeps ringing where the oscillator pluck faded fast, so it sits 2 dB lower to
      // leave the same headroom over drums and bass.
      synth.volume.value = strings ? vol - 2 : vol;
      return { synth, busyUntil: 0 };
    });
  };
  return {
    tone,
    signature: ampSignature(tone, amp),
    pools: {
      bass: mk(TONES.leadLow),
      g: mk(TONES.leadG),
    },
  };
}

/** First idle voice in the family's pool (so notes at the same instant use different voices). */
function claimLeadVoice(rig: LeadRig, kind: WarmToneKind, at: number, dur: number): LeadVoice {
  const pool = rig.pools[kind === "bass" ? "bass" : "g"];
  const free = pool.find((v) => v.busyUntil <= at - 1e-4);
  const v = free ?? pool.reduce((a, b) => (a.busyUntil <= b.busyUntil ? a : b));
  v.busyUntil = at + dur + 0.02;
  return v;
}

/** Shared stop fade for Theory / By ear / Find / drills (all use this player). */
const STOP_FADE_SEC = 0.12;

function buildKit(Tone: ToneMod): Kit {
  const fx: { dispose(): unknown }[] = [];
  const keep = <N extends { dispose(): unknown }>(n: N) => (fx.push(n), n);
  // Shared bus so stop can fade to silence instead of hard-cutting disposed nodes.
  const bus = keep(new Tone.Gain(1).toDestination());

  // All guitar sums here. ensureAmp connects this to the saved amp on every play.
  const guitarSend = keep(new Tone.Gain(1));
  const strings = mountStrings(Tone);
  // Pickup colour before the amp, so a bright lesson note and a warm one still differ.
  const color = (lpHz: number, biteDb: number) => {
    const lp = keep(new Tone.Filter({ type: "lowpass", frequency: lpHz, rolloff: -12 }));
    const bite = keep(new Tone.Filter({ type: "peaking", frequency: 2600, Q: 0.9, gain: biteDb }));
    lp.connect(bite);
    bite.connect(guitarSend);
    return lp;
  };

  // Clean / normal = Guitar Practice Karplus–Strong; bright/warm keep the electric model.
  const cleanDest = color(5000, 2);
  const brightDest = color(5600, 5);
  const warmDest = color(3200, -2);
  let pluckNormal: PolyVoice =
    mountCleanPluck(Tone, cleanDest, { release: 0.3 }) ??
    (strings
      ? strings.poly(cleanDest, { release: 0.3 })
      : new Tone.PolySynth({ voice: Tone.MonoSynth, options: TONES.melodyG, maxPolyphony: 16 }).connect(cleanDest));
  let pluckBright: PolyVoice;
  let pluckWarm: PolyVoice;
  if (strings) {
    pluckBright = strings.poly(brightDest, { release: 0.3 });
    pluckWarm = strings.poly(warmDest, { release: 0.3 });
  } else {
    pluckBright = new Tone.PolySynth({
      voice: Tone.MonoSynth,
      options: {
        ...TONES.melodyG,
        filterEnvelope: { ...TONES.melodyG.filterEnvelope, baseFrequency: 560, octaves: 2.7 },
      },
      maxPolyphony: 12,
    }).connect(brightDest);
    pluckWarm = new Tone.PolySynth({
      voice: Tone.MonoSynth,
      options: TONES.melodyLow,
      maxPolyphony: 12,
    }).connect(warmDest);
  }
  // Guitar plucks quieter than bass so the root line reads clearly.
  pluckNormal.volume.value = -8;
  pluckBright.volume.value = -8;
  pluckWarm.volume.value = -8;

  const bass = mountBass(Tone, bus, -4);

  // Acoustic one-shots when the audio context exists; synth fallback keeps tests countable.
  const hit = (kind: AcousticHit, db: number, fallback: () => HitVoice): HitVoice =>
    mountAcousticHit(Tone, bus, kind, db) ?? fallback();

  const kick = hit("kick", -3, () => {
    const s = new Tone.MembraneSynth({
      pitchDecay: 0.06, octaves: 4, oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 0.25, sustain: 0, release: 0.08 },
    }).connect(bus);
    s.volume.value = -4;
    return s;
  });

  const snare = hit("snare", -4, () => {
    const snareLp = keep(new Tone.Filter({ type: "lowpass", frequency: 2800 }));
    snareLp.connect(bus);
    const s = new Tone.NoiseSynth({
      noise: { type: "pink" },
      envelope: { attack: 0.001, decay: 0.14, sustain: 0 },
    }).connect(snareLp);
    s.volume.value = -8;
    return s;
  });

  const hat = hit("hat", -18, () => {
    const s = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.03, sustain: 0 },
    }).connect(bus);
    s.volume.value = -28;
    return s;
  });

  const click = new Tone.MembraneSynth({
    pitchDecay: 0.01,
    octaves: 2,
    oscillator: { type: "sine" },
    envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.02 },
  }).connect(bus);
  click.volume.value = -14;

  const ohat = hit("ohat", -14, () => {
    const ohatHp = keep(new Tone.Filter({ type: "highpass", frequency: 4500 }));
    ohatHp.connect(bus);
    const s = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.002, decay: 0.18, sustain: 0 },
    }).connect(ohatHp);
    s.volume.value = -26;
    return s;
  });

  const rideSample = mountAcousticHit(Tone, bus, "ride", -16);
  const ride = rideSample ?? (() => {
    const rideHp = keep(new Tone.Filter({ type: "highpass", frequency: 5200 }));
    rideHp.connect(bus);
    const s = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.32, sustain: 0 },
    }).connect(rideHp);
    s.volume.value = -30;
    return s;
  })();
  // Never layer a sine ping — that was the every-beat tin-can ting on ride grooves.
  const ridePing: HitVoice = {
    triggerAttackRelease() { /* silenced */ },
    dispose() { /* noop */ },
    volume: { value: -99 },
  };

  const rim = hit("rim", -8, () => {
    const s = new Tone.MembraneSynth({
      pitchDecay: 0.004, octaves: 1.5, oscillator: { type: "triangle" },
      envelope: { attack: 0.001, decay: 0.045, sustain: 0, release: 0.02 },
    }).connect(bus);
    s.volume.value = -16;
    return s;
  });

  const crash = hit("crash", -6, () => {
    const crashHp = keep(new Tone.Filter({ type: "highpass", frequency: 3800 }));
    crashHp.connect(bus);
    const s = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.002, decay: 1.3, sustain: 0 },
    }).connect(crashHp);
    s.volume.value = -23;
    return s;
  });

  return {
    bus, pluckBright, pluckWarm, pluckNormal, bass, guitarSend, ampFx: [], ampSig: "",
    kick, snare, hat, click,
    ohat, ride, ridePing, rim, crash, lead: null, fx,
  };
}

function disposeKit(kit: Kit) {
  for (const x of [
    kit.pluckBright, kit.pluckWarm, kit.pluckNormal, kit.bass, kit.guitarSend,
    kit.kick, kit.snare, kit.hat, kit.click,
    kit.ohat, kit.ride, kit.ridePing, kit.rim, kit.crash, ...kit.fx, ...kit.ampFx,
  ]) {
    try { x.dispose(); } catch { /* ignore */ }
  }
}

/**
 * Fade the bus to silence first, then dispose.
 * Do NOT releaseAll at full volume — that was the hard-cut click on By ear / Theory stop.
 */
function softDisposeKit(Tone: ToneMod, kit: Kit) {
  try {
    const now = Tone.now();
    const g = kit.bus.gain;
    const cur = typeof g.value === "number" ? g.value : 1;
    g.cancelScheduledValues(now);
    g.setValueAtTime(Math.max(cur, 0.0001), now);
    g.linearRampToValueAtTime(0, now + STOP_FADE_SEC);
  } catch { /* ignore */ }
  const later = typeof setTimeout === "function" ? setTimeout : null;
  // Dispose only after the fade so queued notes die into silence, not a clip.
  later?.(() => {
    try {
      kit.pluckBright.releaseAll();
      kit.pluckWarm.releaseAll();
      kit.pluckNormal.releaseAll();
      kit.bass.triggerRelease();
    } catch { /* ignore */ }
    try { disposeKit(kit); } catch { /* ignore */ }
  }, Math.ceil(STOP_FADE_SEC * 1000) + 40);
}

function pluckFor(kit: Kit, timbre?: Timbre) {
  if (timbre === "bright") return kit.pluckBright;
  if (timbre === "warm") return kit.pluckWarm;
  return kit.pluckNormal;
}

/** Bump when kit levels / voices change so a live session rebuilds. */
const KIT_GEN = 13;

class TheoryPlayerImpl implements TheoryPlayer {
  private kit: Kit | null = null;
  private kitGen = 0;
  private Tone: ToneMod | null = null;
  private _playing = false;
  private run = 0;
  private lit = new Set<string>();
  private resolvePlay: (() => void) | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private onHighlight: ((id: string, on: boolean) => void) | null = null;

  get playing() {
    return this._playing;
  }

  private async ensure() {
    const Tone = await loadTone();
    this.Tone = Tone;
    await Tone.start();
    if (!this.kit || this.kitGen !== KIT_GEN) {
      if (this.kit) softDisposeKit(Tone, this.kit);
      this.kit = buildKit(Tone);
      this.kitGen = KIT_GEN;
    }
  }

  private clearHighlights() {
    const cb = this.onHighlight;
    if (!cb) { this.lit.clear(); return; }
    for (const id of [...this.lit]) cb(id, false);
    this.lit.clear();
  }

  stop() {
    this.run += 1;
    this._playing = false;
    if (this.endTimer) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    try {
      this.Tone?.getDraw().cancel(0);
    } catch { /* ignore */ }
    if (this.kit && this.Tone) {
      // Fade then dispose so queued absolute-time notes die without a click.
      softDisposeKit(this.Tone, this.kit);
      this.kit = null;
    }
    this.clearHighlights();
    const done = this.resolvePlay;
    this.resolvePlay = null;
    done?.();
  }

  async play(ex: LeadSound, onHighlight: (id: string, on: boolean) => void, opts?: PlayOptions): Promise<void> {
    this.stop();
    try { getEngine().stop(); } catch { /* ignore */ }
    const myRun = ++this.run;
    this._playing = true;
    this.onHighlight = onHighlight;
    await this.ensure();
    if (this.run !== myRun) return;
    await ensureSavedBand();
    if (this.run !== myRun) return;
    const Tone = this.Tone!;
    const kit = this.kit!;

    const lead = opts?.lead && opts.lead.length ? [...opts.lead].sort((a, b) => a.start_beat - b.start_beat) : null;
    const band = savedBand();
    const wantTone = opts?.leadTone ?? band.tone;
    const wantAmp = normalizeAmp(opts?.amp ?? band.amp);
    ensureAmp(Tone, kit, wantTone, wantAmp);
    const wantSig = ampSignature(wantTone, wantAmp);
    if (lead && (!kit.lead || kit.lead.signature !== wantSig)) {
      try { kit.lead = buildLeadRig(Tone, kit, wantTone, wantAmp); } catch { kit.lead = null; }
    }
    // Per-string previous note (for slides / legato), in beat order. Same for every pass.
    const leadPrev = new Map<PlayableNote, PlayableNote | undefined>();
    if (lead) {
      const last: Record<number, PlayableNote | undefined> = {};
      for (const n of lead) {
        leadPrev.set(n, last[n.string]);
        last[n.string] = n;
      }
    }

    /** Schedules one pass of the example (backing, lead, highlights) starting at `t0`; returns its length in seconds. */
    const schedulePass = (cur: LeadSound, t0: number): number => {
    const beatSec = 60 / cur.bpm;
    // A pass may carry its own lead line (backing tracks change it bar by bar); otherwise use opts.lead.
    const passLead = cur.lead && cur.lead.length ? [...cur.lead].sort((a, b) => a.start_beat - b.start_beat) : lead;
    if (passLead && (!kit.lead || kit.lead.signature !== wantSig)) {
      try { kit.lead = buildLeadRig(Tone, kit, wantTone, wantAmp); } catch { kit.lead = null; }
    }
    const passPrev = passLead === lead ? leadPrev : new Map<PlayableNote, PlayableNote | undefined>();
    if (passLead && passLead !== lead) {
      const last: Record<number, PlayableNote | undefined> = {};
      for (const n of passLead) {
        passPrev.set(n, last[n.string]);
        last[n.string] = n;
      }
    }

    const scheduleHl = (id: string | undefined, start: number, beats: number) => {
      if (!id) return;
      const onAt = start;
      const offAt = start + Math.max(beats * beatSec - 0.03, 0.11);
      Tone.getDraw().schedule(() => {
        if (this.run !== myRun) return;
        this.lit.add(id);
        onHighlight(id, true);
      }, onAt);
      Tone.getDraw().schedule(() => {
        if (this.run !== myRun) return;
        this.lit.delete(id);
        onHighlight(id, false);
      }, offAt);
    };

    const fire = (e: TheoryEvent, at: number) => {
      const dur = Math.max(0.04, e.beats * beatSec);
      const vel = Math.max(0.05, Math.min(1, e.velocity));
      scheduleHl(e.highlight, at, e.beats);
      try {
        switch (e.kind) {
          case "pluck":
          case "organ": {
            // "organ" events are the old sine demo. They play as guitar through the amp.
            if (e.midi == null) break;
            const kind = warmToneKind(undefined, e.midi);
            const synth = pluckFor(kit, e.kind === "organ" ? "normal" : (e.timbre ?? (kind === "bass" ? "warm" : "normal")));
            synth.triggerAttackRelease(midiToFreq(e.midi), dur, at, vel);
            break;
          }
          case "bass":
            if (e.midi != null) kit.bass.triggerAttackRelease(midiToFreq(e.midi), dur, at, vel);
            break;
          case "kick":
            kit.kick.triggerAttackRelease(38, Math.min(0.32, dur), at, vel);
            break;
          case "snare":
            kit.snare.triggerAttackRelease(Math.min(0.18, dur), at, vel);
            break;
          case "hat":
            kit.hat.triggerAttackRelease(0.03, at, vel * 0.35);
            break;
          case "ohat":
            kit.ohat.triggerAttackRelease(0.16, at, vel * 0.45);
            break;
          case "ride":
            kit.ride.triggerAttackRelease(0.22, at, vel * 0.4);
            kit.ridePing.triggerAttackRelease(2600, 0.15, at, vel * 0.6);
            break;
          case "rim":
            // Rim used to read as a wooden ting; play the snare instead.
            kit.snare.triggerAttackRelease(Math.min(0.16, dur), at, vel * 0.85);
            break;
          case "crash":
            // No crash cymbal — that was the ding/ting at section ends. Snare accent instead.
            kit.snare.triggerAttackRelease(Math.min(0.2, dur), at, vel);
            break;
          case "click":
            kit.click.triggerAttackRelease(e.velocity >= 0.95 ? 1400 : 900, 0.04, at, vel);
            break;
          case "highlight":
            break;
        }
      } catch {
        /* one bad event must not abort the example */
      }
    };

    for (const e of cur.events) {
      fire(e, t0 + e.beat * beatSec);
    }

    const rig = kit.lead;
    const ampMute = muteFromAmp(wantAmp);
    if (passLead && rig) {
      for (const n of passLead) {
        const at = t0 + n.start_beat * beatSec;
        const art = withPalmMute(articulation(n, passPrev.get(n)), ampMute);
        const rawDur = Math.max(0.08, n.duration_beats * beatSec * 0.96);
        const dur = palmMuteGate(rawDur, art?.palmMute ?? 0);
        try {
          const kind = warmToneKind(n.string, n.midi);
          const voice = claimLeadVoice(rig, kind, at, dur);
          const vel = kind === "bass" ? 0.9 : 0.8;
          playLead(voice.synth, n.midi, at, dur, vel, art);
        } catch {
          /* one bad note must not abort the lick */
        }
      }
    }
    return cur.lengthBeats * beatSec;
    };

    const startAt = Tone.now() + 0.1;
    const firstLen = schedulePass(ex, startAt);

    if (opts?.loop) {
      // Schedule the next pass shortly before this one ends so a tempo change lands on the next loop.
      let passEnd = startAt + firstLen;
      const queueNext = () => {
        const wait = Math.max(0, (passEnd - Tone.now() - 0.35) * 1000);
        this.endTimer = setTimeout(() => {
          if (this.run !== myRun) return;
          const next = opts.nextExample?.() ?? ex;
          passEnd += schedulePass(next, passEnd);
          queueNext();
        }, wait);
      };
      queueNext();
      return new Promise<void>((resolve) => {
        this.resolvePlay = resolve;
      });
    }

    const totalMs = (firstLen + 0.35) * 1000;
    return new Promise<void>((resolve) => {
      this.resolvePlay = resolve;
      this.endTimer = setTimeout(() => {
        if (this.run !== myRun) return;
        this._playing = false;
        this.clearHighlights();
        this.resolvePlay = null;
        resolve();
      }, totalMs);
    });
  }
}

let shared: TheoryPlayerImpl | null = null;
export function getTheoryPlayer(): TheoryPlayer {
  if (!shared) shared = new TheoryPlayerImpl();
  return shared;
}
