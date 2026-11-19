/**
 * The saved band: one guitar amp, one bass, and the acoustic kit (mounted by the players).
 * Every player runs guitar through this amp, using the amp last saved in the app settings
 * unless a page passes its own knobs.
 */
import {
  ampSignature, AMP_PRESETS, driveFromAmp, knobToDb, normalizeAmp, spaceFromAmp, type AmpKnobs,
} from "./amp";
import { DEFAULT_LEAD_TONE, normalizeLeadTone, type LeadTone } from "./leadTone";

type ToneModule = typeof import("tone");

export interface BandSetup {
  tone: LeadTone;
  amp: AmpKnobs;
  signature: string;
}

let currentTone: LeadTone = DEFAULT_LEAD_TONE;
let currentAmp: AmpKnobs = { ...AMP_PRESETS.clean };

/**
 * Remember the amp last saved in app settings.
 * The store calls this on load and whenever those knobs change, so players can read it
 * without importing the store (that import would touch localStorage too early in tests).
 */
export function rememberBand(leadTone: unknown, ampIn: unknown): void {
  currentTone = normalizeLeadTone(leadTone);
  currentAmp = normalizeAmp(ampIn ?? AMP_PRESETS[currentTone]);
}

/** Amp tone and knobs last saved in the app. Falls back to the clean preset. */
export function savedBand(): BandSetup {
  return { tone: currentTone, amp: currentAmp, signature: ampSignature(currentTone, currentAmp) };
}

let bandReady: Promise<void> | null = null;

/**
 * Load the app store (and its saved amp) before the first note.
 * Dynamic so merely importing a player does not touch localStorage.
 */
export function ensureSavedBand(): Promise<void> {
  if (!bandReady) {
    bandReady = import("../store")
      .then(async ({ useApp }) => {
        try {
          if (useApp.persist?.hasHydrated && !useApp.persist.hasHydrated()) {
            await useApp.persist.rehydrate();
          }
        } catch { /* the store module already registered the clean preset */ }
        const prefs = useApp.getState().prefs;
        rememberBand(prefs?.leadTone, prefs?.amp);
      })
      .catch(() => undefined);
  }
  return bandReady;
}

type Disposable = { dispose(): unknown };
type Keep = <N extends Disposable>(n: N) => N;

/**
 * Guitar amp: preamp gain into the clipper, then the speaker, tone stack, delay and reverb.
 * Returns the input everything guitar should connect to. `dest` is the speaker output.
 */
export function buildGuitarAmp(
  Tone: ToneModule,
  dest: import("tone").InputNode,
  tone: LeadTone,
  ampIn: AmpKnobs | undefined,
  keep: Keep,
): import("tone").Gain {
  const amp = normalizeAmp(ampIn ?? AMP_PRESETS[tone]);
  const drive = driveFromAmp(tone, amp);
  const bassDb = knobToDb(amp.bass, 9);
  const midDb = knobToDb(amp.mid, 8);
  const trebleDb = knobToDb(amp.treble, 8);
  const presenceDb = knobToDb(amp.presence, 8);
  const space = spaceFromAmp(amp);
  const lpHz = 4200;
  const hpHz = 80;
  const cabHp = tone === "distortion" ? Math.max(hpHz, 200) : hpHz;
  const cabLp = tone === "blues"
    ? lpHz * 0.78
    : tone === "distortion"
      ? Math.min(lpHz * 0.42, 2200)
      : Math.min(lpHz * (0.85 + (amp.treble / 10) * 0.35), 4800);

  const hp = keep(new Tone.Filter(cabHp, "highpass"));
  const lp = keep(new Tone.Filter({
    type: "lowpass",
    frequency: cabLp,
    rolloff: tone === "distortion" ? -24 : -12,
  }));
  const bass = keep(new Tone.Filter({ type: "peaking", frequency: 160, Q: 0.7, gain: 2.5 + bassDb }));
  const mid = keep(new Tone.Filter({ type: "peaking", frequency: 560, Q: 0.85, gain: (tone === "distortion" ? -1.5 : 1.5) + midDb }));
  const treble = keep(new Tone.Filter({ type: "peaking", frequency: 2400, Q: 0.8, gain: trebleDb }));
  const presence = keep(new Tone.Filter({ type: "peaking", frequency: 3600, Q: 0.9, gain: (tone === "clean" ? -2 : 1) + presenceDb }));
  const delay = keep(new Tone.FeedbackDelay({
    delayTime: space.delayTime,
    feedback: space.feedback,
    wet: space.delayWet,
  }));
  const reverb = keep(new Tone.Freeverb({
    roomSize: space.roomSize,
    dampening: space.dampening,
  }));
  reverb.wet.value = space.reverbWet;

  hp.connect(lp);
  lp.connect(bass);
  bass.connect(mid);
  mid.connect(treble);
  treble.connect(presence);
  const intoFx = (() => {
    if (tone === "distortion") {
      const scoop = keep(new Tone.Filter({ type: "notch", frequency: 700, Q: 1.0 }));
      presence.connect(scoop);
      return scoop;
    }
    return presence;
  })();
  intoFx.connect(delay);
  delay.connect(reverb);
  reverb.connect(dest);

  const pre = keep(new Tone.Gain(drive.pre));
  const push = keep(new Tone.Filter({ type: "peaking", frequency: 1400, Q: 0.9, gain: drive.emphasis }));
  const dist = keep(new Tone.Distortion({ distortion: drive.distortion, oversample: "4x" }));
  const post = keep(new Tone.Gain(drive.post));
  pre.connect(push);
  push.connect(dist);

  if (tone === "distortion" && drive.stage2 != null && drive.stage3 != null) {
    const midG = keep(new Tone.Gain(2.4));
    const dist2 = keep(new Tone.Distortion({ distortion: drive.stage2, oversample: "4x" }));
    const mid2 = keep(new Tone.Gain(2.0));
    const dist3 = keep(new Tone.Distortion({ distortion: drive.stage3, oversample: "4x" }));
    dist.connect(midG);
    midG.connect(dist2);
    dist2.connect(mid2);
    mid2.connect(dist3);
    dist3.connect(post);
  } else {
    dist.connect(post);
  }

  if (tone === "wah") {
    const wah = keep(new Tone.AutoWah({
      baseFrequency: 120,
      octaves: 5.5,
      sensitivity: -28,
      Q: 5.5,
      gain: 1.6,
      follower: 0.12,
    }));
    wah.wet.value = 0.85;
    post.connect(wah);
    wah.connect(hp);
    return pre;
  }

  post.connect(hp);
  return pre;
}

/** The bass voice. Same synth on every player. */
export function mountBass(Tone: ToneModule, dest: import("tone").InputNode, db = -4): InstanceType<ToneModule["MonoSynth"]> {
  const bass = new Tone.MonoSynth({
    oscillator: { type: "sawtooth" },
    filter: { Q: 0.7, type: "lowpass" },
    filterEnvelope: { attack: 0.01, decay: 0.22, sustain: 0.15, baseFrequency: 80, octaves: 1.6 },
    envelope: { attack: 0.01, decay: 0.25, sustain: 0.7, release: 0.28 },
  }).connect(dest);
  bass.volume.value = db;
  return bass;
}
