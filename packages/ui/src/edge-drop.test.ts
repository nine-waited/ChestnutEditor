import { describe, expect, it } from "vitest";
import { dropNearness, dropShape, isInsideDrop, Spring, toDropSpace } from "./edge-drop.js";

describe("edge drop", () => {
  it("grows continuously as the pointer approaches the top centre", () => {
    expect(dropNearness(0, 4)).toBe(1);
    expect(dropNearness(300, 4)).toBe(0);
    expect(dropNearness(0, 120)).toBe(0);
    let previous = dropNearness(0, 80);
    for (let y = 79; y >= 0; y--) {
      const next = dropNearness(0, y);
      expect(next).toBeGreaterThanOrEqual(previous);
      expect(next - previous).toBeLessThan(0.05);
      previous = next;
    }
  });

  it("takes clicks only where the drop is visible", () => {
    expect(isInsideDrop(0, 12)).toBe(true);
    expect(isInsideDrop(0, 32)).toBe(false);
    expect(isInsideDrop(60, 4)).toBe(false);
  });

  it("leaves the panel side of the edge to the resize handle", () => {
    expect(isInsideDrop(0, -1)).toBe(false);
    expect(dropNearness(0, -6)).toBeGreaterThan(0.9);
    expect(dropNearness(0, -120)).toBe(0);
  });

  it("measures distance outward from each edge", () => {
    const side = { left: 260, right: 290, top: 200, width: 30, height: 80 };
    expect(toDropSpace("left", side, 270, 245)).toEqual({ along: 5, out: 10 });
    expect(toDropSpace("right", side, 270, 245)).toEqual({ along: 5, out: 20 });
    expect(toDropSpace("top", { left: 460, right: 540, top: 0, width: 80, height: 30 }, 510, 12)).toEqual({ along: 10, out: 12 });
  });

  it("is a flat line at rest and an arrow when near", () => {
    expect(dropShape(0, 1)).toMatchObject({ fillOpacity: 0, line: "M82 3L100 3L118 3" });
    expect(dropShape(1, 1).line).toBe("M93 16L100 12L107 16");
    expect(dropShape(1, -1).line).toBe("M93 12L100 16L107 12");
  });

  it("settles so the animation loop can stop", () => {
    for (const spring of [new Spring(0, 170, 20), new Spring(-1, 210, 19)]) {
      spring.target = 1;
      let frames = 0;
      while (!spring.settle() && frames < 600) {
        for (let i = 0; i < 4; i++) spring.step(1 / 240);
        frames++;
      }
      expect(frames).toBeLessThan(90);
      expect(spring.value).toBe(1);
    }
  });
});
