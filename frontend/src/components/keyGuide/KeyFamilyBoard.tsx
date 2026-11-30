"use client";

import { ChordDiagram } from "@/components/ChordDiagram";
import { qualityLabel } from "@/components/keyGuide/ChordBuildDemo";
import { shapeForChord } from "@/lib/music/chordShapes";
import type { KeyGuide } from "@/lib/music/keyGuides";

/** All seven chords in the key, plus the power-chord shortlist. */
export function KeyFamilyBoard({ guide }: { guide: KeyGuide }) {
  return (
    <div className="grid gap-4" data-testid={`key-family-${guide.id}`}>
      <section className="rounded-2xl bg-tolex p-4">
        <h3 className="text-sm font-semibold text-ink">Chords from {guide.name}</h3>
        <p className="mt-1 text-sm text-muted">
          <strong className="text-ink">I, IV and V</strong> are major. <strong className="text-ink">ii, iii and vi</strong> are
          minor — the 3rd sits one fret lower. <strong className="text-ink">vii°</strong> is diminished — the 3rd and the 5th
          are both one fret lower.
        </p>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {guide.chords.map((c) => {
            return (
              <li
                key={c.roman}
                className="rounded-xl bg-panel px-3 py-2.5 ring-1 ring-maple/50"
                data-testid={`chord-card-${guide.id}-${c.name}`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-bold text-ink">
                    <span className="text-muted">{c.roman}</span> · {c.name}
                  </span>
                  <span className="text-xs text-muted">{c.job}</span>
                </div>
                <p className="mt-1 text-sm text-muted">
                  {c.notes.join(" · ")}
                  <span className="text-faint"> · {qualityLabel(c.quality)}</span>
                </p>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="rounded-2xl bg-tolex p-4" data-testid={`minor-dim-shapes-${guide.id}`}>
        <h3 className="text-sm font-semibold text-ink">Minor and diminished shapes</h3>
        <p className="mt-1 text-sm text-muted">
          Minor keeps the 5th and lowers the 3rd. Diminished lowers the 3rd and the 5th. Same idea in every key — move the shape to the root.
        </p>
        <ul className="mt-3 flex flex-wrap gap-3" aria-label={`Minor and diminished chords in ${guide.name}`}>
          {guide.chords
            .filter((c) => c.quality === "minor" || c.quality === "dim")
            .map((c) => (
              <li key={c.name} data-testid={`shape-${guide.id}-${c.name}`}>
                <ChordDiagram
                  name={c.name}
                  diagram={shapeForChord(c.notes[0]!, c.quality === "minor" ? "min" : "dim")}
                  notes={c.notes}
                  size={0.85}
                />
              </li>
            ))}
        </ul>
      </section>

      <section className="rounded-2xl bg-tolex p-4">
        <h3 className="text-sm font-semibold text-ink">Power chords from {guide.name}</h3>
        <p className="mt-1 text-sm text-muted">
          Keep only the <strong className="text-ink">root</strong> and the <strong className="text-ink">5th</strong>.
          Same shape — slide it to each root. Great for rock when full chords get muddy.
        </p>
        <ul className="mt-3 flex flex-wrap gap-2" aria-label={`Power chords in ${guide.name}`}>
          {guide.powerChords.map((p) => (
            <li
              key={p.symbol}
              className="flex flex-col items-center rounded-xl bg-ok/15 px-3 py-2 ring-1 ring-ok/40"
              data-testid={`power-${guide.id}-${p.symbol}`}
            >
              <span className="display text-lg leading-none text-ok">{p.symbol}</span>
              <span className="mt-0.5 text-xs text-muted">{p.notes.join(" + ")}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-muted">
          Example loop:{" "}
          <span className="font-semibold text-ink">
            {guide.powerChords[0]!.symbol} · {guide.powerChords[4]!.symbol} · {guide.powerChords[0]!.symbol} ·{" "}
            {guide.powerChords[4]!.symbol}
          </span>{" "}
          (I5 → V5 → I5 → V5).
        </p>
      </section>
    </div>
  );
}
