import { describe, expect, it } from "vitest";
import { circleOfFifths, fifthNeighbors, slotForKey } from "@/lib/music/circleOfFifths";
import { keyName, keyShort, makeKey } from "@/lib/music/songSearch";

describe("circle of fifths", () => {
  it("has twelve slots starting at C major", () => {
    const slots = circleOfFifths();
    expect(slots).toHaveLength(12);
    expect(keyShort(slots[0]!.major)).toBe("C");
    expect(keyShort(slots[0]!.minor)).toBe("Am");
    expect(keyShort(slots[1]!.major)).toBe("G");
    expect(slots[0]!.accidentals).toBe(0);
    expect(slots[1]!.accidentals).toBe(1);
  });

  it("pairs each major with its relative minor", () => {
    for (const s of circleOfFifths()) {
      expect((s.major.pc + 9) % 12).toBe(s.minor.pc);
    }
  });

  it("finds neighbours one fifth away", () => {
    const n = fifthNeighbors(makeKey(0, "major"));
    expect(keyShort(n.sharper)).toBe("G");
    expect(keyShort(n.flatter)).toBe("F");
    expect(keyName(slotForKey(makeKey(9, "minor")).major)).toBe("C major");
  });
});
