import { describe, expect, it } from "vitest";
import { nextScrollLeftToReveal } from "./tab-strip-scroll.js";

describe("nextScrollLeftToReveal", () => {
  it("leaves the scroll position when the tab is already fully visible", () => {
    expect(nextScrollLeftToReveal(40, 200, 10, 80)).toBe(40);
  });

  it("scrolls forward when the tab hangs off the right edge", () => {
    expect(nextScrollLeftToReveal(0, 200, 160, 80)).toBe(40);
  });

  it("scrolls back when the tab hangs off the left edge", () => {
    expect(nextScrollLeftToReveal(120, 200, -30, 80)).toBe(90);
  });

  it("aligns a tab wider than the strip to its left edge", () => {
    expect(nextScrollLeftToReveal(0, 100, 40, 180)).toBe(40);
  });
});
