/**
 * Geometry of the drop that hangs from a panel edge and toggles that panel.
 * `along` runs along the edge from the drop's centre; `out` is the distance away from the edge.
 */

export type DropEdge = "top" | "left" | "right";

const DROP_HEIGHT = 30;
const CENTER = 100;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Pointer position relative to the drop anchored at `rect`. */
export function toDropSpace(
  edge: DropEdge,
  rect: { left: number; right: number; top: number; width: number; height: number },
  x: number,
  y: number,
): { along: number; out: number } {
  if (edge === "top") return { along: x - (rect.left + rect.width / 2), out: y - rect.top };
  return { along: y - (rect.top + rect.height / 2), out: edge === "left" ? x - rect.left : rect.right - x };
}

/** 0 = far away, 1 = touching the edge at the centre. Continuous, so nothing pops in at a threshold. */
export function dropNearness(along: number, out: number): number {
  const distance = Math.hypot(Math.max(0, Math.abs(along) - 22) / 1.6, out < 0 ? out : Math.max(0, out - 8));
  const t = clamp01(1.1 - distance / 48);
  return t * t * (3 - 2 * t);
}

/** Only the visible drop takes clicks, so controls around it stay reachable. */
export function isInsideDrop(along: number, out: number): boolean {
  return Math.abs(along) <= 40 && out >= 0 && out <= DROP_HEIGHT * dropNearness(along, out);
}

/** `near` may overshoot 1 while springing; `dir` is 1 when the arrow points at the edge, -1 away. */
export function dropShape(near: number, dir: number) {
  const q = clamp01(near);
  const height = DROP_HEIGHT * Math.max(0, near);
  const half = lerp(34, 54, q);
  const y = lerp(3, 14, near);
  const arm = lerp(18, 7, near);
  const bend = 2 * near * dir;
  return {
    fill:
      `M${CENTER - half} -1C${CENTER - half * 0.52} -1 ${CENTER - half * 0.5} ${height} ${CENTER} ${height}` +
      `S${CENTER + half * 0.52} -1 ${CENTER + half} -1`,
    fillOpacity: clamp01(q * 3),
    line: `M${CENTER - arm} ${y + bend}L${CENTER} ${y - bend}L${CENTER + arm} ${y + bend}`,
    lineWidth: lerp(4, 2.6, q),
    // The resting line is fainter while the bar is open and clearer once it is hidden.
    lineOpacity: lerp(lerp(0.38, 0.14, clamp01((dir + 1) / 2)), 1, q),
  };
}

export class Spring {
  velocity = 0;
  target: number;

  constructor(
    public value: number,
    private readonly stiffness: number,
    private readonly damping: number,
  ) {
    this.target = value;
  }

  step(seconds: number): void {
    this.velocity += (-this.stiffness * (this.value - this.target) - this.damping * this.velocity) * seconds;
    this.value += this.velocity * seconds;
  }

  /** Snap to the target once movement is no longer visible. */
  settle(): boolean {
    if (Math.abs(this.value - this.target) > 0.002 || Math.abs(this.velocity) > 0.02) return false;
    this.snap();
    return true;
  }

  snap(): void {
    this.value = this.target;
    this.velocity = 0;
  }
}
