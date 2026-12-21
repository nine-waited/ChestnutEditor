import { describe, expect, it } from "vitest";
import { pointerLeftApp } from "./file-drag-out.js";

describe("pointerLeftApp", () => {
  it("is false inside the window", () => {
    expect(pointerLeftApp(0, 0, 800, 600)).toBe(false);
    expect(pointerLeftApp(799, 599, 800, 600)).toBe(false);
  });

  it("is true once the pointer leaves the window", () => {
    expect(pointerLeftApp(-1, 10, 800, 600)).toBe(true);
    expect(pointerLeftApp(10, -1, 800, 600)).toBe(true);
    expect(pointerLeftApp(800, 10, 800, 600)).toBe(true);
    expect(pointerLeftApp(10, 600, 800, 600)).toBe(true);
  });
});
