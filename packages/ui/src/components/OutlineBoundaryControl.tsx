import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { clampOutlineWidth, OUTLINE_WIDTH_DEFAULT } from "../outline-layout.js";
import { useT } from "../i18n/index.js";
import { EdgeDrop } from "./EdgeDrop.js";

interface OutlineBoundaryControlProps {
  collapsed: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onToggleCollapsed: () => void;
}

export function OutlineBoundaryControl({
  collapsed,
  width,
  onWidthChange,
  onToggleCollapsed,
}: OutlineBoundaryControlProps) {
  const t = useT();
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const endDrag = (target: HTMLDivElement, pointerId: number) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    target.releasePointerCapture(pointerId);
    document.body.classList.remove("chestnut-outline-resizing");
  };

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (collapsed) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startWidth: width };
    document.body.classList.add("chestnut-outline-resizing");
  };

  const onResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    // Dragging left grows the right-side outline panel.
    const delta = dragRef.current.startX - event.clientX;
    onWidthChange(clampOutlineWidth(dragRef.current.startWidth + delta));
  };

  const onToggle = () => {
    if (collapsed) {
      onWidthChange(OUTLINE_WIDTH_DEFAULT);
    }
    onToggleCollapsed();
  };

  return (
    <div className={`chestnut-outline-boundary${collapsed ? " is-collapsed" : ""}`}>
      {!collapsed && (
        <div
          className="chestnut-outline-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("outline.resizeAria")}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={(event) => endDrag(event.currentTarget, event.pointerId)}
          onPointerCancel={(event) => endDrag(event.currentTarget, event.pointerId)}
        />
      )}

      <EdgeDrop
        edge="right"
        collapsed={collapsed}
        label={collapsed ? t("outline.expandAria") : t("outline.collapseAria")}
        onToggle={onToggle}
      />
    </div>
  );
}
