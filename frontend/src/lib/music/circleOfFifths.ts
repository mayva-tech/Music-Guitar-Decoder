/**
 * Circle of fifths: twelve keys around a clock, sharp side clockwise from C,
 * flat side counter-clockwise. Each major key's relative minor sits inside.
 */
import { makeKey, type Key, type Mode } from "@/lib/music/songSearch";

/** Clockwise from 12 o'clock (C): each step is +7 semitones (a fifth). */
export const FIFTHS_PCS = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5] as const;

export interface CircleSlot {
  /** Index 0 = C (12 o'clock), then clockwise. */
  index: number;
  pc: number;
  major: Key;
  minor: Key;
  /** Sharps / flats for the major key (negative = flats). */
  accidentals: number;
}

function accidentalCount(pc: number): number {
  // C=0, G=+1 … F#=+6, F=−1 … Gb=−6 (same pc as F#).
  const sharp = FIFTHS_PCS.indexOf(pc as (typeof FIFTHS_PCS)[number]);
  if (sharp <= 6) return sharp;
  return sharp - 12;
}

/** All twelve slots, major on the rim and relative minor inside. */
export function circleOfFifths(): CircleSlot[] {
  return FIFTHS_PCS.map((pc, index) => {
    const major = makeKey(pc, "major");
    const minor = makeKey((pc + 9) % 12, "minor"); // relative minor = −3 / +9
    return { index, pc, major, minor, accidentals: accidentalCount(pc) };
  });
}

export function slotForKey(key: Key): CircleSlot {
  const slots = circleOfFifths();
  const pc = key.mode === "major" ? key.pc : (key.pc + 3) % 12; // relative major
  return slots.find((s) => s.pc === pc) ?? slots[0]!;
}

/** Neighbours one fifth away (useful for “nearby keys” tips). */
export function fifthNeighbors(key: Key): { sharper: Key; flatter: Key } {
  const slot = slotForKey(key);
  const slots = circleOfFifths();
  const sharper = slots[(slot.index + 1) % 12]!;
  const flatter = slots[(slot.index + 11) % 12]!;
  const mode: Mode = key.mode;
  return {
    sharper: mode === "major" ? sharper.major : sharper.minor,
    flatter: mode === "major" ? flatter.major : flatter.minor,
  };
}
