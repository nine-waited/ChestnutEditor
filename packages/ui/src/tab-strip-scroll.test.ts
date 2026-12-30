import { describe, expect, it, vi } from "vitest";
import { WorkspaceStore } from "@chestnut/core";
import { nextScrollLeftToReveal, revealOpenFileTab } from "./tab-strip-scroll.js";

it("reveals the same active tab again after manually scrolling it offscreen", () => {
  const store = new WorkspaceStore();
  const id = store.openFile("notes/a.md");
  const strip = {
    scrollLeft: 120,
    getBoundingClientRect: () => ({ left: 100, width: 200 }),
    querySelector: vi.fn(() => ({ getBoundingClientRect: () => ({ left: 70, width: 80 }) })),
  };
  const querySelector = vi.fn(() => strip);
  vi.stubGlobal("document", { querySelector });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  try {
    revealOpenFileTab("notes/a.md", store.getState());
    expect(querySelector).toHaveBeenCalledWith('.chestnut-tabs[data-pane="left"]');
    expect(strip.querySelector).toHaveBeenCalledWith(`[data-leaf-id="${id}"]`);
    expect(strip.scrollLeft).toBe(90);
    strip.scrollLeft = 120;
    revealOpenFileTab("notes/a.md", store.getState());
    expect(strip.scrollLeft).toBe(90);
  } finally {
    vi.unstubAllGlobals();
  }
});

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
