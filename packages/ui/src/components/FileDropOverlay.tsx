import { useLayoutEffect, useState } from "react";
import { useFileDropOverlayStore } from "../file-drop-overlay-store.js";
import { dropTargetPathLabel, type DropCounts } from "../file-drop-target.js";
import { useT } from "../i18n/index.js";

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function measureSidebar(): Rect | null {
  const panel = document.querySelector<HTMLElement>(".chestnut-sidebar-panel");
  if (!panel) return null;
  const rect = panel.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function useSidebarRect(active: boolean): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const update = () => setRect(measureSidebar());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [active]);
  return active ? rect : null;
}

function countsSummary(counts: DropCounts, t: ReturnType<typeof useT>): string {
  const parts: string[] = [];
  if (counts.markdown > 0) parts.push(t("dropOverlay.countMarkdown", { count: counts.markdown }));
  if (counts.zip > 0) parts.push(t("dropOverlay.countZip", { count: counts.zip }));
  if ((counts.excel ?? 0) > 0) parts.push(t("dropOverlay.countExcel", { count: counts.excel ?? 0 }));
  if (counts.folders > 0) parts.push(t("dropOverlay.countFolders", { count: counts.folders }));
  return parts.join(" · ");
}

function ImportGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 14v2h12v-2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BlockedGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="m5.5 14.5 9-9" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function FileDropOverlay() {
  const t = useT();
  const active = useFileDropOverlayStore((s) => s.active);
  const verdict = useFileDropOverlayStore((s) => s.verdict);
  const counts = useFileDropOverlayStore((s) => s.counts);
  const rejectName = useFileDropOverlayStore((s) => s.rejectName);
  const targetDir = useFileDropOverlayStore((s) => s.targetDir);
  const sidebar = useSidebarRect(active);

  if (!active) return null;

  const tone = verdict === "reject" ? "reject" : verdict === "novault" ? "muted" : "accept";
  let title: string;
  let summary: string;
  let detail: { label: string; value: string } | null = null;

  if (verdict === "novault") {
    title = t("dropOverlay.noVaultTitle");
    summary = t("dropOverlay.noVaultHint");
  } else if (verdict === "reject") {
    title = t("dropOverlay.rejectTitle");
    summary = t("dropOverlay.rejectHint");
    if (rejectName) detail = { label: t("dropOverlay.unsupported"), value: rejectName };
  } else {
    title = t("dropOverlay.title");
    summary = countsSummary(counts, t);
    if (verdict === "checking") {
      summary = summary ? `${summary} · ${t("dropOverlay.checking")}` : t("dropOverlay.checking");
    }
    detail = {
      label: t("dropOverlay.target"),
      value: targetDir ? dropTargetPathLabel(targetDir) : t("dropOverlay.vaultRoot"),
    };
  }

  const stageLeft = sidebar ? sidebar.left + sidebar.width : 0;

  return (
    <div className="chestnut-drop-overlay" role="status" aria-live="polite">
      {sidebar ? (
        <div
          className="chestnut-drop-overlay__window"
          style={{ left: sidebar.left, top: sidebar.top, width: sidebar.width, height: sidebar.height }}
        />
      ) : (
        <div className="chestnut-drop-overlay__scrim" />
      )}
      <div className="chestnut-drop-overlay__stage" style={{ left: stageLeft }}>
        <div className={`chestnut-drop-overlay__card chestnut-drop-overlay__card--${tone}`}>
          <div className="chestnut-drop-overlay__icon">
            {tone === "accept" ? <ImportGlyph /> : <BlockedGlyph />}
          </div>
          <div className="chestnut-drop-overlay__title">{title}</div>
          {summary && <div className="chestnut-drop-overlay__summary">{summary}</div>}
          {detail && (
            <div className="chestnut-drop-overlay__detail">
              <span>{detail.label}</span>
              <b title={detail.value}>{detail.value}</b>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
