import type { WorkspaceState } from "@chestnut/core";

export function revealTabInStrip(strip: HTMLElement, id: string): void {
  const tab = strip.querySelector<HTMLElement>(`[data-leaf-id="${CSS.escape(id)}"]`);
  if (!tab) return;
  const stripRect = strip.getBoundingClientRect();
  const tabRect = tab.getBoundingClientRect();
  const next = nextScrollLeftToReveal(
    strip.scrollLeft,
    stripRect.width,
    tabRect.left - stripRect.left,
    tabRect.width,
  );
  if (next !== strip.scrollLeft) strip.scrollLeft = next;
}

/** A repeated tree click may not change the active id, even if the tab is offscreen. */
export function revealOpenFileTab(path: string, state: WorkspaceState): void {
  const pane = state.focusedPane;
  const leaf = state.panes[pane].leaves.find((item) => item.path === path);
  if (!leaf) return;
  const strip = document.querySelector<HTMLElement>(`.chestnut-tabs[data-pane="${pane}"]`);
  if (strip) revealTabInStrip(strip, leaf.id);
}

/**
 * Horizontal scroll offset that brings a tab into the strip.
 * `tabOffsetInViewport` is the tab's left edge relative to the strip's visible left edge
 * (negative when clipped on the left). Does not scroll ancestor containers.
 */
export function nextScrollLeftToReveal(
  scrollLeft: number,
  viewportWidth: number,
  tabOffsetInViewport: number,
  tabWidth: number,
): number {
  if (viewportWidth <= 0) return scrollLeft;
  if (tabWidth >= viewportWidth) return scrollLeft + tabOffsetInViewport;
  if (tabOffsetInViewport < 0) return scrollLeft + tabOffsetInViewport;
  const overflowRight = tabOffsetInViewport + tabWidth - viewportWidth;
  if (overflowRight > 0) return scrollLeft + overflowRight;
  return scrollLeft;
}
