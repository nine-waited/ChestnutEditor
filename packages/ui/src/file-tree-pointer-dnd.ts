import {
  isExportTargetFolder,
  isNotePicFolder,
  notePicDirPath,
  normalizePath,
  type PaneId,
} from "@chestnut/core";
import {
  canDropFileTreePayload,
  fileTreeDragEntries,
  isFileTreeDragSourcePath,
  type FileTreeDragKind,
  type FileTreeDragPayload,
} from "./file-tree-move.js";
import { parentDirOfFileTreePath } from "./file-tree-order.js";
import { isPinnableVaultFile } from "./file-tree-pinned.js";
import {
  findDropTabPaneId,
  isInSplitDropZone,
} from "./tab-drop-zone.js";
import {
  findTabInsertBeforeFromLayout,
  rememberTabDropLayout,
} from "./tab-reorder-motion.js";
import { isOpenableVaultFile } from "./vault-entry-open.js";
import { workspaceStore } from "./store.js";

export const FILE_TREE_DROP_ATTR = "data-file-tree-drop";
export const FILE_TREE_PARENT_ATTR = "data-file-tree-parent";
export const FILE_TREE_PATH_ATTR = "data-file-tree-path";
export const FILE_TREE_KIND_ATTR = "data-file-tree-kind";
export const FILE_TREE_PIN_DROP_ATTR = "data-file-tree-pin-drop";
export const FILE_TREE_ROOT_SELECTOR = ".chestnut-file-tree";
export const FILE_TREE_PIN_DROP_SELECTOR = `[${FILE_TREE_PIN_DROP_ATTR}]`;

export const FILE_TREE_DRAG_MOVE_PX = 6;
export const FILE_TREE_DRAG_LONG_PRESS_MS = 450;

export type FileTreeDropIntent =
  | {
      type: "reorder";
      parentDir: string;
      insertBeforePath: string | null;
      highlightBeforePath: string | null;
      highlightAfterPath: string | null;
    }
  | {
      type: "moveInto";
      targetDir: string;
      insertBeforePath: null;
      highlightBeforePath: null;
      highlightAfterPath: null;
    }
  | {
      type: "moveBefore";
      targetDir: string;
      insertBeforePath: string | null;
      highlightBeforePath: string | null;
      highlightAfterPath: string | null;
    }
  | { type: "pin" }
  | { type: "openTab"; pane: PaneId; insertBeforeId: string | null; excludeLeafId: string | null; path: string }
  | { type: "openSplit" }
  | { type: "invalid" };

/** Resolve folder drop target under the pointer; `""` = vault root, `null` = no valid target. */
export function findDropFolderAt(clientX: number, clientY: number): string | null {
  const elements = document.elementsFromPoint(clientX, clientY);

  for (const el of elements) {
    const folderItem = el.closest(`.chestnut-file-tree-dir[${FILE_TREE_DROP_ATTR}]`);
    if (folderItem instanceof HTMLElement) {
      return folderItem.getAttribute(FILE_TREE_DROP_ATTR) ?? "";
    }
  }

  for (const el of elements) {
    const fileItem = el.closest(`.chestnut-file-tree-file[${FILE_TREE_PARENT_ATTR}]`);
    if (fileItem instanceof HTMLElement) {
      return fileItem.getAttribute(FILE_TREE_PARENT_ATTR) ?? "";
    }
  }

  const root = document.querySelector(FILE_TREE_ROOT_SELECTOR);
  const top = document.elementFromPoint(clientX, clientY);
  if (root instanceof HTMLElement && top && root.contains(top)) {
    return "";
  }

  return "";
}

function findOpenLeafIdInPane(paneId: PaneId, path: string): string | null {
  const leaf = workspaceStore.getState().panes[paneId].leaves.find((item) => item.path === path);
  return leaf?.id ?? null;
}

function findRowAtPoint(clientX: number, clientY: number): HTMLElement | null {
  const elements = document.elementsFromPoint(clientX, clientY);
  for (const el of elements) {
    const row = el.closest(`[${FILE_TREE_PATH_ATTR}]`);
    if (row instanceof HTMLElement && row.getAttribute(FILE_TREE_PATH_ATTR)) {
      return row;
    }
  }
  return null;
}

function isTopHalf(clientY: number, el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  return clientY < rect.top + rect.height / 2;
}

/** Top/bottom 25% of a folder row = sibling insert; the middle band = move into. */
export const FOLDER_ROW_EDGE_RATIO = 0.25;

export type FolderRowDropZone = "before" | "into" | "after";

export function resolveFolderRowDropZone(
  clientY: number,
  rowTop: number,
  rowHeight: number,
): FolderRowDropZone {
  if (rowHeight <= 0) return "into";
  const y = clientY - rowTop;
  if (y < rowHeight * FOLDER_ROW_EDGE_RATIO) return "before";
  if (y > rowHeight * (1 - FOLDER_ROW_EDGE_RATIO)) return "after";
  return "into";
}

function folderRowDropZone(clientY: number, el: HTMLElement): FolderRowDropZone {
  const rect = el.getBoundingClientRect();
  return resolveFolderRowDropZone(clientY, rect.top, rect.height);
}

function siblingParentOfRow(row: HTMLElement, kind: FileTreeDragKind, path: string): string {
  if (kind === "file") {
    return normalizePath(row.getAttribute(FILE_TREE_PARENT_ATTR) ?? parentDirOfFileTreePath(path));
  }
  return parentDirOfFileTreePath(path);
}

function siblingPathsOfParent(parentDir: string): string[] {
  const parent = normalizePath(parentDir);
  const paths: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(`[${FILE_TREE_PATH_ATTR}]`)) {
    const path = el.getAttribute(FILE_TREE_PATH_ATTR);
    const kindAttr = el.getAttribute(FILE_TREE_KIND_ATTR);
    if (!path || (kindAttr !== "file" && kindAttr !== "directory")) continue;
    if (siblingParentOfRow(el, kindAttr, path) !== parent) continue;
    paths.push(normalizePath(path));
  }
  return paths;
}

function nextSiblingPathAfter(parentDir: string, afterPath: string, skip: Set<string>): string | null {
  const paths = siblingPathsOfParent(parentDir);
  const start = paths.indexOf(normalizePath(afterPath));
  if (start < 0) return null;
  for (let i = start + 1; i < paths.length; i++) {
    const path = paths[i]!;
    if (!skip.has(path)) return path;
  }
  return null;
}

function isFolderZoneEntry(path: string, kind: FileTreeDragKind): boolean {
  return kind === "directory" && !isNotePicFolder(path) && !isExportTargetFolder(path);
}

/** Last folder-zone row and first file-zone row among siblings, ignoring `skip`. */
function zoneBoundaryOfParent(
  parentDir: string,
  skip: Set<string>,
): { lastFolder: string | null; firstFile: string | null } {
  const parent = normalizePath(parentDir);
  let lastFolder: string | null = null;
  let firstFile: string | null = null;
  for (const el of document.querySelectorAll<HTMLElement>(`[${FILE_TREE_PATH_ATTR}]`)) {
    const rawPath = el.getAttribute(FILE_TREE_PATH_ATTR);
    const kindAttr = el.getAttribute(FILE_TREE_KIND_ATTR);
    if (!rawPath || (kindAttr !== "file" && kindAttr !== "directory")) continue;
    if (siblingParentOfRow(el, kindAttr, rawPath) !== parent) continue;
    const path = normalizePath(rawPath);
    if (skip.has(path) || isExportTargetFolder(path)) continue;
    if (isFolderZoneEntry(path, kindAttr)) lastFolder = path;
    else if (firstFile === null) firstFile = path;
  }
  return { lastFolder, firstFile };
}

/**
 * Folders stay above files: a file dropped among folders lands first in the file zone,
 * a folder dropped among files lands last in the folder zone.
 */
function snapDropIntentToZones(
  intent: FileTreeDropIntent,
  payload: FileTreeDragPayload,
  targetPath: string,
  targetKind: FileTreeDragKind,
  skip: Set<string>,
): FileTreeDropIntent {
  if (intent.type !== "reorder" && intent.type !== "moveBefore") return intent;
  const payloadIsFolder = isFolderZoneEntry(normalizePath(payload.path), payload.kind);
  const targetIsFolder = isFolderZoneEntry(targetPath, targetKind);
  if (payloadIsFolder === targetIsFolder) return intent;

  const parent = intent.type === "reorder" ? intent.parentDir : intent.targetDir;
  const { lastFolder, firstFile } = zoneBoundaryOfParent(parent, skip);
  const highlight = payloadIsFolder
    ? lastFolder
      ? { highlightBeforePath: null, highlightAfterPath: lastFolder }
      : { highlightBeforePath: firstFile, highlightAfterPath: null }
    : firstFile
      ? { highlightBeforePath: firstFile, highlightAfterPath: null }
      : { highlightBeforePath: null, highlightAfterPath: lastFolder };
  return { ...intent, insertBeforePath: firstFile, ...highlight };
}

/** `_pic` sits after its note, so "after this note" is the gap below the pair. */
function pairTailPath(parentDir: string, path: string, kind: FileTreeDragKind): string {
  const normalized = normalizePath(path);
  if (kind === "directory" && isNotePicFolder(normalized)) return normalized;
  if (kind !== "file") return normalized;
  const pic = normalizePath(notePicDirPath(normalized));
  const siblings = siblingPathsOfParent(parentDir);
  const idx = siblings.indexOf(normalized);
  if (idx >= 0 && siblings[idx + 1] === pic) return pic;
  return normalized;
}

/**
 * Resolve drop intent for file-tree pointer DnD:
 * - pinned area + pinnable file → logical pin to top
 * - drop on a file row → sibling insert before/after, snapped so folders stay above files
 * - `_pic` folder → sibling insert after the note+_pic pair (not move-into)
 * - folder row top/bottom edges → sibling insert above/below
 * - folder row center → FS move into that folder
 */
export function resolveFileTreeDropIntent(
  clientX: number,
  clientY: number,
  payload: FileTreeDragPayload,
): FileTreeDropIntent {
  const entries = fileTreeDragEntries(payload);
  const source = normalizePath(payload.path);
  const sourceParent = parentDirOfFileTreePath(source);
  const pinnable = entries.some(
    (entry) => entry.kind === "file" && isPinnableVaultFile(entry.path),
  );
  const openable =
    entries.find((entry) => entry.kind === "file" && isOpenableVaultFile(entry.path)) ?? null;

  // Prefer pinning when hovering the pinned area with a Markdown/Excalidraw file.
  if (pinnable) {
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const el of elements) {
      if (el instanceof Element && el.closest(FILE_TREE_PIN_DROP_SELECTOR)) {
        return { type: "pin" };
      }
    }
  }

  // Openable files can be dropped on the tab bar (insert among tabs) or the right-edge split zone.
  if (openable) {
    const tabPane = findDropTabPaneId(clientX, clientY);
    if (tabPane) {
      const excludeLeafId = findOpenLeafIdInPane(tabPane, openable.path);
      const strip = document.querySelector(`.chestnut-tabs[data-pane="${tabPane}"]`);
      const layout = rememberTabDropLayout(
        tabPane,
        strip instanceof HTMLElement ? strip : null,
      );
      const reorder =
        strip instanceof HTMLElement
          ? findTabInsertBeforeFromLayout(clientX, strip, layout, excludeLeafId ?? "")
          : { insertBeforeId: null };
      return {
        type: "openTab",
        pane: tabPane,
        insertBeforeId: reorder.insertBeforeId,
        excludeLeafId,
        path: openable.path,
      };
    }
    if (entries.length === 1 && !workspaceStore.isSplit() && isInSplitDropZone(clientX, clientY)) {
      return { type: "openSplit" };
    }
  }

  const row = findRowAtPoint(clientX, clientY);
  if (row) {
    const targetPath = normalizePath(row.getAttribute(FILE_TREE_PATH_ATTR) ?? "");
    const targetKindAttr = row.getAttribute(FILE_TREE_KIND_ATTR);
    const targetKind: FileTreeDragKind | null =
      targetKindAttr === "file" || targetKindAttr === "directory" ? targetKindAttr : null;

    if (targetPath && targetKind) {
      if (isFileTreeDragSourcePath(payload, targetPath)) return { type: "invalid" };
      const skip = new Set(entries.map((entry) => normalizePath(entry.path)));
      const intent = resolveRowDropIntent(
        row,
        clientY,
        payload,
        sourceParent,
        targetPath,
        targetKind,
        skip,
      );
      return snapDropIntentToZones(intent, payload, targetPath, targetKind, skip);
    }
  }

  // Empty area / root: move into vault root when parent differs.
  const root = document.querySelector(FILE_TREE_ROOT_SELECTOR);
  const topEl = document.elementFromPoint(clientX, clientY);
  if (root instanceof HTMLElement && topEl && root.contains(topEl)) {
    if (!canDropFileTreePayload(payload, "")) return { type: "invalid" };
    return {
      type: "moveInto",
      targetDir: "",
      insertBeforePath: null,
      highlightBeforePath: null,
      highlightAfterPath: null,
    };
  }

  return { type: "invalid" };
}

function resolveRowDropIntent(
  row: HTMLElement,
  clientY: number,
  payload: FileTreeDragPayload,
  sourceParent: string,
  targetPath: string,
  targetKind: FileTreeDragKind,
  skip: Set<string>,
): FileTreeDropIntent {
  const top = isTopHalf(clientY, row);
  const targetSiblingParent = siblingParentOfRow(row, targetKind, targetPath);

  // File rows are sibling gaps only: folders can sit above/below files.
  if (targetKind === "file") {
    const afterPath = pairTailPath(targetSiblingParent, targetPath, targetKind);
    if (targetSiblingParent === sourceParent) {
      return top
        ? {
            type: "reorder",
            parentDir: sourceParent,
            insertBeforePath: targetPath,
            highlightBeforePath: targetPath,
            highlightAfterPath: null,
          }
        : {
            type: "reorder",
            parentDir: sourceParent,
            insertBeforePath: null,
            highlightBeforePath: null,
            highlightAfterPath: afterPath,
          };
    }
    if (!canDropFileTreePayload(payload, targetSiblingParent)) {
      return { type: "invalid" };
    }
    if (top) {
      return {
        type: "moveBefore",
        targetDir: targetSiblingParent,
        insertBeforePath: targetPath,
        highlightBeforePath: targetPath,
        highlightAfterPath: null,
      };
    }
    return {
      type: "moveBefore",
      targetDir: targetSiblingParent,
      insertBeforePath: nextSiblingPathAfter(targetSiblingParent, afterPath, skip),
      highlightBeforePath: null,
      highlightAfterPath: afterPath,
    };
  }

  // `_pic` folders are not drop-into targets; they stay glued after their note.
  if (isNotePicFolder(targetPath)) {
    if (targetSiblingParent === sourceParent) {
      return {
        type: "reorder",
        parentDir: sourceParent,
        insertBeforePath: null,
        highlightBeforePath: null,
        highlightAfterPath: targetPath,
      };
    }
    if (!canDropFileTreePayload(payload, targetSiblingParent)) {
      return { type: "invalid" };
    }
    return {
      type: "moveBefore",
      targetDir: targetSiblingParent,
      insertBeforePath: nextSiblingPathAfter(targetSiblingParent, targetPath, skip),
      highlightBeforePath: null,
      highlightAfterPath: targetPath,
    };
  }

  // Folder row: top/bottom edges insert as a sibling; the center moves into the folder.
  const zone = folderRowDropZone(clientY, row);
  if (zone === "into") {
    if (!canDropFileTreePayload(payload, targetPath)) {
      return { type: "invalid" };
    }
    return {
      type: "moveInto",
      targetDir: targetPath,
      insertBeforePath: null,
      highlightBeforePath: null,
      highlightAfterPath: null,
    };
  }
  if (targetSiblingParent === sourceParent) {
    return zone === "before"
      ? {
          type: "reorder",
          parentDir: sourceParent,
          insertBeforePath: targetPath,
          highlightBeforePath: targetPath,
          highlightAfterPath: null,
        }
      : {
          type: "reorder",
          parentDir: sourceParent,
          insertBeforePath: null,
          highlightBeforePath: null,
          highlightAfterPath: targetPath,
        };
  }
  if (!canDropFileTreePayload(payload, targetSiblingParent)) {
    return { type: "invalid" };
  }
  if (zone === "before") {
    return {
      type: "moveBefore",
      targetDir: targetSiblingParent,
      insertBeforePath: targetPath,
      highlightBeforePath: targetPath,
      highlightAfterPath: null,
    };
  }
  return {
    type: "moveBefore",
    targetDir: targetSiblingParent,
    insertBeforePath: nextSiblingPathAfter(targetSiblingParent, targetPath, skip),
    highlightBeforePath: null,
    highlightAfterPath: targetPath,
  };
}

/**
 * Convert "insert after path" reorder intents into insertBeforePath using sibling display order.
 */
export function normalizeReorderInsertBefore(
  intent: Extract<FileTreeDropIntent, { type: "reorder" }>,
  displayPaths: string[],
  sourcePath: string | string[],
): string | null {
  const skip = new Set(typeof sourcePath === "string" ? [sourcePath] : sourcePath);
  if (intent.highlightBeforePath) {
    if (!skip.has(intent.highlightBeforePath)) return intent.highlightBeforePath;
    const start = displayPaths.indexOf(intent.highlightBeforePath);
    if (start < 0) return null;
    for (let i = start + 1; i < displayPaths.length; i++) {
      if (!skip.has(displayPaths[i]!)) return displayPaths[i]!;
    }
    return null;
  }
  if (intent.highlightAfterPath) {
    const after = intent.highlightAfterPath;
    const idx = displayPaths.indexOf(after);
    if (idx < 0) return null;
    for (let i = idx + 1; i < displayPaths.length; i++) {
      if (!skip.has(displayPaths[i]!)) return displayPaths[i]!;
    }
    return null;
  }
  return intent.insertBeforePath;
}

export interface FileTreePointerDragSession {
  payload: FileTreeDragPayload;
  pointerId: number;
  startX: number;
  startY: number;
  lastClientX: number;
  lastClientY: number;
  sourceElement: HTMLElement;
  active: boolean;
  longPressTimer: ReturnType<typeof setTimeout> | null;
  didDrag: boolean;
  /** Set when the drag was handed to the OS; the later pointerup must not drop inside the app. */
  osHandedOff: boolean;
}

export function createPointerDragSession(
  payload: FileTreeDragPayload,
  pointerId: number,
  clientX: number,
  clientY: number,
  sourceElement: HTMLElement,
): FileTreePointerDragSession {
  return {
    payload,
    pointerId,
    startX: clientX,
    startY: clientY,
    lastClientX: clientX,
    lastClientY: clientY,
    sourceElement,
    active: false,
    longPressTimer: null,
    didDrag: false,
    osHandedOff: false,
  };
}

export function pointerDragMovedEnough(
  session: FileTreePointerDragSession,
  clientX: number,
  clientY: number,
): boolean {
  const dx = clientX - session.startX;
  const dy = clientY - session.startY;
  return Math.hypot(dx, dy) >= FILE_TREE_DRAG_MOVE_PX;
}
