import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { clampSidebarWidth, SIDEBAR_WIDTH_DEFAULT } from "../sidebar-layout.js";
import { useT } from "../i18n/index.js";
import { EdgeDrop } from "./EdgeDrop.js";

interface SidebarBoundaryControlProps {
  collapsed: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onToggleCollapsed: () => void;
}

export function SidebarBoundaryControl({
  collapsed,
  width,
  onWidthChange,
  onToggleCollapsed,
}: SidebarBoundaryControlProps) {
  const t = useT();
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const endDrag = (target: HTMLDivElement, pointerId: number) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    target.releasePointerCapture(pointerId);
    document.body.classList.remove("chestnut-sidebar-resizing");
  };

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (collapsed) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startWidth: width };
    document.body.classList.add("chestnut-sidebar-resizing");
  };

  const onResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const delta = event.clientX - dragRef.current.startX;
    onWidthChange(clampSidebarWidth(dragRef.current.startWidth + delta));
  };

  const onToggle = () => {
    if (collapsed) {
      onWidthChange(SIDEBAR_WIDTH_DEFAULT);
    }
    onToggleCollapsed();
  };

  return (
    <div className={`chestnut-sidebar-boundary${collapsed ? " is-collapsed" : ""}`}>
      {!collapsed && (
        <div
          className="chestnut-sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("sidebar.resizeAria")}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={(event) => endDrag(event.currentTarget, event.pointerId)}
          onPointerCancel={(event) => endDrag(event.currentTarget, event.pointerId)}
        />
      )}

      <EdgeDrop
        edge="left"
        collapsed={collapsed}
        label={collapsed ? t("sidebar.expandAria") : t("sidebar.collapseAria")}
        onToggle={onToggle}
      />
    </div>
  );
}
