"use client";

import { circleOfFifths, slotForKey } from "@/lib/music/circleOfFifths";
import { keyName, keyShort, type Key } from "@/lib/music/songSearch";

/** Interactive circle of fifths — outer ring majors, inner ring relative minors. */
export function CircleOfFifths({
  selected,
  onSelect,
}: {
  selected: Key;
  onSelect: (key: Key) => void;
}) {
  const slots = circleOfFifths();
  const active = slotForKey(selected);
  const cx = 160;
  const cy = 160;
  const rMaj = 128;
  const rMin = 78;
  const rRing = 104;

  const at = (i: number, r: number) => {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
  };

  return (
    <figure className="mx-auto w-full max-w-[340px]" data-testid="circle-of-fifths">
      <svg viewBox="0 0 320 320" role="img" aria-label={`Circle of fifths — ${keyName(selected)} selected`} className="w-full select-none">
        <circle cx={cx} cy={cy} r={148} fill="var(--color-tolex)" stroke="var(--color-line)" strokeWidth="1" />
        <circle cx={cx} cy={cy} r={rRing} fill="none" stroke="var(--color-line)" strokeWidth="1" strokeDasharray="3 5" opacity="0.7" />
        <circle cx={cx} cy={cy} r={52} fill="var(--color-panel)" stroke="var(--color-line)" strokeWidth="1" />
        <text x={cx} y={cy - 6} textAnchor="middle" fontSize="11" fill="var(--color-muted)">5ths</text>
        <text x={cx} y={cy + 10} textAnchor="middle" fontSize="10" fill="var(--color-faint)">
          {active.accidentals === 0 ? "no ♯/♭" : active.accidentals > 0 ? `${active.accidentals}♯` : `${-active.accidentals}♭`}
        </text>

        {slots.map((s) => {
          const maj = at(s.index, rMaj);
          const min = at(s.index, rMin);
          const majOn = selected.mode === "major" && selected.pc === s.pc;
          const minOn = selected.mode === "minor" && selected.pc === s.minor.pc;
          return (
            <g key={s.pc}>
              <KeyDot
                x={maj.x}
                y={maj.y}
                label={keyShort(s.major)}
                active={majOn}
                size="maj"
                testId={`circle-maj-${s.pc}`}
                onClick={() => onSelect(s.major)}
              />
              <KeyDot
                x={min.x}
                y={min.y}
                label={keyShort(s.minor)}
                active={minOn}
                size="min"
                testId={`circle-min-${s.minor.pc}`}
                onClick={() => onSelect(s.minor)}
              />
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 text-center text-xs text-muted">
        Outer = major · Inner = relative minor · Tap a key
      </figcaption>
    </figure>
  );
}

function KeyDot({
  x, y, label, active, size, testId, onClick,
}: {
  x: number; y: number; label: string; active: boolean; size: "maj" | "min";
  testId: string; onClick: () => void;
}) {
  const r = size === "maj" ? 20 : 16;
  const fs = size === "maj" ? 12 : 10;
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle
        r={r}
        fill={active ? "var(--color-maple)" : "var(--color-panel-2)"}
        stroke={active ? "var(--color-maple)" : "var(--color-line)"}
        strokeWidth={active ? 2.5 : 1.25}
        className="cursor-pointer"
        role="button"
        tabIndex={0}
        aria-pressed={active}
        aria-label={label}
        data-testid={testId}
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick();
          }
        }}
      />
      <text
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fs}
        fontWeight="800"
        fill={active ? "var(--color-tolex)" : "var(--color-ink)"}
        style={{ pointerEvents: "none" }}
      >
        {label}
      </text>
    </g>
  );
}
