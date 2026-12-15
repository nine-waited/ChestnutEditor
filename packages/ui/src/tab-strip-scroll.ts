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
