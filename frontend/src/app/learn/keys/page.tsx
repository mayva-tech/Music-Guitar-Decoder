"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { PageTitle } from "@/components/AppShell";
import { ChordDiagram } from "@/components/ChordDiagram";
import { CircleOfFifths } from "@/components/CircleOfFifths";
import { ScaleFretmapNeck } from "@/components/ScaleFretmapNeck";
import { playChordStrum, stopChordStrum } from "@/lib/audio/strumChord";
import { fifthNeighbors } from "@/lib/music/circleOfFifths";
import {
  chordShape,
  keyChords,
  keyName,
  keyShort,
  makeKey,
  numeralChord,
  PROGRESSIONS,
  scaleNotes,
  type Key,
  type KeyChord,
} from "@/lib/music/songSearch";
import { buildFretmapPc, type FretmapCell } from "@/lib/music/scaleFretmap";
import { getTheoryPlayer } from "@/lib/theory/player";

const QUICK_REF = [
  { principle: "Key", rule: "Home note + major or minor — the scale and chords all hang off it" },
  { principle: "I · IV · V", rule: "The three chords most songs lean on (home, away, tension)" },
  { principle: "vi / i", rule: "Relative minor shares the same notes as the major a third above" },
  { principle: "Circle", rule: "One step = add one sharp (clockwise) or one flat (counter-clockwise)" },
  { principle: "Major triad", rule: "1 · 3 · 5 — 3rd is 4 frets above the root" },
  { principle: "Minor triad", rule: "1 · ♭3 · 5 — 3rd is 3 frets above the root" },
  { principle: "Diminished", rule: "1 · ♭3 · ♭5 — the tense chord on vii° / ii°" },
];

export default function KeysPage() {
  const [key, setKey] = useState<Key>(() => makeKey(0, "major"));
  const [selected, setSelected] = useState<KeyChord | null>(null);
  const [playing, setPlaying] = useState(false);

  const notes = useMemo(() => scaleNotes(key), [key]);
  const chords = useMemo(() => keyChords(key), [key]);
  const cells = useMemo(
    () => buildFretmapPc(key.pc, key.mode, key.tonic.acc < 0),
    [key],
  );
  const neighbors = useMemo(() => fifthNeighbors(key), [key]);
  const progressions = PROGRESSIONS[key.mode];

  const selectedShape = useMemo(() => (selected ? chordShape(selected) : null), [selected]);

  useEffect(() => {
    setSelected(null);
  }, [key.pc, key.mode]);

  useEffect(() => () => {
    stopChordStrum();
    getTheoryPlayer().stop();
  }, []);

  const pickKey = (next: Key) => {
    stopChordStrum();
    getTheoryPlayer().stop();
    setPlaying(false);
    setKey(next);
  };

  const strum = async (c: KeyChord) => {
    setSelected(c);
    if (playing) {
      stopChordStrum();
      setPlaying(false);
      return;
    }
    setPlaying(true);
    try {
      await playChordStrum(chordShape(c));
    } finally {
      setPlaying(false);
    }
  };

  const hearNote = async (cell: FretmapCell) => {
    stopChordStrum();
    setPlaying(true);
    try {
      await getTheoryPlayer().play(
        {
          bpm: 100,
          lengthBeats: 2.2,
          events: [{ kind: "pluck", midi: cell.midi, beat: 0, beats: 2, velocity: 0.9, timbre: "normal" }],
        },
        () => undefined,
      );
    } finally {
      setPlaying(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6" data-testid="keys-page">
      <PageTitle
        title="Keys"
        lead="Pick a key on the circle of fifths. See its scale, chords, shapes, and where those notes sit on the fretboard — one place for the whole map."
      >
        <div className="flex flex-wrap gap-2">
          <Link href="/progress/building-chords" className="btn btn-quiet btn-sm">From tune to chords</Link>
          <Link href="/learn/find" className="btn btn-quiet btn-sm">Find a chord</Link>
          <Link href="/learn/theory" className="btn btn-quiet btn-sm">Theory map</Link>
        </div>
      </PageTitle>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Major or minor">
        <button
          type="button"
          className={`btn btn-sm ${key.mode === "major" ? "btn-primary" : "btn-quiet"}`}
          aria-pressed={key.mode === "major"}
          data-testid="keys-mode-major"
          onClick={() => pickKey(makeKey(key.mode === "major" ? key.pc : (key.pc + 3) % 12, "major"))}
        >
          Major
        </button>
        <button
          type="button"
          className={`btn btn-sm ${key.mode === "minor" ? "btn-primary" : "btn-quiet"}`}
          aria-pressed={key.mode === "minor"}
          data-testid="keys-mode-minor"
          onClick={() => pickKey(makeKey(key.mode === "minor" ? key.pc : (key.pc + 9) % 12, "minor"))}
        >
          Minor
        </button>
        <span className="self-center text-sm text-muted" data-testid="keys-current">
          {keyName(key)} · neighbours {keyShort(neighbors.flatter)} ← → {keyShort(neighbors.sharper)}
        </span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(280px,340px)_1fr]">
        <section className="surface p-4" aria-labelledby="keys-circle-title">
          <h2 id="keys-circle-title" className="text-lg font-bold">Circle of fifths</h2>
          <p className="mt-1 text-sm text-muted">
            Clockwise adds a sharp. Counter-clockwise adds a flat. Inner ring is the relative minor.
          </p>
          <div className="mt-3">
            <CircleOfFifths selected={key} onSelect={pickKey} />
          </div>
        </section>

        <div className="grid gap-4 content-start">
          <section className="surface p-4" aria-labelledby="keys-scale-title">
            <h2 id="keys-scale-title" className="text-lg font-bold">Scale · {keyName(key)}</h2>
            <ol className="mt-3 flex flex-wrap gap-2" data-testid="keys-scale-notes">
              {notes.map((n, i) => (
                <li
                  key={`${n}-${i}`}
                  className={`rounded-xl px-3 py-2 text-center ${i === 0 ? "bg-maple text-tolex" : "bg-panel ring-1 ring-line"}`}
                >
                  <span className="block text-[0.65rem] uppercase text-muted">{i === 0 ? "1 · home" : i + 1}</span>
                  <span className="display text-xl leading-none">{n}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="surface p-4" aria-labelledby="keys-chords-title">
            <h2 id="keys-chords-title" className="text-lg font-bold">Chords in {keyShort(key)}</h2>
            <p className="mt-1 text-sm text-muted">
              Highlighted chips are the ones most songs use. Tap a chord to place it on the neck and hear a strum.
            </p>
            <ul className="mt-3 flex flex-wrap gap-1.5" data-testid="keys-chord-pills">
              {chords.map((c) => {
                const on = selected?.symbol === c.symbol && selected.numeral === c.numeral;
                return (
                  <li key={`${c.symbol}-${c.numeral}`}>
                    <button
                      type="button"
                      onClick={() => void strum(c)}
                      aria-pressed={on}
                      data-testid={`keys-chord-${c.symbol}`}
                      className={`rounded-lg border px-2.5 py-1 text-left ${
                        c.common ? "border-next/70 bg-panel-2" : "border-line text-muted"
                      } ${on ? "ring-2 ring-maple" : ""}`}
                    >
                      <span className="display block text-lg leading-tight">{c.symbol}</span>
                      <span className="block font-mono text-[0.7rem] text-muted">{c.numeral}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <ul className="mt-4 flex flex-wrap gap-3" data-testid="keys-chord-diagrams">
              {chords.filter((c) => c.common || c.quality === "dim" || c.quality === "min").slice(0, 8).map((c) => (
                <li key={`d-${c.symbol}-${c.numeral}`}>
                  <button
                    type="button"
                    className={`rounded-xl border p-1 ${
                      selected?.symbol === c.symbol ? "border-maple" : "border-line"
                    }`}
                    onClick={() => void strum(c)}
                    aria-label={`Play ${c.symbol}`}
                  >
                    <ChordDiagram name={c.symbol} diagram={chordShape(c)} size={0.8} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      <section className="surface p-4" aria-labelledby="keys-neck-title">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="keys-neck-title" className="text-lg font-bold">Fretboard · {keyName(key)}</h2>
          <p className="text-sm text-muted">Tap a coloured note to hear it. Scroll sideways for higher frets.</p>
        </div>
        <div className="scroll-x mt-3 min-w-0 overflow-x-auto rounded-xl bg-tolex/40 p-1" data-testid="keys-fretmap-scroll">
          <ScaleFretmapNeck
            cells={cells}
            chordShape={selectedShape}
            dense={false}
            onNoteClick={(cell) => void hearNote(cell)}
          />
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="surface p-4" aria-labelledby="keys-prog-title">
          <h2 id="keys-prog-title" className="text-lg font-bold">Common progressions</h2>
          <ul className="mt-3 space-y-2" data-testid="keys-progressions">
            {progressions.map((p) => (
              <li key={p.name} className="rounded-xl bg-panel px-3 py-2 ring-1 ring-line/50">
                <p className="font-semibold text-ink">{p.name}</p>
                <p className="font-mono text-sm">
                  {p.numerals.map((n) => numeralChord(key, n).symbol).join(" · ")}
                </p>
                <p className="mt-0.5 text-xs text-muted">{p.numerals.join(" – ")} · {p.heard}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="surface p-4" aria-labelledby="keys-ref-title">
          <h2 id="keys-ref-title" className="text-lg font-bold">Quick reference</h2>
          <dl className="mt-3 grid gap-2" data-testid="keys-quick-ref">
            {QUICK_REF.map((row) => (
              <div key={row.principle} className="rounded-xl bg-panel px-3 py-2 ring-1 ring-line/50">
                <dt className="text-sm font-bold text-ink">{row.principle}</dt>
                <dd className="text-sm text-muted">{row.rule}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
