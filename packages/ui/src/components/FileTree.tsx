import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type PointerEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import type { VaultEntry } from "@chestnut/core";
import { fileBaseName, isExcalidraw, isExportTargetFolder, isImage, isInExportTargetFolder, isInNotePicFolder, isMarkdown, isNotePicFolder, isOffice, isPdf, isZip, sanitizeFolderName, sanitizeNoteTitle, sortFileTreeEntries } from "@chestnut/core";
import {
  createAndOpenDrawing,
  createAndOpenNote,
  createFolder,
  confirmAndDeleteVaultEntries,
  copyVaultEntries,
  copyVaultEntryPath,
  cutVaultEntries,
  clipboardHasFilesToPaste,
  pasteClipboardFilesIntoVaultDir,
  resolvePasteTargetDir,
  filterDeletableVaultEntries,
  exportNoteToPdf,
  exportNoteToMarkdown,
  exportNoteToZip,
  revealInFileManager,
} from "../note-actions.js";
import { importAndOpenPickedFolder, importAndOpenPickedMarkdownFiles } from "../markdown-bundle-import.js";
import { selectOsDropHighlight, useFileDropOverlayStore } from "../file-drop-overlay-store.js";
import { isPickCancelled } from "../vault-path-utils.js";
import { ExcalidrawGrayIcon, FolderGrayIcon, FolderLockIcon, ImageGrayIcon, MarkdownGrayIcon, OfficeGrayIcon, PdfGrayIcon, ZipGrayIcon } from "../icons/sidebar-icons.js";
import { useFileTreeReveal, revealFileInTreeWhenReady, scrollFileTreeElementIntoView } from "../file-tree-expand-context.js";
import { fileTreeSelection, collectVisibleFileTreeItems, type FileTreeSelectionEntry, type FileTreeSelectionKind } from "../file-tree-selection.js";
import { fileTreeExpanded } from "../file-tree-expanded.js";
import { fileTreeClipboard } from "../file-tree-clipboard.js";
import { fileTreeRename } from "../file-tree-rename.js";
import { isFileTreeEntryVisible } from "../file-tree-visibility.js";
import {
  canDragFileTreeEntry,
  canDropFileTreeEntry,
  fileTreeDragEntries,
  isFileTreeDragSourcePath,
  resolveFileTreePointerDragEntries,
  sortVaultEntriesByVisibleOrder,
  type FileTreeDragKind,
  type FileTreeDragPayload,
} from "../file-tree-move.js";
import { pointerLeftApp, startOsFileDrag } from "../file-drag-out.js";
import {
  attachFileTreeDragGhost,
  detachFileTreeDragGhost,
  moveFileTreeDragGhost,
} from "../file-tree-drag-ghost.js";
import {
  createPointerDragSession,
  FILE_TREE_DRAG_LONG_PRESS_MS,
  normalizeReorderInsertBefore,
  pointerDragMovedEnough,
  resolveFileTreeDropIntent,
  FILE_TREE_PIN_DROP_SELECTOR,
  type FileTreeDropIntent,
  type FileTreePointerDragSession,
} from "../file-tree-pointer-dnd.js";
import { applyFileTreeChildOrder, parentDirOfFileTreePath } from "../file-tree-order.js";
import { useT } from "../i18n/index.js";
import { isTauri } from "@chestnut/storage-adapters";
import { vaultService, workspaceStore, useAppStore } from "../store.js";
import { revealOpenFileTab } from "../tab-strip-scroll.js";
import {
  clearTabDragFeedback,
  getTabInsertIndicator,
  setSplitDropHint,
  setTabDropTarget,
  setTabInsertIndicator,
} from "../tab-drop-zone.js";
import { capturePendingTabFlipForPane } from "../tab-reorder-motion.js";
import { isOpenableVaultFile, openVaultEntry } from "../vault-entry-open.js";
import { ContextMenuFrame } from "./ContextMenuFrame.js";
import { FileTreePinnedBar } from "./FileTreePinnedBar.js";
import { isPinnableVaultFile } from "../file-tree-pinned.js";

interface FileTreeProps {
  dir?: string;
  depth?: number;
}

type ContextTarget =
  | { kind: "root"; path: "" }
  | { kind: "folder"; path: string }
  | { kind: "file"; path: string };

interface FileTreeContextValue {
  selectionRevision: number;
  contextMenuPath: string | null;
  renamingPath: string | null;
  dragging: FileTreeDragPayload | null;
  dropTarget: string | null;
  dropBeforePath: string | null;
  dropAfterPath: string | null;
  consumeClickAfterDrag: () => boolean;
  isSelected: (path: string) => boolean;
  isCut: (path: string) => boolean;
  hasSelection: () => boolean;
  selectExclusive: (path: string, kind: FileTreeSelectionKind) => void;
  /** Exclusive select, or clear if already the sole focused row. Returns true when cleared. */
  selectExclusiveOrClear: (path: string, kind: FileTreeSelectionKind) => boolean;
  toggleSelect: (path: string, kind: FileTreeSelectionKind) => void;
  selectRangeTo: (path: string, kind: FileTreeSelectionKind) => void;
  focusTree: () => void;
  startRename: (path: string) => void;
  openContextMenu: (event: MouseEvent, target: ContextTarget) => void;
  commitRename: (path: string, title: string) => Promise<void>;
  handlePointerDown: (event: PointerEvent, path: string, kind: FileTreeDragKind) => void;
}

const FileTreeContext = createContext<FileTreeContextValue | null>(null);

const FILE_TREE_SINGLE_CLICK_MS = 280;

function useDeferredSingleClick(onSingle: () => void) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingClick = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleSingleClick = useCallback(() => {
    cancelPendingClick();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onSingle();
    }, FILE_TREE_SINGLE_CLICK_MS);
  }, [cancelPendingClick, onSingle]);

  useEffect(() => () => cancelPendingClick(), [cancelPendingClick]);

  return { scheduleSingleClick, cancelPendingClick };
}

function isRenamableFile(path: string): boolean {
  return isMarkdown(path) || isExcalidraw(path);
}

function canRenameFolder(folderPath: string): boolean {
  return !isNotePicFolder(folderPath) && !isInExportTargetFolder(folderPath);
}

function fileTreeItemClassName(
  base: string,
  path: string,
  kind: FileTreeDragKind,
  ctx: FileTreeContextValue | null,
): string {
  const classes = [base];
  if (ctx?.dragging && isFileTreeDragSourcePath(ctx.dragging, path)) {
    classes.push("chestnut-file-tree-item--dragging");
  }
  if (kind === "directory" && ctx?.dropTarget === path) {
    classes.push("chestnut-file-tree-item--drop-target");
  }
  if (ctx?.dropBeforePath === path) {
    classes.push("chestnut-file-tree-item--drop-before");
  }
  if (ctx?.dropAfterPath === path) {
    classes.push("chestnut-file-tree-item--drop-after");
  }
  if (ctx?.isCut(path)) {
    classes.push("chestnut-file-tree-item--cut");
  }
  return classes.join(" ");
}

function isPathInsideDir(dir: string, path: string): boolean {
  if (!dir) return true;
  return path === dir || path.startsWith(`${dir}/`);
}

function TreeGuides({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  return (
    <div className="chestnut-file-tree-guides" aria-hidden="true">
      {Array.from({ length: depth }, (_, index) => (
        <span key={index} className="chestnut-file-tree-guide" />
      ))}
    </div>
  );
}

function TreeRow({
  depth,
  className = "",
  children,
  ref,
  dropPath,
  parentDir,
  path,
  kind,
  interactionProps,
}: {
  depth: number;
  className?: string;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
  dropPath?: string;
  parentDir?: string;
  path?: string;
  kind?: FileTreeSelectionKind;
  interactionProps?: HTMLAttributes<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className="chestnut-file-tree-row">
      <TreeGuides depth={depth} />
      <div
        className={`chestnut-file-tree-item ${className}`.trim()}
        data-file-tree-drop={dropPath}
        data-file-tree-parent={parentDir}
        data-file-tree-path={path}
        data-file-tree-kind={kind}
        {...interactionProps}
      >
        {children}
      </div>
    </div>
  );
}

function TreeChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <span className={`chestnut-file-tree-chevron${expanded ? " is-expanded" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="16" height="16" focusable="false">
        <path
          d="M6 4.5 10 8 6 11.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function TreeChevronToggle({
  expanded,
  onToggle,
  expandLabel,
  collapseLabel,
}: {
  expanded: boolean;
  onToggle: () => void;
  expandLabel: string;
  collapseLabel: string;
}) {
  return (
    <button
      type="button"
      className="chestnut-file-tree-chevron-toggle"
      aria-label={expanded ? collapseLabel : expandLabel}
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <TreeChevronIcon expanded={expanded} />
    </button>
  );
}

function TreeChevronSpacer() {
  return <span className="chestnut-file-tree-chevron-spacer" aria-hidden="true" />;
}

function FileTreeFileIcon({ path }: { path: string }) {
  if (isExcalidraw(path)) {
    return (
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--excalidraw" aria-hidden="true">
        <ExcalidrawGrayIcon />
      </span>
    );
  }
  if (isMarkdown(path)) {
    return (
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--markdown" aria-hidden="true">
        <MarkdownGrayIcon />
      </span>
    );
  }
  if (isImage(path)) {
    return (
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--image" aria-hidden="true">
        <ImageGrayIcon />
      </span>
    );
  }
  if (isPdf(path)) {
    return (
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--pdf" aria-hidden="true">
        <PdfGrayIcon />
      </span>
    );
  }
  if (isOffice(path)) {
    return (
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--office" aria-hidden="true">
        <OfficeGrayIcon path={path} />
      </span>
    );
  }
  if (isZip(path)) {
    return (
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--zip" aria-hidden="true">
        <ZipGrayIcon />
      </span>
    );
  }
  return null;
}

function FileTreeFolderRow({
  depth,
  folderPath,
  folderName,
  expanded,
  onToggle,
}: {
  depth: number;
  folderPath: string;
  folderName: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const ctx = useContext(FileTreeContext);
  const t = useT();
  const isPicFolder = isNotePicFolder(folderPath);
  const isExportFolder = isExportTargetFolder(folderPath);
  const isContextTarget = ctx?.contextMenuPath === folderPath;
  const isActive = Boolean(ctx?.isSelected(folderPath)) && !isContextTarget;
  const isRenaming = ctx?.renamingPath === folderPath;
  const draggable = !isRenaming;
  const [draft, setDraft] = useState(folderName);
  const inputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);

  useEffect(() => {
    if (isRenaming) {
      setDraft(folderName);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isRenaming, folderName]);

  const cancelRename = useCallback(() => {
    ctx?.startRename("");
  }, [ctx]);

  const commit = useCallback(async () => {
    if (!ctx || committingRef.current) return;
    const trimmed = draft.trim();
    if (!trimmed || sanitizeFolderName(trimmed) === folderName) {
      cancelRename();
      return;
    }

    committingRef.current = true;
    try {
      await ctx.commitRename(folderPath, trimmed);
    } finally {
      committingRef.current = false;
    }
  }, [ctx, draft, folderPath, folderName, cancelRename]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void commit();
    } else if (e.key === "Escape") {
      cancelRename();
    }
  };

  const canRename = canRenameFolder(folderPath);

  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (ctx?.consumeClickAfterDrag()) return;
      if (event.shiftKey) {
        event.preventDefault();
        ctx?.selectRangeTo(folderPath, "directory");
        ctx?.focusTree();
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        ctx?.toggleSelect(folderPath, "directory");
        ctx?.focusTree();
        return;
      }
      ctx?.selectExclusiveOrClear(folderPath, "directory");
      ctx?.focusTree();
    },
    [ctx, folderPath],
  );

  const handleDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!canRename) return;
    e.preventDefault();
    e.stopPropagation();
    if (ctx?.consumeClickAfterDrag()) return;
    ctx?.startRename(folderPath);
  };

  if (isRenaming) {
    return (
      <TreeRow depth={depth} className="chestnut-file-tree-dir chestnut-file-tree-item--renaming">
        <TreeChevronIcon expanded={expanded} />
        <input
          ref={inputRef}
          className="chestnut-file-tree-rename-input"
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
          onClick={(e) => e.stopPropagation()}
          spellCheck={false}
          aria-label={t("fileTree.renameFolderAria")}
        />
      </TreeRow>
    );
  }

  return (
    <TreeRow
      depth={depth}
      path={folderPath}
      kind="directory"
      className={fileTreeItemClassName(
        `chestnut-file-tree-dir${isActive ? " active" : ""}${isContextTarget ? " context-target" : ""}${draggable ? " chestnut-file-tree-item--draggable" : ""}`,
        folderPath,
        "directory",
        ctx,
      )}
      dropPath={folderPath}
      interactionProps={{
        onPointerDown: draggable
          ? (event) => ctx?.handlePointerDown(event, folderPath, "directory")
          : undefined,
        onClick: handleClick,
        onDoubleClick: handleDoubleClick,
        onContextMenu: (e) => {
          e.preventDefault();
          e.stopPropagation();
          ctx?.openContextMenu(e, { kind: "folder", path: folderPath });
        },
      }}
    >
      <TreeChevronToggle
        expanded={expanded}
        onToggle={onToggle}
        expandLabel={t("fileTree.expandFolder")}
        collapseLabel={t("fileTree.collapseFolder")}
      />
      <span className="chestnut-file-tree-icon chestnut-file-tree-icon--folder" aria-hidden="true">
        <FolderGrayIcon />
      </span>
      <span className="chestnut-file-tree-name-row">
        <span className="chestnut-file-tree-name">{folderName}</span>
        {isPicFolder && (
          <span className="chestnut-file-tree-lock" title={t("fileTree.picFolderLocked")} aria-hidden="true">
            <FolderLockIcon />
          </span>
        )}
        {isExportFolder && (
          <span className="chestnut-file-tree-lock" title={t("fileTree.exportTargetFolderLocked")} aria-hidden="true">
            <FolderLockIcon />
          </span>
        )}
      </span>
    </TreeRow>
  );
}

function FileTreeFileItem({ entry, depth }: { entry: VaultEntry; depth: number }) {
  const ctx = useContext(FileTreeContext);
  const t = useT();
  const { revealGeneration, revealTargetPath } = useFileTreeReveal();
  const isContextTarget = ctx?.contextMenuPath === entry.path;
  const selected = Boolean(ctx?.isSelected(entry.path));
  // Workspace-active highlight is applied imperatively on the tree root to avoid
  // re-rendering every row when only the active tab path changes.
  const isActive = !isContextTarget && selected;
  const isRenaming = ctx?.renamingPath === entry.path;
  const [draft, setDraft] = useState(() => fileBaseName(entry.path));
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const committingRef = useRef(false);

  useEffect(() => {
    if (isRenaming) {
      setDraft(fileBaseName(entry.path));
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isRenaming, entry.path]);

  useEffect(() => {
    if (!revealTargetPath || revealGeneration === 0) return;
    if (entry.path !== revealTargetPath) return;
    const row = rowRef.current;
    if (!row) return;
    requestAnimationFrame(() => scrollFileTreeElementIntoView(row, "auto"));
  }, [revealGeneration, revealTargetPath, entry.path]);

  const cancelRename = useCallback(() => {
    ctx?.startRename("");
  }, [ctx]);

  const commit = useCallback(async () => {
    if (!ctx || committingRef.current) return;
    const trimmed = draft.trim();
    if (!trimmed || sanitizeNoteTitle(trimmed) === fileBaseName(entry.path)) {
      cancelRename();
      return;
    }

    committingRef.current = true;
    try {
      await ctx.commitRename(entry.path, trimmed);
    } finally {
      committingRef.current = false;
    }
  }, [ctx, draft, entry.path, cancelRename]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void commit();
    } else if (e.key === "Escape") {
      cancelRename();
    }
  };

  const openFile = () => {
    if (isRenaming) return;
    if (entry.path.endsWith(".excalidraw")) {
      workspaceStore.openExcalidraw(entry.path);
    } else if (isImage(entry.path)) {
      workspaceStore.openImage(entry.path);
    } else if (isPdf(entry.path)) {
      workspaceStore.openPdf(entry.path);
    } else if (isOffice(entry.path)) {
      workspaceStore.openOffice(entry.path);
    } else if (entry.path.endsWith(".md")) {
      workspaceStore.openFile(entry.path);
    } else {
      return;
    }
    revealOpenFileTab(entry.path, workspaceStore.getState());
  };

  const draggable = !isRenaming;
  const parentDir = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
  const canRename = isRenamableFile(entry.path);

  const handleDeferredOpen = useCallback(() => {
    if (ctx?.consumeClickAfterDrag()) return;
    openFile();
  }, [ctx, openFile]);

  const { scheduleSingleClick, cancelPendingClick } = useDeferredSingleClick(handleDeferredOpen);

  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (ctx?.consumeClickAfterDrag()) return;
      if (event.shiftKey) {
        event.preventDefault();
        cancelPendingClick();
        ctx?.selectRangeTo(entry.path, "file");
        ctx?.focusTree();
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        cancelPendingClick();
        ctx?.toggleSelect(entry.path, "file");
        ctx?.focusTree();
        return;
      }
      const cleared = ctx?.selectExclusiveOrClear(entry.path, "file") === true;
      ctx?.focusTree();
      if (cleared) {
        revealOpenFileTab(entry.path, workspaceStore.getState());
        cancelPendingClick();
        return;
      }
      if (canRename) scheduleSingleClick();
      else openFile();
    },
    [ctx, entry.path, canRename, scheduleSingleClick, openFile, cancelPendingClick],
  );

  const handleDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!canRename) return;
    e.preventDefault();
    e.stopPropagation();
    cancelPendingClick();
    if (ctx?.consumeClickAfterDrag()) return;
    ctx?.startRename(entry.path);
  };

  if (isRenaming) {
    return (
      <TreeRow depth={depth} className="chestnut-file-tree-file chestnut-file-tree-item--renaming">
        <TreeChevronSpacer />
        <input
          ref={inputRef}
          className="chestnut-file-tree-rename-input"
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
          onClick={(e) => e.stopPropagation()}
          spellCheck={false}
          aria-label={t("fileTree.renameFileAria")}
        />
      </TreeRow>
    );
  }

  return (
    <TreeRow
      ref={rowRef}
      depth={depth}
      path={entry.path}
      kind="file"
      className={fileTreeItemClassName(
        `chestnut-file-tree-file${isActive ? " active" : ""}${isContextTarget ? " context-target" : ""}${draggable ? " chestnut-file-tree-item--draggable" : ""}`,
        entry.path,
        "file",
        ctx,
      )}
      parentDir={parentDir}
      interactionProps={{
        onPointerDown: draggable
          ? (event) => ctx?.handlePointerDown(event, entry.path, "file")
          : undefined,
        onClick: handleClick,
        onDoubleClick: handleDoubleClick,
        onContextMenu: (e) => {
          e.preventDefault();
          e.stopPropagation();
          ctx?.openContextMenu(e, { kind: "file", path: entry.path });
        },
      }}
    >
      <TreeChevronSpacer />
      <FileTreeFileIcon path={entry.path} />
      <span className="chestnut-file-tree-name">{entry.name}</span>
    </TreeRow>
  );
}

function FileTreeNode({ dir = "", depth = 0 }: FileTreeProps) {
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const expanded = useSyncExternalStore(
    (cb) => fileTreeExpanded.subscribe(cb),
    () => (dir ? fileTreeExpanded.isExpanded(dir) : true),
  );
  const { revealGeneration, revealTargetPath } = useFileTreeReveal();
  const treeVersion = useAppStore((s) => s.treeVersion);
  const showNotePicFolders = useAppStore((s) => s.showNotePicFolders);
  const childOrderForDir = useAppStore((s) => s.fileTreeChildOrder[dir]);
  const folderName = dir.split("/").pop() || dir;

  useEffect(() => {
    if (!revealTargetPath || revealGeneration === 0) return;
    if (isPathInsideDir(dir, revealTargetPath)) {
      fileTreeExpanded.setExpanded(dir, true);
    }
  }, [revealGeneration, revealTargetPath, dir]);

  useEffect(() => {
    vaultService.listTree(dir).then((list) => {
      const visible = list.filter((e) => isFileTreeEntryVisible(e, showNotePicFolders));
      const orderMap = childOrderForDir ? { [dir]: childOrderForDir } : {};
      setEntries(applyFileTreeChildOrder(sortFileTreeEntries(visible, dir), dir, orderMap));
    });
  }, [dir, treeVersion, showNotePicFolders, childOrderForDir]);

  if (!expanded && dir) {
    return (
      <FileTreeFolderRow
        depth={depth}
        folderPath={dir}
        folderName={folderName}
        expanded={false}
        onToggle={() => fileTreeExpanded.setExpanded(dir, true)}
      />
    );
  }

  return (
    <>
      {dir && (
        <FileTreeFolderRow
          depth={depth}
          folderPath={dir}
          folderName={folderName}
          expanded={expanded}
          onToggle={() => fileTreeExpanded.setExpanded(dir, false)}
        />
      )}
      {expanded &&
        entries.map((entry) => {
          const itemDepth = dir ? depth + 1 : depth;
          return entry.kind === "directory" ? (
            <FileTreeNode key={entry.path} dir={entry.path} depth={itemDepth} />
          ) : (
            <FileTreeFileItem key={entry.path} entry={entry} depth={itemDepth} />
          );
        })}
    </>
  );
}

function FileTreeContextMenuRevealItem({
  path,
  onRun,
}: {
  path: string;
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const desktopOnly = !isTauri();

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${desktopOnly ? " chestnut-context-menu-item--disabled" : ""}`}
      onClick={() => {
        if (desktopOnly) return;
        onRun(() => revealInFileManager(path));
      }}
    >
      {t("fileTree.revealInFileManager")}
    </button>
  );
}

function FileTreeContextMenuCopyItem({
  entries,
  onRun,
}: {
  entries: FileTreeSelectionEntry[];
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const desktopOnly = !isTauri();

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${desktopOnly ? " chestnut-context-menu-item--disabled" : ""}`}
      onClick={() => {
        if (desktopOnly) return;
        onRun(() => copyVaultEntries(entries));
      }}
    >
      {t("fileTree.copyFile")}
    </button>
  );
}

function FileTreeContextMenuPasteItem({
  targetDir,
  blocked,
  onRun,
}: {
  targetDir: string;
  blocked?: boolean;
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const desktopOnly = !isTauri();
  const [canPaste, setCanPaste] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (desktopOnly || blocked) {
      setCanPaste(false);
      return;
    }
    void clipboardHasFilesToPaste().then((ok) => {
      if (!cancelled) setCanPaste(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [desktopOnly, blocked]);

  const disabled = desktopOnly || blocked || !canPaste;

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${disabled ? " chestnut-context-menu-item--disabled" : ""}`}
      onClick={() => {
        if (disabled) return;
        onRun(() => pasteClipboardFilesIntoVaultDir(targetDir));
      }}
    >
      {t("fileTree.paste")}
    </button>
  );
}

function FileTreeContextMenuImportItem({
  destDir,
  blocked,
  folder,
  onRun,
}: {
  destDir: string;
  blocked: boolean;
  folder: boolean;
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const setStatusText = useAppStore((s) => s.setStatusText);
  const desktopOnly = !isTauri();
  const disabled = desktopOnly || blocked;

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${disabled ? " chestnut-context-menu-item--disabled" : ""}`}
      onClick={() => {
        if (disabled) return;
        onRun(async () => {
          try {
            if (folder) await importAndOpenPickedFolder(destDir);
            else await importAndOpenPickedMarkdownFiles(destDir);
          } catch (err) {
            if (isPickCancelled(err)) return;
            console.error("[Chestnut] import from picker failed:", err);
            setStatusText(t("status.importMarkdownFailed"));
          }
        });
      }}
    >
      {t(folder ? "fileTree.importFolder" : "fileTree.importMarkdown")}
    </button>
  );
}

function resolveContextMenuEntries(target: ContextTarget): FileTreeSelectionEntry[] {
  if (target.kind === "root") return [];
  const kind: FileTreeSelectionKind = target.kind === "folder" ? "directory" : "file";
  const selected = fileTreeSelection.getSelectedEntries();
  if (selected.length > 1 && fileTreeSelection.isSelected(target.path)) {
    return selected;
  }
  return [{ path: target.path, kind }];
}

function FileTreeContextMenuExportPdfItem({
  path,
  onRun,
}: {
  path: string;
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const setStatusText = useAppStore((s) => s.setStatusText);
  const desktopOnly = !isTauri();

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${desktopOnly ? " chestnut-context-menu-item--disabled" : ""}`}
      data-onboarding="export-item"
      onClick={() => {
        if (desktopOnly) return;
        onRun(async () => {
          try {
            await exportNoteToPdf(path);
          } catch (err) {
            console.error("[Chestnut] export pdf failed:", err);
            setStatusText(t("status.exportPdfFailed"));
          }
        });
      }}
    >
      {t("fileTree.exportPdf")}
    </button>
  );
}

function FileTreeContextMenuExportMarkdownItem({
  path,
  onRun,
}: {
  path: string;
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const setStatusText = useAppStore((s) => s.setStatusText);
  const desktopOnly = !isTauri();

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${desktopOnly ? " chestnut-context-menu-item--disabled" : ""}`}
      data-onboarding="export-item"
      onClick={() => {
        if (desktopOnly) return;
        onRun(async () => {
          try {
            await exportNoteToMarkdown(path);
          } catch (err) {
            console.error("[Chestnut] export markdown failed:", err);
            setStatusText(t("status.exportMarkdownFailed"));
          }
        });
      }}
    >
      {t("fileTree.exportMarkdown")}
    </button>
  );
}

function FileTreeContextMenuExportZipItem({
  path,
  onRun,
}: {
  path: string;
  onRun: (action: () => void | Promise<unknown>) => void;
}) {
  const t = useT();
  const setStatusText = useAppStore((s) => s.setStatusText);
  const desktopOnly = !isTauri();

  return (
    <button
      type="button"
      className={`chestnut-context-menu-item${desktopOnly ? " chestnut-context-menu-item--disabled" : ""}`}
      data-onboarding="export-item"
      onClick={() => {
        if (desktopOnly) return;
        onRun(async () => {
          try {
            await exportNoteToZip(path);
          } catch (err) {
            console.error("[Chestnut] export zip failed:", err);
            setStatusText(t("status.exportZipFailed"));
          }
        });
      }}
    >
      {t("fileTree.exportZip")}
    </button>
  );
}

function FileTreeContextMenu({
  target,
  onClose,
  onRename,
}: {
  target: ContextTarget;
  onClose: () => void;
  onRename: (path: string) => void;
}) {
  const t = useT();
  const pinnedFilePaths = useAppStore((s) => s.pinnedFilePaths);
  const parentDir = target.kind === "root" ? "" : target.kind === "folder" ? target.path : "";
  const menuEntries = resolveContextMenuEntries(target);
  const isMulti = menuEntries.length > 1;

  const run = (action: () => void | Promise<unknown>) => {
    onClose();
    void action();
  };

  const confirmDeleteEntries = (entries: FileTreeSelectionEntry[], singleLabel?: string) => {
    onClose();
    void confirmAndDeleteVaultEntries(entries, singleLabel);
  };

  if (isMulti) {
    const deletableEntries = filterDeletableVaultEntries(menuEntries);
    return (
      <>
        <FileTreeContextMenuCopyItem entries={menuEntries} onRun={run} />
        {deletableEntries.length > 0 && (
          <button
            type="button"
            className="chestnut-context-menu-item chestnut-context-menu-item--danger"
            onClick={() => confirmDeleteEntries(deletableEntries)}
          >
            {t("fileTree.deleteItems")}
          </button>
        )}
      </>
    );
  }

  if (target.kind === "file") {
    const name = target.path.split("/").pop() ?? target.path;
    const canRename = isRenamableFile(target.path);
    const canPin = isPinnableVaultFile(target.path);
    const isPinned = pinnedFilePaths.includes(target.path);
    return (
      <>
        {canRename && (
          <button
            type="button"
            className="chestnut-context-menu-item"
            onClick={() => run(() => onRename(target.path))}
          >
            {t("fileTree.rename")}
          </button>
        )}
        {canPin && (
          <button
            type="button"
            className="chestnut-context-menu-item"
            data-onboarding="pin-item"
            onClick={() => run(() => useAppStore.getState().togglePinnedFilePath(target.path))}
          >
            {isPinned ? t("fileTree.unpin") : t("fileTree.pin")}
          </button>
        )}
        <FileTreeContextMenuCopyItem entries={menuEntries} onRun={run} />
        <button
          type="button"
          className="chestnut-context-menu-item"
          onClick={() => run(() => copyVaultEntryPath(target.path))}
        >
          {t("fileTree.copyPath")}
        </button>
        <FileTreeContextMenuRevealItem path={target.path} onRun={run} />
        {isMarkdown(target.path) && (
          <>
            <FileTreeContextMenuExportMarkdownItem path={target.path} onRun={run} />
            <FileTreeContextMenuExportZipItem path={target.path} onRun={run} />
            <FileTreeContextMenuExportPdfItem path={target.path} onRun={run} />
          </>
        )}
        <button
          type="button"
          className="chestnut-context-menu-item chestnut-context-menu-item--danger"
          onClick={() => confirmDeleteEntries(menuEntries, name)}
        >
          {t("fileTree.delete")}
        </button>
      </>
    );
  }

  const folderLabel =
    target.kind === "root" ? t("fileTree.currentFolder") : (target.path.split("/").pop() ?? target.path);
  const isPicFolder = target.kind === "folder" && isNotePicFolder(target.path);
  const cannotCreateHere = isInNotePicFolder(parentDir) || isInExportTargetFolder(parentDir);
  const cannotRenameFolder =
    target.kind === "folder" && (isPicFolder || isInExportTargetFolder(target.path));

  return (
    <>
      <button
        type="button"
        className={`chestnut-context-menu-item${cannotCreateHere ? " chestnut-context-menu-item--disabled" : ""}`}
        onClick={() => {
          if (cannotCreateHere) return;
          run(() => createAndOpenNote(parentDir));
        }}
      >
        {t("fileTree.newNote")}
      </button>
      <button
        type="button"
        className={`chestnut-context-menu-item${cannotCreateHere ? " chestnut-context-menu-item--disabled" : ""}`}
        onClick={() => {
          if (cannotCreateHere) return;
          run(() => createAndOpenDrawing(parentDir));
        }}
      >
        {t("fileTree.newDrawing")}
      </button>
      <button
        type="button"
        className={`chestnut-context-menu-item${cannotCreateHere ? " chestnut-context-menu-item--disabled" : ""}`}
        onClick={() => {
          if (cannotCreateHere) return;
          run(() => createFolder(parentDir));
        }}
      >
        {t("fileTree.newFolder")}
      </button>
      <FileTreeContextMenuImportItem destDir={parentDir} blocked={cannotCreateHere} folder={false} onRun={run} />
      <FileTreeContextMenuImportItem destDir={parentDir} blocked={cannotCreateHere} folder onRun={run} />
      <FileTreeContextMenuRevealItem
        path={target.kind === "root" ? "" : target.path}
        onRun={run}
      />
      <FileTreeContextMenuPasteItem
        targetDir={parentDir}
        blocked={cannotCreateHere}
        onRun={run}
      />
      {target.kind === "folder" && (
        <>
          <FileTreeContextMenuCopyItem entries={menuEntries} onRun={run} />
          <button
            type="button"
            className="chestnut-context-menu-item"
            onClick={() => run(() => copyVaultEntryPath(target.path))}
          >
            {t("fileTree.copyPath")}
          </button>
          <button
            type="button"
            className={`chestnut-context-menu-item${cannotRenameFolder ? " chestnut-context-menu-item--disabled" : ""}`}
            onClick={() => {
              if (cannotRenameFolder) return;
              run(() => onRename(target.path));
            }}
          >
            {t("fileTree.rename")}
          </button>
          {!isPicFolder && (
            <button
              type="button"
              className="chestnut-context-menu-item chestnut-context-menu-item--danger"
              onClick={() => confirmDeleteEntries(menuEntries, folderLabel)}
            >
              {t("fileTree.deleteFolder")}
            </button>
          )}
        </>
      )}
    </>
  );
}

export function FileTree() {
  const t = useT();
  const refreshTree = useAppStore((s) => s.refreshTree);
  const setStatusText = useAppStore((s) => s.setStatusText);
  const syncOutlineDefaultsForSplit = useAppStore((s) => s.syncOutlineDefaultsForSplit);
  const { revealGeneration } = useFileTreeReveal();
  const activePath = useSyncExternalStore(
    (cb) => workspaceStore.subscribe(cb),
    () => workspaceStore.getActivePath(),
  );
  const selectionRevision = useSyncExternalStore(
    (cb) => fileTreeSelection.subscribe(cb),
    () => fileTreeSelection.getRevision(),
  );
  const cutRevision = useSyncExternalStore(
    fileTreeClipboard.subscribe,
    fileTreeClipboard.getRevision,
  );
  const treeVersion = useAppStore((s) => s.treeVersion);
  const treeRootRef = useRef<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    target: ContextTarget;
  } | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [dragging, setDragging] = useState<FileTreeDragPayload | null>(null);
  const [pointerDropTarget, setDropTarget] = useState<string | null>(null);
  const osDropHighlight = useFileDropOverlayStore(selectOsDropHighlight);
  const dropTarget = pointerDropTarget ?? osDropHighlight;
  const [dropBeforePath, setDropBeforePath] = useState<string | null>(null);
  const [dropAfterPath, setDropAfterPath] = useState<string | null>(null);
  const [dropIntent, setDropIntent] = useState<FileTreeDropIntent | null>(null);
  const draggingRef = useRef<FileTreeDragPayload | null>(null);
  const pointerSessionRef = useRef<FileTreePointerDragSession | null>(null);
  const suppressClickRef = useRef(false);
  const dropIntentRef = useRef<FileTreeDropIntent | null>(null);

  useEffect(() => {
    draggingRef.current = dragging;
  }, [dragging]);

  useEffect(() => {
    dropIntentRef.current = dropIntent;
  }, [dropIntent]);

  const endPointerDrag = useCallback(() => {
    pointerSessionRef.current = null;
    draggingRef.current = null;
    dropIntentRef.current = null;
    setDragging(null);
    setDropTarget(null);
    setDropBeforePath(null);
    setDropAfterPath(null);
    setDropIntent(null);
    document.querySelector(FILE_TREE_PIN_DROP_SELECTOR)?.classList.remove("is-pin-drop-target");
    detachFileTreeDragGhost();
    document.body.classList.remove("chestnut-file-tree-dragging");
    document.body.classList.remove("chestnut-file-tree-dragging-pinnable");
    clearTabDragFeedback();
  }, []);

  const beginPointerDrag = useCallback((session: FileTreePointerDragSession, clientX: number, clientY: number) => {
    session.active = true;
    session.didDrag = true;
    draggingRef.current = session.payload;
    setDragging(session.payload);
    setDropTarget(null);
    setDropBeforePath(null);
    setDropAfterPath(null);
    setDropIntent(null);
    attachFileTreeDragGhost(
      session.sourceElement,
      clientX,
      clientY,
      fileTreeDragEntries(session.payload).length,
    );
    document.body.classList.add("chestnut-file-tree-dragging");
    if (
      fileTreeDragEntries(session.payload).some(
        (entry) => entry.kind === "file" && isPinnableVaultFile(entry.path),
      )
    ) {
      document.body.classList.add("chestnut-file-tree-dragging-pinnable");
    }
  }, []);

  const applyDropIntent = useCallback((intent: FileTreeDropIntent) => {
    dropIntentRef.current = intent;
    setDropIntent(intent);
    const pinZone = document.querySelector(FILE_TREE_PIN_DROP_SELECTOR);
    if (pinZone instanceof HTMLElement) {
      pinZone.classList.toggle("is-pin-drop-target", intent.type === "pin");
    }
    if (intent.type === "openSplit") {
      setDropTarget(null);
      setDropBeforePath(null);
      setDropAfterPath(null);
      setTabDropTarget(null);
      const prev = getTabInsertIndicator();
      if (prev) capturePendingTabFlipForPane(prev.paneId);
      setTabInsertIndicator(null);
      setSplitDropHint(true, t("tab.splitDropHint"));
      return;
    }
    if (intent.type === "openTab") {
      setDropTarget(null);
      setDropBeforePath(null);
      setDropAfterPath(null);
      setSplitDropHint(false);
      setTabDropTarget(intent.pane);
      const prev = getTabInsertIndicator();
      if (prev) capturePendingTabFlipForPane(prev.paneId);
      capturePendingTabFlipForPane(intent.pane);
      setTabInsertIndicator({
        paneId: intent.pane,
        insertBeforeId: intent.insertBeforeId,
        excludeLeafId: intent.excludeLeafId,
        incomingPath: intent.path,
      });
      return;
    }
    clearTabDragFeedback();
    if (intent.type === "invalid" || intent.type === "pin") {
      setDropTarget(null);
      setDropBeforePath(null);
      setDropAfterPath(null);
      return;
    }
    if (intent.type === "moveInto") {
      setDropTarget(intent.targetDir);
      setDropBeforePath(null);
      setDropAfterPath(null);
      return;
    }
    setDropTarget(null);
    setDropBeforePath(intent.highlightBeforePath);
    setDropAfterPath(intent.highlightAfterPath);
  }, [t]);

  const updateDropTargetAt = useCallback((clientX: number, clientY: number, payload: FileTreeDragPayload) => {
    applyDropIntent(resolveFileTreeDropIntent(clientX, clientY, payload));
  }, [applyDropIntent]);

  const consumeClickAfterDrag = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  const startRename = useCallback((path: string) => {
    if (path && (isNotePicFolder(path) || isInExportTargetFolder(path))) return;
    setRenamingPath(path || null);
  }, []);

  useEffect(() => {
    const applyPendingRename = () => {
      const path = fileTreeRename.consumePendingRename();
      if (path) startRename(path);
    };
    applyPendingRename();
    return fileTreeRename.subscribe(applyPendingRename);
  }, [startRename]);

  const focusTree = useCallback(() => {
    fileTreeSelection.setKeepKeyboardFocus(true);
    treeRootRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const syncKeepKeyboardFocus = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        fileTreeSelection.setKeepKeyboardFocus(false);
        return;
      }
      fileTreeSelection.setKeepKeyboardFocus(Boolean(target.closest(".chestnut-file-tree-shell")));
    };
    document.addEventListener("pointerdown", syncKeepKeyboardFocus, true);
    document.addEventListener("pointerup", syncKeepKeyboardFocus, true);
    return () => {
      document.removeEventListener("pointerdown", syncKeepKeyboardFocus, true);
      document.removeEventListener("pointerup", syncKeepKeyboardFocus, true);
    };
  }, []);

  const openContextMenu = useCallback((event: MouseEvent, target: ContextTarget) => {
    if (target.kind === "folder") {
      fileTreeSelection.selectForContextMenu(target.path, "directory");
    } else if (target.kind === "file") {
      fileTreeSelection.selectForContextMenu(target.path, "file");
    }
    focusTree();
    setContextMenu({ x: event.clientX, y: event.clientY, target });
  }, [focusTree]);

  const selectRangeTo = useCallback((path: string, kind: FileTreeSelectionKind) => {
    const root = treeRootRef.current;
    const visible = root ? collectVisibleFileTreeItems(root) : [{ path, kind }];
    fileTreeSelection.selectRange(visible, path, kind);
  }, []);

  useEffect(() => {
    const root = treeRootRef.current;
    if (!root) return;

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (renamingPath) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
      if (active instanceof HTMLElement && active.isContentEditable) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
        event.preventDefault();
        event.stopPropagation();
        const targetDir = resolvePasteTargetDir();
        if (isInNotePicFolder(targetDir) || isInExportTargetFolder(targetDir) || isNotePicFolder(targetDir)) {
          return;
        }
        void pasteClipboardFilesIntoVaultDir(targetDir);
        return;
      }

      const selected = fileTreeSelection.getSelectedEntries();
      if (selected.length === 0) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
        event.preventDefault();
        event.stopPropagation();
        void copyVaultEntries(selected);
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
        event.preventDefault();
        event.stopPropagation();
        void cutVaultEntries(selected);
        return;
      }

      if (event.key === "Delete" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        const deletable = filterDeletableVaultEntries(selected);
        if (deletable.length === 0) return;
        void confirmAndDeleteVaultEntries(deletable);
      }
    };

    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [renamingPath]);

  const commitRename = useCallback(
    async (path: string, title: string) => {
      if (isNotePicFolder(path) || isInExportTargetFolder(path)) {
        setRenamingPath(null);
        return;
      }
      try {
        const isFolder = !isMarkdown(path) && !isExcalidraw(path);
        const newPath = isFolder
          ? await vaultService.renameFolder(path, title)
          : await vaultService.renameFile(path, title);
        if (newPath !== path) {
          if (isFolder) {
            workspaceStore.renamePathPrefix(path, newPath);
            fileTreeSelection.remapVaultPathPrefix(path, newPath);
            fileTreeExpanded.remapVaultPathPrefix(path, newPath);
            useAppStore.getState().remapPinnedFilePathPrefix(path, newPath);
            useAppStore.getState().remapFileTreeChildOrderPrefix(path, newPath);
          } else {
            workspaceStore.renamePath(path, newPath);
            fileTreeSelection.remapVaultPath(path, newPath);
            useAppStore.getState().remapPinnedFilePath(path, newPath);
            useAppStore.getState().remapFileTreeChildOrderPath(path, newPath);
          }
          refreshTree();
        }
      } catch (err) {
        console.warn("[Chestnut] rename failed:", err);
      } finally {
        setRenamingPath(null);
      }
    },
    [refreshTree],
  );

  const performMove = useCallback(
    async (
      payload: FileTreeDragPayload,
      targetDir: string,
      insertBeforePath: string | null,
    ) => {
      const entries = fileTreeDragEntries(payload).filter((entry) =>
        canDropFileTreeEntry(entry.path, entry.kind, targetDir),
      );
      if (entries.length === 0) return;
      const before =
        insertBeforePath && entries.some((entry) => entry.path === insertBeforePath)
          ? null
          : insertBeforePath;
      try {
        let lastNewPath: string | null = null;
        for (const entry of entries) {
          const oldPath = entry.path;
          const newPath = await vaultService.moveEntry(oldPath, entry.kind, targetDir);
          if (entry.kind === "directory") {
            workspaceStore.renamePathPrefix(oldPath, newPath);
            fileTreeSelection.remapVaultPathPrefix(oldPath, newPath);
            fileTreeExpanded.remapVaultPathPrefix(oldPath, newPath);
            useAppStore.getState().remapPinnedFilePathPrefix(oldPath, newPath);
          } else {
            workspaceStore.renamePath(oldPath, newPath);
            fileTreeSelection.remapVaultPath(oldPath, newPath);
            useAppStore.getState().remapPinnedFilePath(oldPath, newPath);
          }
          useAppStore.getState().placeFileTreeChildAfterMove(
            oldPath,
            newPath,
            before,
            entry.kind,
          );
          lastNewPath = newPath;
        }
        refreshTree();
        if (lastNewPath) await revealFileInTreeWhenReady(lastNewPath);
      } catch (err) {
        console.warn("[Chestnut] move failed:", err);
        setStatusText(t("fileTree.moveFailed"));
      }
    },
    [refreshTree, setStatusText, t],
  );

  const performReorder = useCallback((payload: FileTreeDragPayload, intent: Extract<FileTreeDropIntent, { type: "reorder" }>) => {
    const parentDir = intent.parentDir;
    const displayPaths: string[] = [];
    const kindByPath: Record<string, "file" | "directory"> = {};
    for (const el of document.querySelectorAll<HTMLElement>("[data-file-tree-path]")) {
      const path = el.getAttribute("data-file-tree-path");
      const kindAttr = el.getAttribute("data-file-tree-kind");
      if (!path || (kindAttr !== "file" && kindAttr !== "directory")) continue;
      const rowParent =
        kindAttr === "file"
          ? (el.getAttribute("data-file-tree-parent") ?? parentDirOfFileTreePath(path))
          : parentDirOfFileTreePath(path);
      if (rowParent !== parentDir) continue;
      displayPaths.push(path);
      kindByPath[path] = kindAttr;
    }
    const moving = fileTreeDragEntries(payload)
      .filter(
        (entry) =>
          entry.kind === payload.kind && parentDirOfFileTreePath(entry.path) === parentDir,
      )
      .map((entry) => entry.path);
    const insertBeforePath = normalizeReorderInsertBefore(
      intent,
      displayPaths,
      moving.length > 0 ? moving : payload.path,
    );
    useAppStore.getState().reorderFileTreeChildBlock(
      parentDir,
      displayPaths,
      moving.length > 0 ? moving : [payload.path],
      insertBeforePath,
      payload.kind,
      kindByPath,
    );
  }, []);

  const handlePointerDown = useCallback(
    (event: PointerEvent, path: string, kind: FileTreeDragKind) => {
      if (event.button !== 0) return;
      if (pointerSessionRef.current) return;

      const rawEntries = resolveFileTreePointerDragEntries(path, kind);
      const visible = treeRootRef.current
        ? collectVisibleFileTreeItems(treeRootRef.current)
        : rawEntries;
      const entries = sortVaultEntriesByVisibleOrder(rawEntries, visible);
      const primary = entries.find((entry) => entry.path === path) ?? entries[0];
      if (!primary) return;

      const session = createPointerDragSession(
        { path: primary.path, kind: primary.kind, entries },
        event.pointerId,
        event.clientX,
        event.clientY,
        event.currentTarget as HTMLElement,
      );
      pointerSessionRef.current = session;

      session.longPressTimer = setTimeout(() => {
        if (pointerSessionRef.current !== session || session.active) return;
        beginPointerDrag(session, session.lastClientX, session.lastClientY);
        updateDropTargetAt(session.lastClientX, session.lastClientY, session.payload);
      }, FILE_TREE_DRAG_LONG_PRESS_MS);

      const finish = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        if (session.longPressTimer) {
          clearTimeout(session.longPressTimer);
          session.longPressTimer = null;
        }
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", finish);
        document.removeEventListener("pointercancel", finish);
        document.documentElement.removeEventListener("mouseleave", onLeave);

        if (session.osHandedOff) {
          suppressClickRef.current = true;
          pointerSessionRef.current = null;
          return;
        }

        if (session.active) {
          suppressClickRef.current = true;
          const movableEntries = fileTreeDragEntries(session.payload).filter((entry) =>
            canDragFileTreeEntry(entry.path, entry.kind),
          );
          if (movableEntries.length === 0) {
            endPointerDrag();
            return;
          }
          const payload = {
            ...session.payload,
            path: movableEntries[0]!.path,
            kind: movableEntries[0]!.kind,
            entries: movableEntries,
          };
          const intent = resolveFileTreeDropIntent(ev.clientX, ev.clientY, payload);
          if (intent.type === "openTab") {
            const openable = fileTreeDragEntries(payload).filter(
              (entry) => entry.kind === "file" && isOpenableVaultFile(entry.path),
            );
            for (const entry of openable) {
              const leafId = openVaultEntry(entry.path, { pane: intent.pane });
              if (
                leafId &&
                workspaceStore.getState().panes[intent.pane].leaves.some((leaf) => leaf.id === leafId)
              ) {
                workspaceStore.reorderLeaf(leafId, intent.insertBeforeId);
              }
            }
            endPointerDrag();
          } else {
            endPointerDrag();
            if (intent.type === "reorder") {
              performReorder(payload, intent);
            } else if (intent.type === "moveInto") {
              void performMove(payload, intent.targetDir, null);
            } else if (intent.type === "moveBefore") {
              void performMove(payload, intent.targetDir, intent.insertBeforePath);
            } else if (intent.type === "pin") {
              const pinnable = fileTreeDragEntries(payload).filter(
                (entry) => entry.kind === "file" && isPinnableVaultFile(entry.path),
              );
              for (let i = pinnable.length - 1; i >= 0; i--) {
                useAppStore.getState().pinFilePathToTop(pinnable[i]!.path);
              }
            } else if (intent.type === "openSplit") {
              const splitPath =
                fileTreeDragEntries(payload).find(
                  (entry) => entry.kind === "file" && isOpenableVaultFile(entry.path),
                )?.path ?? payload.path;
              const leafId = openVaultEntry(splitPath);
              if (leafId && workspaceStore.splitWithLeaf(leafId)) {
                syncOutlineDefaultsForSplit(true);
              }
            }
          }
        } else {
          pointerSessionRef.current = null;
        }
      };

      const onMove = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        session.lastClientX = ev.clientX;
        session.lastClientY = ev.clientY;
        if (!session.active && pointerDragMovedEnough(session, ev.clientX, ev.clientY)) {
          if (session.longPressTimer) {
            clearTimeout(session.longPressTimer);
            session.longPressTimer = null;
          }
          beginPointerDrag(session, ev.clientX, ev.clientY);
        }
        if (session.active) {
          ev.preventDefault();
          if (pointerLeftApp(ev.clientX, ev.clientY)) {
            handOff();
            return;
          }
          moveFileTreeDragGhost(ev.clientX, ev.clientY);
          updateDropTargetAt(ev.clientX, ev.clientY, session.payload);
        }
      };

      const handOff = () => {
        if (pointerSessionRef.current !== session || !session.active || session.osHandedOff) return;
        session.osHandedOff = true;
        if (session.longPressTimer) {
          clearTimeout(session.longPressTimer);
          session.longPressTimer = null;
        }
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", finish);
        document.removeEventListener("pointercancel", finish);
        document.documentElement.removeEventListener("mouseleave", onLeave);
        suppressClickRef.current = true;
        const paths = fileTreeDragEntries(session.payload).map((entry) => entry.path);
        endPointerDrag();
        startOsFileDrag(paths);
      };

      const onLeave = (ev: globalThis.MouseEvent) => {
        if (ev.relatedTarget) return;
        handOff();
      };

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", finish);
      document.addEventListener("pointercancel", finish);
      document.documentElement.addEventListener("mouseleave", onLeave);
    },
    [beginPointerDrag, endPointerDrag, performMove, performReorder, syncOutlineDefaultsForSplit, updateDropTargetAt],
  );

  const contextMenuPath =
    contextMenu && contextMenu.target.kind !== "root" ? contextMenu.target.path : null;

  const isSelected = useCallback((path: string) => fileTreeSelection.isSelected(path), []);
  const isCut = useCallback((path: string) => fileTreeClipboard.isCut(path), [cutRevision]);
  const hasSelection = useCallback(() => fileTreeSelection.hasSelection(), []);
  const selectExclusive = useCallback(
    (path: string, kind: FileTreeSelectionKind) => {
      fileTreeSelection.selectExclusive(path, kind);
      const openPath = workspaceStore.getActivePath();
      // Clicking a folder/other row leaves the editor tab alone — keep the open
      // file out of later Ctrl/Shift multi-select until the user picks it again.
      if (openPath && openPath !== path && !fileTreeSelection.isSelected(openPath)) {
        fileTreeSelection.suppressRevealFocusFor(openPath);
      }
    },
    [],
  );
  const selectExclusiveOrClear = useCallback(
    (path: string, kind: FileTreeSelectionKind) => {
      const cleared = fileTreeSelection.selectExclusiveOrClear(path, kind);
      if (cleared) return true;
      const openPath = workspaceStore.getActivePath();
      if (openPath && openPath !== path && !fileTreeSelection.isSelected(openPath)) {
        fileTreeSelection.suppressRevealFocusFor(openPath);
      }
      return false;
    },
    [],
  );
  const toggleSelect = useCallback(
    (path: string, kind: FileTreeSelectionKind) => fileTreeSelection.togglePath(path, kind),
    [],
  );

  useEffect(() => {
    const root = treeRootRef.current;
    if (!root) return;
    // Selection highlight comes only from `.active` (actual tree selection).
    // Do not paint the editor's open file during multi-select — clicking folders
    // does not change tabs, and a locate highlight looks like the open file was
    // pulled into the selection.
    for (const el of root.querySelectorAll(".chestnut-file-tree-item.is-workspace-active")) {
      el.classList.remove("is-workspace-active");
    }
  }, [activePath, selectionRevision, treeVersion, revealGeneration]);

  // Tab switch / active note change: expand parents and scroll the file into view.
  useEffect(() => {
    if (!activePath) return;
    if (fileTreeSelection.shouldSuppressRevealFocus(activePath)) return;
    fileTreeSelection.clearRevealFocusSuppress();
    void revealFileInTreeWhenReady(activePath);
  }, [activePath]);

  const ctxValue = useMemo<FileTreeContextValue>(
    () => ({
      selectionRevision,
      contextMenuPath,
      renamingPath,
      dragging,
      dropTarget,
      dropBeforePath,
      dropAfterPath,
      consumeClickAfterDrag,
      isSelected,
      isCut,
      hasSelection,
      selectExclusive,
      selectExclusiveOrClear,
      toggleSelect,
      selectRangeTo,
      focusTree,
      startRename,
      openContextMenu,
      commitRename,
      handlePointerDown,
    }),
    [
      selectionRevision,
      contextMenuPath,
      renamingPath,
      dragging,
      dropTarget,
      dropBeforePath,
      dropAfterPath,
      consumeClickAfterDrag,
      isSelected,
      isCut,
      hasSelection,
      selectExclusive,
      selectExclusiveOrClear,
      toggleSelect,
      selectRangeTo,
      focusTree,
      startRename,
      openContextMenu,
      commitRename,
      handlePointerDown,
    ],
  );

  return (
    <>
      <div className="chestnut-file-tree-shell">
        <FileTreePinnedBar />
        <div
          className="chestnut-file-tree-scroll"
          onClick={(e) => {
            const el = e.target as HTMLElement | null;
            // Rows handle their own selection; only empty padding / gutter clears focus.
            if (el?.closest(".chestnut-file-tree-item")) return;
            fileTreeSelection.clearFocus();
          }}
          onContextMenu={(e) => {
            const el = e.target as HTMLElement | null;
            // Item / folder rows handle their own menus and stop propagation.
            if (el?.closest(".chestnut-file-tree-item")) return;
            e.preventDefault();
            openContextMenu(e, { kind: "root", path: "" });
          }}
        >
          <FileTreeContext.Provider value={ctxValue}>
            <div
              ref={treeRootRef}
              className={`chestnut-file-tree${dropTarget === "" ? " chestnut-file-tree--drop-root" : ""}`}
              tabIndex={0}
              {...{ "data-file-tree-drop": "" }}
            >
              <FileTreeNode />
            </div>
          </FileTreeContext.Provider>
        </div>
      </div>
      {contextMenu && (
        <ContextMenuFrame
          x={contextMenu.x}
          y={contextMenu.y}
        >
          <FileTreeContextMenu
            target={contextMenu.target}
            onClose={() => setContextMenu(null)}
            onRename={startRename}
          />
        </ContextMenuFrame>
      )}
    </>
  );
}
