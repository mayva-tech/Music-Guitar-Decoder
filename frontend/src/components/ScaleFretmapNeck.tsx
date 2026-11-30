"use client";

import { useId, useMemo } from "react";
import { MAX_FRET } from "@/lib/music/guitar";
import { computeLayout } from "@/lib/music/fretboardLayout";
import {
  SCALE_ROOTS,
  noteMarkerColors,
  rootPc,
  scaleKindPcs,
  type FretmapCell,
  type ScaleMode,
  type ScaleRoot,
} from "@/lib/music/scaleFretmap";
import type { ChordShape } from "@/lib/music/chordShapes";
import { shapeToHighlights } from "@/lib/music/chordShapes";
import {
  BOX_MODES,
  chordToneCells,
  lickOverlay,
  lickWindow,
  pentatonicBox,
  type LickGlyph,
} from "@/lib/music/soloGuide";
import type { PlayableNote } from "@/lib/types";

interface Props {
  cells: FretmapCell[];
  /** Prefer equal spacing so the long neck stays readable when scrolled. */
  equalSpacing?: boolean;
  /** When set, finger placement for this shape is highlighted on the neck. */
  chordShape?: ChordShape | null;
  /** Root / mode of `cells` (inferred from the cells when omitted). Needed for `box` and `chordTones`. */
  root?: ScaleRoot;
  mode?: ScaleMode;
  /** 0 = none; fades scale notes outside the pentatonic box to ~0.16. */
  box?: number;
  /** Ring the tones of this chord (maple); dashed marker for tones outside the scale. */
  chordTones?: string | null;
  /**
   * Draws a lick on the neck (numbered markers + technique glyphs; `compact` = markers only).
   * `route` draws the path the notes take across the neck; `accent` rings these note indices (melody notes).
   */
  lick?: { notes: PlayableNote[]; compact?: boolean; route?: boolean; accent?: ReadonlySet<number> } | null;
  /** Indices of lick notes sounding now (alternatively toggle `.is-on` on `[data-hl="n<i>"]`). */
  litNotes?: ReadonlySet<number>;
  /** Crop to a fret range (small card diagrams); string letters move to a left gutter. */
  fretWindow?: { from: number; to: number };
  /**
   * Shorter string spacing + fluid SVG height for the floating map so all six
   * strings stay on screen under the amp strip.
   */
  dense?: boolean;
  /** When set, scale-note dots are clickable (tap to hear / select). */
  onNoteClick?: (cell: FretmapCell) => void;
}

const BOX_DIM = 0.16;
const LICK_DIM = 0.28;
const PLACE_DIM = 0.22;

/** Best-effort root + mode for a fretmap (the cell list does not carry them). */
function inferScale(cells: FretmapCell[]): { root: ScaleRoot; mode: ScaleMode } | null {
  const pcs = new Set<number>();
  let rootName: string | null = null;
  for (const c of cells) {
    if (!c.inScale) continue;
    pcs.add(((c.midi % 12) + 12) % 12);
    if (c.isRoot) rootName = c.name;
  }
  if (!rootName || !(SCALE_ROOTS as readonly string[]).includes(rootName)) return null;
  const root = rootName as ScaleRoot;
  const tonic = rootPc(root);
  const mode = BOX_MODES.find((m) => {
    const want = scaleKindPcs(tonic, m);
    return want.length === pcs.size && want.every((pc) => pcs.has(pc));
  });
  return { root, mode: mode ?? "major" };
}

/**
 * Real guitar neck with scale notes as solid colored circles.
 * Optional chordShape overlays finger numbers for placement practice. Optional box / chordTones /
 * lick layers (Lead Solo Workshop) draw on top without changing the default rendering.
 */
export function ScaleFretmapNeck({
  cells,
  equalSpacing = true,
  chordShape = null,
  root: rootProp,
  mode: modeProp,
  box = 0,
  chordTones = null,
  lick = null,
  litNotes,
  fretWindow,
  dense = false,
  onNoteClick,
}: Props) {
  const uid = useId().replace(/:/g, "");
  const frets = MAX_FRET;
  const lay = useMemo(
    () => computeLayout({
      handedness: "right",
      view: "beginner",
      frets,
      equalSpacing,
      // Dense float map: slightly shorter neck, but keep enough string gap that dots don’t touch.
      scale: dense ? 0.9 : 1,
    }),
    [equalSpacing, frets, dense],
  );
  // Vertical distance between neighbouring strings — caps note-circle radius so they never overlap.
  const stringGap = Math.abs((lay.strings[1]?.y1 ?? 0) - (lay.strings[0]?.y1 ?? 0)) || 34;
  const noteR = Math.min(dense ? 12 : 13, stringGap / 2 - 2.5);
  const noteFs = (name: string) => (name.length > 1 ? (dense ? 12 : 11) : (dense ? 15 : 13));
  const labelFs = dense ? 17 : 15;
  const fretFs = dense ? 15 : 13;

  const scaleCells = cells.filter((c) => c.inScale && c.fret <= frets);
  const highlights = useMemo(
    () => (chordShape ? shapeToHighlights(chordShape) : []),
    [chordShape],
  );
  const placing = highlights.length > 0;
  const lickNotes = lick?.notes ?? null;
  const compact = !!lick?.compact;

  const inferred = useMemo(
    () => (rootProp && modeProp ? null : inferScale(cells)),
    [cells, rootProp, modeProp],
  );
  const root = rootProp ?? inferred?.root;
  const mode = modeProp ?? inferred?.mode;

  const nearFret = useMemo(() => (lickNotes && lickNotes.length ? lickWindow(lickNotes).from : undefined), [lickNotes]);

  const boxCells = useMemo(() => {
    if (!box || !root || !mode) return null;
    return pentatonicBox(root, mode, box, nearFret);
  }, [box, root, mode, nearFret]);
  const inBox = useMemo(
    () => (boxCells ? new Set(boxCells.map((c) => `${c.string}:${c.fret}`)) : null),
    [boxCells],
  );

  const ringCells = useMemo(() => {
    if (!chordTones || !root || !mode) return [];
    return chordToneCells(chordTones, root, mode, box, frets, nearFret).filter((c) => c.fret <= frets);
  }, [chordTones, root, mode, box, frets, nearFret]);

  const overlay = useMemo(() => (lickNotes ? lickOverlay(lickNotes) : null), [lickNotes]);
  const route = !!lick?.route;
  const accent = lick?.accent;

  const at = (s: number, f: number) => (f === 0 ? lay.openMarker(s) : lay.note(s, f));

  /** Polyline through the notes in play order (repeated positions collapsed). */
  const routePath = useMemo(() => {
    if (!route || !lickNotes) return null;
    const pts: { x: number; y: number }[] = [];
    let last = "";
    for (const n of [...lickNotes].sort((x, y) => x.start_beat - y.start_beat || y.string - x.string)) {
      const key = `${n.string}:${n.fret}`;
      if (key === last) continue;
      last = key;
      pts.push(n.fret === 0 ? lay.openMarker(n.string) : lay.note(n.string, n.fret));
    }
    return pts.length > 1 ? pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") : null;
  }, [route, lickNotes, lay]);

  // Headroom above string 1 for bend arrows / hammer arcs.
  // Keep a fixed pad whenever a lick is shown so the viewBox (and the neck)
  // does not jump up/down as bars switch between plain notes and bends.
  const pad = overlay && !compact ? (dense ? 48 : 58) : 0;

  // Crop geometry for card diagrams.
  const crop = useMemo(() => {
    if (!fretWindow) return null;
    const from = Math.max(0, Math.min(fretWindow.from, frets - 1));
    const to = Math.max(from + 1, Math.min(fretWindow.to, frets));
    const wireX = (f: number) => lay.fretWires.find((w) => w.fret === f)?.x1 ?? lay.nut.x1;
    const left = from === 0 ? lay.nut.x1 - 44 : wireX(from - 1) + 2;
    const right = wireX(to) + 6;
    const gutter = 26;
    return { from, to, x: left - gutter, w: right - left + gutter, gutterX: left - gutter / 2 };
  }, [fretWindow, lay, frets]);

  const viewBox = crop
    ? `${crop.x} ${-pad} ${crop.w} ${lay.height + pad}`
    : `0 ${-pad} ${lay.width} ${lay.height + pad}`;

  const dimLayer = lickNotes ? LICK_DIM : placing ? PLACE_DIM : 1;
  const label = placing
    ? "Guitar fretboard with chord finger placement"
    : lickNotes
      ? "Guitar fretboard showing a lick"
      : onNoteClick
        ? "Guitar fretboard with scale notes — tap a note to hear it"
        : "Guitar fretboard with scale notes highlighted";

  const fluid = !!crop || dense;

  return (
    <svg
      role={onNoteClick ? "group" : "img"}
      aria-label={label}
      viewBox={viewBox}
      {...(fluid ? {} : { width: lay.width, height: lay.height + pad })}
      className={
        dense
          ? "block h-auto max-h-[min(280px,40vh)] w-full select-none"
          : crop
            ? "block h-auto w-full select-none"
            : "block select-none"
      }
      preserveAspectRatio="xMinYMid meet"
      data-testid="scale-fretmap-board"
      data-nut-side={lay.nutSide}
      data-chord-highlight={placing ? "true" : undefined}
      data-box={box ? String(box) : undefined}
      data-lick={lickNotes ? "true" : undefined}
      data-dense={dense ? "true" : undefined}
    >
      <defs>
        <linearGradient id={`wood-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5f3b28" />
          <stop offset="0.5" stopColor="#4a2e1f" />
          <stop offset="1" stopColor="#3d2519" />
        </linearGradient>
        <pattern id={`grain-${uid}`} width="140" height="7" patternUnits="userSpaceOnUse">
          <path d="M0 3 C40 1 90 5 140 3" stroke="#2b1a11" strokeOpacity="0.35" fill="none" strokeWidth="1" />
        </pattern>
        <marker id={`arrow-${uid}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--color-maple)" />
        </marker>
      </defs>

      <rect x={lay.board.x} y={lay.board.y} width={lay.board.w} height={lay.board.h} rx="6" fill={`url(#wood-${uid})`} />
      <rect x={lay.board.x} y={lay.board.y} width={lay.board.w} height={lay.board.h} rx="6" fill={`url(#grain-${uid})`} />

      {lay.inlays.map((inl) =>
        inl.points.map((p, i) => (
          <circle key={`${inl.fret}-${i}`} cx={p.x} cy={p.y} r={7} fill="#e9ddc3" opacity="0.55" />
        )),
      )}

      {lay.fretWires.map((w) => (
        <line key={w.fret} x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2}
          stroke="#c9c3b6" strokeWidth="3" strokeLinecap="round" />
      ))}

      <line x1={lay.nut.x1} y1={lay.nut.y1} x2={lay.nut.x2} y2={lay.nut.y2}
        stroke="#e9ddc3" strokeWidth="10" strokeLinecap="round" data-testid="nut" />
      {!crop && (
        <text x={lay.nut.x1} y={lay.board.y - 5} textAnchor="middle" fontSize="12" fill="var(--color-muted)">Nut</text>
      )}

      {lay.strings.map((s) => (
        <g key={s.string}>
          <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2}
            stroke={s.string >= 4 ? "#cdb98e" : "#dcd6ca"} strokeWidth={s.gauge} />
          {crop ? (
            <text x={crop.gutterX} y={s.labelPos.y} textAnchor="middle" dominantBaseline="central"
              fontSize={labelFs} fontWeight="700" fill="var(--color-muted)" data-string-letter={s.string}>
              {s.label.split("· ")[1] ?? s.label}
            </text>
          ) : (
            <text x={s.labelPos.x} y={s.labelPos.y} textAnchor="middle" dominantBaseline="central"
              fontSize={labelFs} fontWeight="700" fill="var(--color-ink)">
              {s.label}
            </text>
          )}
        </g>
      ))}

      {lay.fretNumbers
        .filter((f) => !crop || (f.fret >= crop.from && f.fret <= crop.to))
        .map((f) => (
          <text key={f.fret} x={f.pos.x} y={f.pos.y} textAnchor="middle" dominantBaseline="central"
            fontSize={fretFs} fontWeight="600" fill="var(--color-muted)">
            {f.fret}
          </text>
        ))}

      {/* Scale notes — dimmed while a chord placement or a lick is shown; faded outside the box */}
      <g opacity={dimLayer} data-testid="scale-note-layer">
        {scaleCells.map((cell) => {
          const p = at(cell.string, cell.fret);
          const { fill, ink } = noteMarkerColors(cell.name);
          const inside = !inBox || inBox.has(`${cell.string}:${cell.fret}`);
          const clickable = !!onNoteClick;
          return (
            <g
              key={`${cell.string}-${cell.fret}`}
              transform={`translate(${p.x} ${p.y})`}
              data-in-scale="true"
              data-note={cell.name}
              data-in-box={inBox ? String(inside) : undefined}
              data-pos={inBox ? `${cell.string}:${cell.fret}` : undefined}
              opacity={inBox && !inside ? BOX_DIM : undefined}
              className={clickable ? "cursor-pointer" : undefined}
              role={clickable ? "button" : undefined}
              tabIndex={clickable ? 0 : undefined}
              aria-label={clickable ? `${cell.name}, string ${cell.string}, fret ${cell.fret}` : undefined}
              onClick={clickable ? () => onNoteClick(cell) : undefined}
              onKeyDown={clickable ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onNoteClick(cell);
                }
              } : undefined}
            >
              <circle r={noteR} fill={fill} />
              <text textAnchor="middle" dominantBaseline="central"
                fontSize={noteFs(cell.name)} fontWeight="800" fill={ink}
                style={clickable ? { pointerEvents: "none" } : undefined}>
                {cell.name}
              </text>
            </g>
          );
        })}
      </g>

      {/* Chord tones: maple ring around scale tones, dashed marker where the tone is outside the scale */}
      {ringCells.length > 0 && (
        <g data-testid="chord-tone-layer" data-chord={chordTones ?? undefined}>
          {ringCells.map((c) => {
            const p = at(c.string, c.fret);
            if (c.inScale) {
              return (
                <circle key={`ring-${c.string}-${c.fret}`} cx={p.x} cy={p.y} r={noteR + 4} fill="none"
                  stroke="var(--color-maple)" strokeWidth="3" data-chord-ring={`${c.string}:${c.fret}`} />
              );
            }
            const { fill } = noteMarkerColors(c.name);
            return (
              <g key={`out-${c.string}-${c.fret}`} transform={`translate(${p.x} ${p.y})`}
                data-chord-outside={`${c.string}:${c.fret}`} data-note={c.name}>
                <circle r={noteR + 1} fill="#1a1b1e" fillOpacity="0.55" stroke="var(--color-maple)" strokeWidth="2.5" strokeDasharray="4 3" />
                <text textAnchor="middle" dominantBaseline="central"
                  fontSize={noteFs(c.name)} fontWeight="800" fill={fill}>
                  {c.name}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {/* Chord finger placement */}
      {placing && (
        <g data-testid="chord-place-layer">
          {highlights.map((h) => {
            if (h.muted) {
              const p = lay.openMarker(h.string);
              return (
                <text key={`x-${h.string}`} x={p.x} y={p.y + 5} textAnchor="middle"
                  fontSize="16" fontWeight="900" fill="var(--color-muted)">
                  ×
                </text>
              );
            }
            const p = h.fret === 0 ? lay.openMarker(h.string) : lay.note(h.string, h.fret);
            const open = h.fret === 0;
            return (
              <g key={`h-${h.string}-${h.fret}`} transform={`translate(${p.x} ${p.y})`}
                data-place-string={h.string} data-place-fret={h.fret}>
                <circle r={16} fill="none" stroke="var(--color-maple)" strokeWidth="3" opacity="0.85" />
                <circle r={14} fill="var(--color-maple)" />
                <text textAnchor="middle" dominantBaseline="central" fontSize={open ? 14 : 15}
                  fontWeight="900" fill="var(--color-tolex)">
                  {open ? "O" : String(h.finger ?? "")}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {/* Lick layer */}
      {routePath && (
        <path d={routePath} data-testid="lick-route" fill="none" stroke="var(--color-next)" strokeOpacity="0.7"
          strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" strokeDasharray="1 6" />
      )}

      {overlay && (
        <g data-testid="lick-layer">
          {!compact && overlay.glyphs.map((g, gi) => (
            <GlyphShape key={`g-${gi}`} g={g} at={at} arrowId={`arrow-${uid}`} />
          ))}
          {overlay.markers.map((m) => {
            const p = at(m.string, m.fret);
            const { fill, ink } = noteMarkerColors(m.name);
            return (
              <g key={`m-${m.string}-${m.fret}`} transform={`translate(${p.x} ${p.y})`}
                data-lick-marker={`${m.string}:${m.fret}`} data-note={m.name}
                data-melody={accent && m.noteIndices.some((i) => accent.has(i)) ? "true" : undefined}>
                {accent && m.noteIndices.some((i) => accent.has(i)) && (
                  <circle r={noteR + 4.5} fill="none" stroke="var(--color-ink)" strokeWidth="2" strokeOpacity="0.85" />
                )}
                {m.noteIndices.map((ni, k) => (
                  <g key={ni} className={`solo-hl${litNotes?.has(ni) ? " is-on" : ""}`} data-hl={`n${ni}`}>
                    <circle className="solo-ring" r={noteR + 6} fill="none" stroke="var(--color-maple)" strokeWidth="3.5" />
                    {k === 0 && (
                      <>
                        <circle r={noteR + 1} fill={fill} stroke="#1a1b1e" strokeWidth="2.5" />
                        <text textAnchor="middle" dominantBaseline="central"
                          fontSize={noteFs(m.name)} fontWeight="800" fill={ink}>
                          {m.name}
                        </text>
                        {!compact && (
                          <g data-order-badge={m.order}>
                            <circle cx={13} cy={-13} r={8.5} fill="var(--color-maple)" stroke="#1a1b1e" strokeWidth="1.5" />
                            <text x={13} y={-12.5} textAnchor="middle" dominantBaseline="central"
                              fontSize="11" fontWeight="900" fill="#1a1b1e">
                              {m.order}
                            </text>
                          </g>
                        )}
                      </>
                    )}
                  </g>
                ))}
              </g>
            );
          })}
        </g>
      )}
    </svg>
  );
}

function GlyphShape({
  g,
  at,
  arrowId,
}: {
  g: LickGlyph;
  at: (s: number, f: number) => { x: number; y: number };
  arrowId: string;
}) {
  const stroke = "var(--color-maple)";
  const text = { fontSize: 11, fontWeight: 800, fill: "var(--color-maple)", textAnchor: "middle" as const };
  switch (g.kind) {
    case "bend": {
      const p = at(g.string, g.fret);
      return (
        <g data-glyph="bend">
          <path d={`M${p.x} ${p.y - 18} L${p.x} ${p.y - 42}`} stroke={stroke} strokeWidth="2.5" fill="none" markerEnd={`url(#${arrowId})`} />
          <text x={p.x} y={p.y - 48} {...text}>{g.label}</text>
        </g>
      );
    }
    case "bend_release": {
      const p = at(g.string, g.fret);
      return (
        <g data-glyph="bend_release">
          <path d={`M${p.x - 5} ${p.y - 18} L${p.x - 5} ${p.y - 40} Q${p.x - 5} ${p.y - 46} ${p.x + 2} ${p.y - 46} Q${p.x + 9} ${p.y - 46} ${p.x + 9} ${p.y - 32}`}
            stroke={stroke} strokeWidth="2.5" fill="none" markerEnd={`url(#${arrowId})`} />
          <text x={p.x} y={p.y - 52} {...text}>{g.label} ↺</text>
        </g>
      );
    }
    case "slide": {
      const a = at(g.string, g.fromFret);
      const b = at(g.string, g.toFret);
      const dir = b.x >= a.x ? 1 : -1;
      const y = a.y + 21;
      return (
        <g data-glyph="slide">
          <path d={`M${a.x + dir * 4} ${y} L${b.x - dir * 6} ${y}`} stroke={stroke} strokeWidth="2.5" fill="none" markerEnd={`url(#${arrowId})`} />
          <text x={(a.x + b.x) / 2} y={y + 14} {...text}>{g.dir === "up" ? "/" : "\\"}</text>
        </g>
      );
    }
    case "hammer_on":
    case "pull_off": {
      const a = at(g.string, g.fromFret);
      const b = at(g.string, g.toFret);
      const mid = (a.x + b.x) / 2;
      const top = a.y - 34;
      return (
        <g data-glyph={g.kind}>
          <path d={`M${a.x} ${a.y - 16} Q${mid} ${top - 6} ${b.x} ${b.y - 16}`} stroke={stroke} strokeWidth="2.5" fill="none" />
          <text x={mid} y={top - 7} {...text}>{g.kind === "hammer_on" ? "h" : "p"}</text>
        </g>
      );
    }
    case "vibrato": {
      const p = at(g.string, g.fret);
      const x0 = p.x + 17;
      let d = `M${x0} ${p.y}`;
      for (let i = 0; i < 4; i++) d += ` q3 ${i % 2 ? 6 : -6} 6 0`;
      return <path data-glyph="vibrato" d={d} stroke={stroke} strokeWidth="2" fill="none" strokeLinecap="round" />;
    }
    case "palm_mute": {
      const p = at(g.string, g.fret);
      return (
        <text data-glyph="palm_mute" x={p.x} y={p.y + 28} {...text} fontSize={10}>PM</text>
      );
    }
    case "double_stop": {
      const a = at(g.strings[0], g.frets[0]);
      const b = at(g.strings[1], g.frets[1]);
      return (
        <line data-glyph="double_stop" x1={a.x} y1={a.y} x2={b.x} y2={b.y}
          stroke={stroke} strokeWidth="2.5" strokeDasharray="4 3" />
      );
    }
  }
}
