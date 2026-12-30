import { useEffect, useRef } from "react";
import { dropNearness, dropShape, isInsideDrop, Spring, toDropSpace, type DropEdge } from "../edge-drop.js";

/** Panels slide for 420ms (see styles.css); keep tracking the moving edge until they stop. */
const FOLLOW_PANEL_MS = 480;

/** Maps the shape, drawn hanging from a top edge and centred at x=100, onto each edge. */
const TRANSFORMS: Record<DropEdge, string> = {
  top: "translate(-100 0)",
  left: "matrix(0 1 1 0 0 -100)",
  right: "matrix(0 1 -1 0 0 -100)",
};

interface EdgeDropProps {
  /** Edge the drop hangs from; it grows away from that edge. */
  edge: DropEdge;
  collapsed: boolean;
  label: string;
  controls?: string;
  onToggle: () => void;
}

export function EdgeDrop({ edge, collapsed, label, controls, onToggle }: EdgeDropProps) {
  const button = useRef<HTMLButtonElement>(null);
  const fill = useRef<SVGPathElement>(null);
  const line = useRef<SVGPathElement>(null);
  const near = useRef(new Spring(0, 170, 20)).current;
  const dir = useRef(new Spring(collapsed ? -1 : 1, 210, 19)).current;
  const wake = useRef<(followMs?: number) => void>(() => {});

  useEffect(() => {
    const el = button.current;
    if (!el) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    let last = 0;
    let followUntil = 0;

    const draw = () => {
      const shape = dropShape(near.value, dir.value);
      el.style.setProperty("--near", `${Math.round(Math.min(1, Math.max(0, near.value)) * 100)}%`);
      fill.current?.setAttribute("d", shape.fill);
      fill.current?.setAttribute("opacity", String(shape.fillOpacity));
      line.current?.setAttribute("d", shape.line);
      line.current?.setAttribute("stroke-width", String(shape.lineWidth));
      line.current?.setAttribute("opacity", String(shape.lineOpacity));
    };
    const aim = () => {
      let value = 0;
      let active = false;
      const rect = pointer && el.getBoundingClientRect();
      // Zero size: this pane is kept mounted but hidden.
      if (pointer && rect && rect.width > 0) {
        const { along, out } = toDropSpace(edge, rect, pointer.x, pointer.y);
        value = dropNearness(along, out);
        active = isInsideDrop(along, out);
      }
      if (value === 0 && el.matches(":focus-visible")) value = 1;
      el.classList.toggle("is-active", active);
      const changed = near.target !== value;
      near.target = value;
      return changed;
    };
    const tick = (now: number) => {
      const seconds = Math.min(0.032, Math.max(0, now - last) / 1000);
      last = now;
      const following = now < followUntil;
      if (following) aim();
      for (let i = 0; i < 4; i++) {
        near.step(seconds / 4);
        dir.step(seconds / 4);
      }
      const nearDone = near.settle();
      const dirDone = dir.settle();
      draw();
      frame = nearDone && dirDone && !following ? 0 : requestAnimationFrame(tick);
    };
    wake.current = (followMs = 0) => {
      if (reduceMotion.matches) {
        aim();
        near.snap();
        dir.snap();
        draw();
        return;
      }
      if (followMs) followUntil = performance.now() + followMs;
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    const track = (next: typeof pointer) => {
      pointer = next;
      if (aim()) wake.current();
    };
    const leave = () => track(null);
    // Observe proximity without putting a transparent hit area over neighbouring controls.
    const move = (event: PointerEvent) => {
      if (event.buttons && el.contains(event.target as Node)) return;
      if (event.buttons || event.pointerType === "touch") return leave();
      track({ x: event.clientX, y: event.clientY });
    };

    draw();
    window.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
    el.addEventListener("focus", leave);
    el.addEventListener("blur", leave);
    return () => {
      cancelAnimationFrame(frame);
      wake.current = () => {};
      window.removeEventListener("pointermove", move, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", leave);
      el.removeEventListener("focus", leave);
      el.removeEventListener("blur", leave);
    };
  }, [edge, near, dir]);

  useEffect(() => {
    dir.target = collapsed ? -1 : 1;
    wake.current(FOLLOW_PANEL_MS);
  }, [collapsed, dir]);

  return (
    <button
      ref={button}
      type="button"
      className={`chestnut-edge-drop chestnut-edge-drop--${edge}`}
      aria-controls={controls}
      aria-expanded={!collapsed}
      aria-label={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        // A small kick back toward the edge makes the drop recoil together with the panel.
        near.velocity -= 5;
        onToggle();
      }}
    >
      <svg width="1" height="1" aria-hidden="true">
        <g transform={TRANSFORMS[edge]}>
          <path ref={fill} className="chestnut-edge-drop-fill" />
          <path ref={line} className="chestnut-edge-drop-line" />
        </g>
      </svg>
    </button>
  );
}
