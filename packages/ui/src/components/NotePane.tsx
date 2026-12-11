import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { normalizeLeafMode, noteBaseName, sanitizeNoteTitle, type LeafMode, type PaneId } from "@chestnut/core";
import { EditorZoomHost } from "./EditorZoomHost.js";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor.js";
import { MarkdownSourceEditor, type MarkdownSourceEditorHandle } from "./MarkdownSourceEditor.js";
import { OutlinePanel } from "./OutlinePanel.js";
import { OutlineBoundaryControl } from "./OutlineBoundaryControl.js";
import { bodyLineToDocLine, type OutlineHeading } from "../markdown-outline.js";
import { formatImageMarkdown, savePastedNoteImage } from "../note-images.js";
import { isDefaultUntitledName, useLocale, useT } from "../i18n/index.js";
import { eventBus, useAppStore, vaultService, workspaceStore, writingStats, MARKDOWN_SAVE_INTERVAL_MS } from "../store.js";
import { restoreRemovedNoteImagesIfNeeded } from "../note-image-delete.js";
import { persistNoteMarkdown } from "../note-image-ingest.js";
import { consumeEditorReveal, subscribeEditorReveal } from "../pending-editor-reveal.js";
import { applyPaneUnsavedFlag, clearNoteUnsaved, setNoteUnsaved } from "../unsaved-notes.js";
import {
  flushNoteWriters,
  registerNoteFlusher,
  requestRefreshMarkdownTab,
  requestToggleMarkdownViewOnly,
  subscribeNoteReload,
} from "../note-reload.js";
import { SaveStatusBadge, type SaveIndicator } from "./SaveStatusBadge.js";
import { NoteTimestamps } from "./NoteTimestamps.js";
import { shouldPreserveFileTreeFocus } from "../focus-main-content.js";
import { matchesShortcut } from "../keyboard-shortcuts.js";
import { FindReplacePanel, type FindOpenRequest, type FindReplacePanelHandle } from "./FindReplacePanel.js";
import type { FindState } from "../markdown-find-replace.js";

const FIND_SEED_MAX_LENGTH = 200;

function findSeedFromSelection(): string {
  const text = window.getSelection()?.toString() ?? "";
  return text && !text.includes("\n") && text.length <= FIND_SEED_MAX_LENGTH ? text : "";
}

interface NotePaneProps {
  path: string;
  mode: LeafMode | string;
  leafId: string;
  paneId?: PaneId;
  /** When false, pane is keep-alive hidden; editors stay mounted. */
  isActive?: boolean;
  /** Split-pair / manual view-only from workspace leaf. */
  viewOnly?: boolean;
}

const MODE_OPTIONS = [
  { id: "live" as const, key: "note.modeLive" },
  { id: "source" as const, key: "note.modeSource" },
];

function NoteTitleBar({
  path,
  leafId,
  paneId,
  mode,
  flushContent,
  isActive,
  saveStatus,
  saveMode,
  viewOnly,
  onViewOnlyChange,
}: {
  path: string;
  leafId: string;
  paneId: PaneId;
  mode: LeafMode | string;
  flushContent: () => Promise<void>;
  isActive: boolean;
  saveStatus: SaveIndicator;
  saveMode: "realtime" | "interval";
  viewOnly: boolean;
  onViewOnlyChange: (next: boolean) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const refreshTree = useAppStore((s) => s.refreshTree);
  const baseName = noteBaseName(path);
  const [draft, setDraft] = useState(baseName);
  const inputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);
  const [timesOpen, setTimesOpen] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    setTimesOpen(false);
  }, [path]);
  const wasActiveRef = useRef(isActive);

  useEffect(() => {
    setDraft(noteBaseName(path));
    dirtyRef.current = false;
  }, [path]);

  useEffect(() => {
    if (isActive && !wasActiveRef.current) {
      setDraft(noteBaseName(path));
      dirtyRef.current = false;
    }
    wasActiveRef.current = isActive;
  }, [isActive, path]);

  useEffect(() => {
    if (!isActive || viewOnly) return;
    if (shouldPreserveFileTreeFocus()) return;
    if (isDefaultUntitledName(baseName, locale)) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [path, baseName, locale, isActive, viewOnly]);

  const commitTitle = useCallback(async () => {
    if (!isActive || viewOnly || committingRef.current || !dirtyRef.current) return;
    const trimmed = draft.trim();
    if (!trimmed || sanitizeNoteTitle(trimmed) === noteBaseName(path)) return;

    committingRef.current = true;
    try {
      await flushContent();
      const newPath = await vaultService.renameNote(path, trimmed);
      dirtyRef.current = false;
      if (newPath !== path) {
        workspaceStore.updatePath(leafId, newPath);
        refreshTree();
      }
    } catch (err) {
      console.warn("[Chestnut] rename failed:", err);
      setDraft(noteBaseName(path));
      dirtyRef.current = false;
    } finally {
      committingRef.current = false;
    }
  }, [draft, path, leafId, flushContent, refreshTree, viewOnly, isActive]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (viewOnly) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      void commitTitle();
      inputRef.current?.blur();
    } else if (e.key === "Escape") {
      dirtyRef.current = false;
      setDraft(noteBaseName(path));
      inputRef.current?.blur();
    }
  };

  return (
    <div className="chestnut-note-title-bar">
      <ModeToggle leafId={leafId} mode={mode} />
      {!viewOnly ? <SaveStatusBadge status={saveStatus} saveMode={saveMode} /> : null}
      <div className="chestnut-note-title-actions">
        <div className="chestnut-note-times-wrap">
          <button
            type="button"
            className="chestnut-toolbar-icon-btn chestnut-note-times-btn"
            aria-pressed={timesOpen}
            aria-label={t("note.timesAria")}
            data-tooltip={t("note.times")}
            onClick={() => setTimesOpen((open) => !open)}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="5.4" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M8 5.2V8.1l2 1.4"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {timesOpen ? <NoteTimestamps path={path} /> : null}
        </div>
        <button
          type="button"
          className="chestnut-toolbar-icon-btn chestnut-note-refresh-btn"
          aria-label={t("note.refreshAria")}
          data-tooltip={t("note.refresh")}
          onClick={() => void requestRefreshMarkdownTab(leafId, paneId)}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
            <path
              d="M13.2 8A5.2 5.2 0 1 1 11.7 4.4"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <path
              d="M13.2 2.6v3.1H10.1"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button
          type="button"
          className="chestnut-toolbar-icon-btn chestnut-note-view-only-btn"
          aria-pressed={viewOnly}
          aria-label={t("note.viewOnlyAria")}
          data-tooltip={t("note.viewOnly")}
          onClick={() => onViewOnlyChange(!viewOnly)}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
            <path
              d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8Z"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            <circle cx="8" cy="8" r="2.1" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
      </div>
      <input
        ref={inputRef}
        className={`chestnut-note-title-input${viewOnly ? " is-view-only" : ""}`}
        type="text"
        value={draft}
        readOnly={viewOnly}
        onChange={(e) => {
          if (viewOnly) return;
          dirtyRef.current = true;
          setDraft(e.target.value);
        }}
        onBlur={() => void commitTitle()}
        onKeyDown={onKeyDown}
        placeholder={t("note.untitledPlaceholder")}
        spellCheck={false}
        aria-label={t("note.titleAria")}
      />
    </div>
  );
}

export const NotePane = memo(function NotePane({
  path,
  mode,
  leafId,
  paneId = "left",
  isActive = true,
  viewOnly = false,
}: NotePaneProps) {
  const t = useT();
  const markdownSaveMode = useAppStore((s) => s.markdownSaveMode);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SaveIndicator>("saved");
  const loadedOnceRef = useRef(false);
  const viewMode = normalizeLeafMode(mode);
  const [liveMounted, setLiveMounted] = useState(() => viewMode === "live");
  const [sourceMounted, setSourceMounted] = useState(() => viewMode === "source");
  const liveRef = useRef<MarkdownEditorHandle>(null);
  const sourceRef = useRef<MarkdownSourceEditorHandle>(null);
  const notePaneRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef(content);
  const lastSavedRef = useRef("");
  const scheduledSaveRef = useRef("");
  /** Distinguishes Ctrl+S / flush from debounced or interval autosave. */
  const pendingSaveKindRef = useRef<"manual" | "auto">("auto");
  const saveStatusRef = useRef(saveStatus);
  const viewOnlyRef = useRef(viewOnly);
  contentRef.current = content;
  saveStatusRef.current = saveStatus;
  viewOnlyRef.current = viewOnly;

  const applyIngestedMarkdown = (original: string, written: string) => {
    if (written === original || viewOnlyRef.current) return;
    contentRef.current = written;
    lastSavedRef.current = written;
    scheduledSaveRef.current = written;
    setContent(written);
  };

  useEffect(() => {
    let cancelled = false;
    // Avoid unmounting editors on keep-alive revisit — only block UI on first load.
    if (!loadedOnceRef.current) setLoading(true);
    void (async () => {
      // Persist editable twin buffer before this pane reads disk (view-only pair open).
      await flushNoteWriters(path);
      if (cancelled) return;
      try {
        const text = await vaultService.read(path);
        if (cancelled) return;
        vaultService.rememberLoaded(path, text);
        setContent(text);
        lastSavedRef.current = text;
        scheduledSaveRef.current = text;
        setSaveStatus("saved");
        loadedOnceRef.current = true;
        writingStats.seedBuffer(path, text);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    eventBus.emit("file-open", { path });
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    return subscribeNoteReload((reloadPath) => {
      if (reloadPath !== path) return;
      void vaultService.read(path).then((text) => {
        vaultService.rememberLoaded(path, text);
        setContent(text);
        lastSavedRef.current = text;
        scheduledSaveRef.current = text;
        setSaveStatus("saved");
        clearNoteUnsaved(path);
        writingStats.seedBuffer(path, text);
      });
    });
  }, [path]);

  useEffect(() => {
    // Keep whichever modes the user has opened; never tear them down on tab hide.
    if (viewMode === "live") setLiveMounted(true);
    if (viewMode === "source") setSourceMounted(true);
  }, [viewMode]);

  const prevModeRef = useRef(viewMode);
  const pendingModeScrollRef = useRef<{ line: number | null; ratio: number } | null>(null);

  useEffect(() => {
    const from = prevModeRef.current;
    prevModeRef.current = viewMode;
    if (from === viewMode) return;
    const markdown = contentRef.current;
    pendingModeScrollRef.current =
      from === "live"
        ? {
            line: liveRef.current?.getVisibleDocLine(markdown) ?? null,
            ratio: liveRef.current?.getScrollRatio() ?? 0,
          }
        : {
            line: sourceRef.current?.getVisibleDocLine() ?? null,
            ratio: sourceRef.current?.getScrollRatio() ?? 0,
          };
  }, [viewMode]);

  useEffect(() => {
    if (!pendingModeScrollRef.current) return;

    const apply = () => {
      const pending = pendingModeScrollRef.current;
      if (!pending) return false;
      const markdown = contentRef.current;
      if (viewMode === "source") {
        const source = sourceRef.current;
        if (!source) return false;
        if (pending.line == null || !source.scrollToDocLine(pending.line)) {
          source.setScrollRatio(pending.ratio);
        }
      } else {
        const live = liveRef.current;
        if (!live) return false;
        if (pending.line == null || !live.scrollToDocLine(pending.line, markdown)) {
          live.setScrollRatio(pending.ratio);
        }
      }
      return true;
    };

    const raf = requestAnimationFrame(() => {
      if (apply()) return;
      requestAnimationFrame(() => {
        apply();
      });
    });
    const t1 = window.setTimeout(apply, 50);
    const t2 = window.setTimeout(() => {
      apply();
      pendingModeScrollRef.current = null;
    }, 220);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [viewMode, liveMounted, sourceMounted]);

  useEffect(() => {
    const markSavedIfCurrent = (savedPath: string) => {
      if (savedPath !== path) return;
      if (contentRef.current !== scheduledSaveRef.current) return;
      lastSavedRef.current = contentRef.current;
      const kind = pendingSaveKindRef.current;
      pendingSaveKindRef.current = "auto";
      setSaveStatus(kind === "manual" ? "saved" : "autosaved");
    };
    const unsub = eventBus.on("file-save", ({ path: savedPath }) => {
      markSavedIfCurrent(savedPath);
    });
    return unsub;
  }, [path]);

  useEffect(() => {
    // View-only twin must never clear path-level dirty flags owned by the editable pane.
    applyPaneUnsavedFlag(path, {
      viewOnly,
      saveMode: markdownSaveMode,
      dirty: saveStatus === "dirty",
    });
  }, [path, saveStatus, markdownSaveMode, viewOnly]);

  useEffect(() => {
    if (viewOnly) return;
    const tracked = path;
    return () => setNoteUnsaved(tracked, false);
  }, [path, viewOnly]);

  useEffect(() => {
    if (viewOnly || markdownSaveMode !== "interval") return;
    // Keep a fixed 15s tick; only write when the note is currently unsaved.
    const timer = window.setInterval(() => {
      if (viewOnlyRef.current) return;
      if (saveStatusRef.current !== "dirty") return;
      if (vaultService.isWriteSuppressed(path)) return;
      const next = contentRef.current;
      if (next === lastSavedRef.current) return;
      pendingSaveKindRef.current = "auto";
      scheduledSaveRef.current = next;
      void persistNoteMarkdown(path, next, true).then(({ content, persisted }) => {
        if (persisted) applyIngestedMarkdown(next, content);
      });
    }, MARKDOWN_SAVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [markdownSaveMode, path, viewOnly]);

  const onChange = useCallback(
    (next: string) => {
      if (viewOnlyRef.current) return;
      setContent(next);
      setSaveStatus(next === lastSavedRef.current ? "saved" : "dirty");
      writingStats.recordEdit(path, next);
      if (vaultService.isWriteSuppressed(path)) return;
      void restoreRemovedNoteImagesIfNeeded(path, next);
    },
    [path],
  );

  const persistBuffer = useCallback(
    async (overwriteExternal: boolean) => {
      if (viewOnlyRef.current) return;
      if (vaultService.isWriteSuppressed(path)) return;
      const next = contentRef.current;
      scheduledSaveRef.current = next;
      const { content, persisted } = await persistNoteMarkdown(path, next, true, {
        // Explicit Save overwrites an external disk edit only when Chestnut has local unsaved edits.
        overwriteExternal: overwriteExternal && next !== lastSavedRef.current,
      });
      if (!persisted) return;
      lastSavedRef.current = contentRef.current;
      setSaveStatus(pendingSaveKindRef.current === "manual" ? "saved" : "autosaved");
      applyIngestedMarkdown(next, content);
    },
    [path],
  );

  const onSave = useCallback(() => {
    pendingSaveKindRef.current = "manual";
    void persistBuffer(true);
  }, [persistBuffer]);

  const flushContent = useCallback(async () => {
    pendingSaveKindRef.current = "manual";
    await persistBuffer(false);
  }, [persistBuffer]);

  useEffect(() => {
    if (viewOnly) return;
    return registerNoteFlusher(path, leafId, flushContent, () => ({
      buffer: contentRef.current,
      lastSaved: lastSavedRef.current,
    }));
  }, [viewOnly, path, leafId, flushContent]);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    if (viewOnlyRef.current) return;
    const files = [...e.dataTransfer.files];
    // File-manager drops (absolute `path`) are handled as Markdown import only.
    if (files.some((file) => Boolean((file as File & { path?: string }).path))) return;
    let next = contentRef.current;
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      const imagePath = await savePastedNoteImage(path, file);
      next = `${next}\n${formatImageMarkdown(imagePath, "")}\n`;
    }
    if (next !== contentRef.current) {
      onChange(next);
    }
  }, [path, onChange]);

  const handleHeadingClick = useCallback(
    (heading: OutlineHeading) => {
      if (viewMode === "source") {
        sourceRef.current?.goToDocLine(heading.docLine);
      } else {
        liveRef.current?.goToDocLine(heading.docLine, content);
      }
    },
    [viewMode, content],
  );

  const [revealToken, setRevealToken] = useState(0);
  useEffect(() => subscribeEditorReveal(() => setRevealToken((n) => n + 1)), []);

  useEffect(() => {
    if (!isActive || loading) return;
    const bodyLine = consumeEditorReveal(path);
    if (bodyLine === null) return;

    const docLine = bodyLineToDocLine(content, bodyLine);
    const jump = () => {
      if (viewMode === "source") {
        sourceRef.current?.goToDocLine(docLine);
      } else {
        liveRef.current?.goToDocLine(docLine, content);
      }
    };

    const raf = requestAnimationFrame(jump);
    const t1 = window.setTimeout(jump, 80);
    const t2 = window.setTimeout(jump, 220);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [isActive, loading, path, content, viewMode, revealToken]);

  const layoutRef = useRef<HTMLDivElement>(null);
  const findPanelRef = useRef<FindReplacePanelHandle>(null);
  const [findRequest, setFindRequest] = useState<FindOpenRequest | null>(null);
  const findRequestRef = useRef<FindOpenRequest | null>(null);
  findRequestRef.current = findRequest;

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const replace = matchesShortcut(event, "Ctrl+H");
      const find = replace || matchesShortcut(event, "Ctrl+F");
      const f3 = event.key === "F3" && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (!find && !f3) return;
      const layout = layoutRef.current;
      if (!layout) return;
      const target = event.target instanceof Element ? event.target : null;
      const fromPalette = Boolean(target?.closest(".chestnut-palette"));
      if (!target || !layout.contains(target)) {
        if (!fromPalette && target?.closest(".chestnut-note-layout, input, textarea, [contenteditable='true']")) return;
        if (workspaceStore.getState().focusedPane !== paneId) return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (fromPalette) {
        const app = useAppStore.getState();
        app.setSearchOpen(false);
        app.setCommandPaletteOpen(false);
      }
      const open = findRequestRef.current;
      if (f3 && open) {
        findPanelRef.current?.step(event.shiftKey ? -1 : 1);
        return;
      }
      if (find && open && open.replace === replace && !fromPalette) {
        findPanelRef.current?.close();
        return;
      }
      const seed = target?.closest(".chestnut-find-panel") ? "" : findSeedFromSelection();
      setFindRequest((prev) => ({ token: (prev?.token ?? 0) + 1, replace, seed }));
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isActive, paneId]);

  const createFindController = useCallback(
    (onExternalChange: (state: FindState) => void) =>
      viewMode === "source"
        ? (sourceRef.current?.createFindController(onExternalChange) ?? null)
        : (liveRef.current?.createFindController(onExternalChange) ?? null),
    [viewMode],
  );

  const outlineCollapsed = useAppStore((s) => s.outlineLayouts[paneId].collapsed);
  const outlineWidth = useAppStore((s) => s.outlineLayouts[paneId].width);
  const setOutlineWidth = useAppStore((s) => s.setOutlineWidth);
  const toggleOutlineCollapsed = useAppStore((s) => s.toggleOutlineCollapsed);

  if (loading && !loadedOnceRef.current) {
    return <div style={{ padding: 24, color: "var(--chestnut-text-muted)" }}>{t("note.loading")}</div>;
  }

  return (
    <div ref={layoutRef} className="chestnut-note-layout" onDragOver={(e) => e.preventDefault()} onDrop={handleDrop}>
      <div className="chestnut-note-main">
        <NoteTitleBar
          path={path}
          leafId={leafId}
          paneId={paneId}
          mode={mode}
          flushContent={async () => {
            pendingSaveKindRef.current = "manual";
            await persistBuffer(true);
          }}
          isActive={isActive}
          saveStatus={saveStatus}
          saveMode={markdownSaveMode}
          viewOnly={viewOnly}
          onViewOnlyChange={(next) => void requestToggleMarkdownViewOnly(leafId, next)}
        />
        <EditorZoomHost>
          <div
            ref={notePaneRef}
            className={`chestnut-note-pane chestnut-note-pane--${viewMode}${viewOnly ? " is-view-only" : ""}`}
          >
            {liveMounted && (
              <div
                className={`chestnut-note-mode-slot${viewMode === "live" ? " is-active" : ""}`}
                aria-hidden={viewMode !== "live"}
              >
                <MarkdownEditor
                  ref={liveRef}
                  presentation="live"
                  notePath={path}
                  leafId={leafId}
                  paneId={paneId}
                  content={content}
                  onChange={onChange}
                  onSave={onSave}
                  active={isActive && viewMode === "live"}
                  readOnly={viewOnly}
                />
              </div>
            )}
            {sourceMounted && (
              <div
                className={`chestnut-note-mode-slot chestnut-source-pane${viewMode === "source" ? " is-active" : ""}`}
                aria-hidden={viewMode !== "source"}
              >
                <MarkdownSourceEditor
                  ref={sourceRef}
                  leafId={leafId}
                  paneId={paneId}
                  notePath={path}
                  content={content}
                  onChange={onChange}
                  onSave={onSave}
                  active={isActive && viewMode === "source"}
                  readOnly={viewOnly}
                />
              </div>
            )}
          </div>
          {findRequest ? (
            <FindReplacePanel
              ref={findPanelRef}
              request={findRequest}
              controllerKey={`${viewMode}:${isActive}`}
              createController={isActive ? createFindController : () => null}
              readOnly={viewOnly}
              onClose={() => setFindRequest(null)}
            />
          ) : null}
        </EditorZoomHost>
      </div>
      <div
        className={`chestnut-outline-shell${outlineCollapsed ? " is-collapsed" : ""}`}
        style={
          {
            "--chestnut-outline-width": outlineCollapsed ? "0px" : `${outlineWidth}px`,
          } as CSSProperties
        }
      >
        <OutlineBoundaryControl
          collapsed={outlineCollapsed}
          width={outlineWidth}
          onWidthChange={(width) => setOutlineWidth(paneId, width)}
          onToggleCollapsed={() => toggleOutlineCollapsed(paneId)}
        />
        <div className="chestnut-outline-panel">
          <OutlinePanel path={path} content={content} onHeadingClick={handleHeadingClick} />
        </div>
      </div>
    </div>
  );
});

export function ModeToggle({ leafId, mode }: { leafId: string; mode: string }) {
  const t = useT();
  const viewMode = normalizeLeafMode(mode);

  const toggleMode = () => {
    workspaceStore.setMode(leafId, viewMode === "live" ? "source" : "live");
  };

  return (
    <button
      type="button"
      className="chestnut-mode-switch"
      data-mode={viewMode}
      role="switch"
      aria-checked={viewMode === "source"}
      aria-label={t("note.modeSwitchAria")}
      onClick={toggleMode}
    >
      <span className="chestnut-mode-switch__thumb" aria-hidden="true" />
      {MODE_OPTIONS.map(({ id, key }) => (
        <span
          key={id}
          className={`chestnut-mode-switch__label${viewMode === id ? " is-active" : ""}`}
          aria-hidden="true"
        >
          {t(key)}
        </span>
      ))}
    </button>
  );
}
