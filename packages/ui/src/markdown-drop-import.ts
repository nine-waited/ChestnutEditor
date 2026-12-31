import { useEffect } from "react";
import { isMarkdown, isZip } from "@chestnut/core";
import {
  isTauri,
  listDirectory,
  listenOsFileDrag,
  type OsDragEvent,
  type OsDragPosition,
} from "@chestnut/storage-adapters";
import { FILE_DROP_OVERLAY_IDLE, useFileDropOverlayStore } from "./file-drop-overlay-store.js";
import { importDirForTreeRow, osDragClientPoint } from "./file-drop-target.js";
import { isImportableExcel } from "./import-folder-plan.js";
import { FILE_TREE_KIND_ATTR, FILE_TREE_PATH_ATTR } from "./file-tree-pointer-dnd.js";
import { resolveNewItemParentDir } from "./file-tree-selection.js";
import { getT } from "./i18n/index.js";
import { importAndOpenSources, importFailedStatusKey } from "./markdown-bundle-import.js";
import { useAppStore } from "./store.js";

export type ExplorerFileDrop =
  | { kind: "import"; markdown: string[]; zip: string[]; excel: string[]; folders: string[] }
  | { kind: "reject" }
  | { kind: "empty" };

/** @deprecated Use ExplorerFileDrop */
export type ExplorerMarkdownDrop = ExplorerFileDrop;

/** OS file-manager drops: Markdown notes, exported ZIP archives and folders. */
export function classifyExplorerFileDrop(
  paths: string[],
  directories: ReadonlySet<string> = new Set(),
): ExplorerFileDrop {
  const cleaned = paths.map((path) => path.trim()).filter(Boolean);
  if (cleaned.length === 0) return { kind: "empty" };
  const markdown: string[] = [];
  const zip: string[] = [];
  const excel: string[] = [];
  const folders: string[] = [];
  for (const path of cleaned) {
    if (directories.has(path)) folders.push(path);
    else if (isMarkdown(path)) markdown.push(path);
    else if (isZip(path)) zip.push(path);
    else if (isImportableExcel(path)) excel.push(path);
    else return { kind: "reject" };
  }
  return { kind: "import", markdown, zip, excel, folders };
}

async function isExternalDirectory(path: string): Promise<boolean> {
  try {
    await listDirectory(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveDroppedDirectories(paths: string[]): Promise<Set<string>> {
  const candidates = paths
    .map((path) => path.trim())
    .filter((path) => path && !isMarkdown(path) && !isZip(path) && !isImportableExcel(path));
  const checks = await Promise.all(candidates.map(async (path) => [path, await isExternalDirectory(path)] as const));
  return new Set(checks.filter(([, isDir]) => isDir).map(([path]) => path));
}

export function pathFromDroppedUri(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")) return trimmed;
  if (!/^file:/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "file:") return null;
    let path = decodeURIComponent(url.pathname);
    if (/^\/[a-zA-Z]:/.test(path)) path = path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

export function droppedPathsFromDataTransfer(data: DataTransfer | null): string[] {
  if (!data) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const add = (path: string | null | undefined) => {
    const trimmed = path?.trim();
    if (!trimmed) return;
    const key = trimmed.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    paths.push(trimmed);
  };

  for (const file of data.files) {
    add((file as File & { path?: string }).path);
  }
  const uriList = data.getData("text/uri-list") || data.getData("text/plain");
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) add(pathFromDroppedUri(line));
  }
  return paths;
}

let lastDropKey = "";
let lastDropAt = 0;
let importInFlight = false;

function dropPathsKey(paths: string[]): string {
  return paths
    .map((path) => path.trim().replace(/\\/g, "/").toLowerCase())
    .filter(Boolean)
    .sort()
    .join("|");
}

function shouldHandleDrop(paths: string[]): boolean {
  const key = dropPathsKey(paths);
  const now = Date.now();
  if (key === lastDropKey && now - lastDropAt < 800) return false;
  lastDropKey = key;
  lastDropAt = now;
  return true;
}

interface DropContext {
  destDir: string;
  directories: Promise<Set<string>>;
}

export async function handleExplorerMarkdownDrop(paths: string[], context?: DropContext): Promise<void> {
  if (!shouldHandleDrop(paths) || importInFlight) return;
  const directories = await (context?.directories ?? resolveDroppedDirectories(paths));
  const classified = classifyExplorerFileDrop(paths, directories);
  const t = getT();
  const setStatusText = useAppStore.getState().setStatusText;

  if (classified.kind === "empty") return;
  if (classified.kind === "reject") {
    setStatusText(t("status.importMarkdownDropOnlyMd"));
    return;
  }
  if (!useAppStore.getState().vaultMounted) {
    setStatusText(t("status.importMarkdownDropNeedsVault"));
    return;
  }

  const sources = {
    markdown: classified.markdown,
    zip: classified.zip,
    excel: classified.excel,
    folders: classified.folders,
  };
  importInFlight = true;
  try {
    await importAndOpenSources(sources, context?.destDir);
  } catch (err) {
    console.error("[Chestnut] drop-import failed:", err);
    setStatusText(t(importFailedStatusKey(sources, err)));
  } finally {
    importInFlight = false;
  }
}

function fileNameOf(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path;
}

function resolveDropTargetAt(position: OsDragPosition | null): { dir: string; highlight: string | null } {
  const fallback = { dir: resolveNewItemParentDir(), highlight: null };
  if (!position || typeof document === "undefined") return fallback;
  const { x, y } = osDragClientPoint(position, window.devicePixelRatio);
  const el = document.elementFromPoint(x, y);
  if (!el?.closest(".chestnut-file-tree-scroll")) return fallback;
  const row = el.closest<HTMLElement>(`[${FILE_TREE_PATH_ATTR}]`);
  const path = row?.getAttribute(FILE_TREE_PATH_ATTR);
  const kind = row?.getAttribute(FILE_TREE_KIND_ATTR);
  if (!path || (kind !== "file" && kind !== "directory")) return { dir: "", highlight: "" };
  const dir = importDirForTreeRow(path, kind);
  return { dir, highlight: dir };
}

interface DragSession {
  key: string;
  directories: Promise<Set<string>>;
  destDir: string;
}

const DRAG_IDLE_TIMEOUT_MS = 10_000;

let dragSession: DragSession | null = null;
let dragIdleTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPosition: OsDragPosition | null = null;
let positionFrame = 0;

function armDragIdleTimer(): void {
  if (dragIdleTimer) clearTimeout(dragIdleTimer);
  dragIdleTimer = setTimeout(endDragSession, DRAG_IDLE_TIMEOUT_MS);
}

function endDragSession(): void {
  dragSession = null;
  pendingPosition = null;
  if (dragIdleTimer) clearTimeout(dragIdleTimer);
  dragIdleTimer = null;
  if (positionFrame) cancelAnimationFrame(positionFrame);
  positionFrame = 0;
  useFileDropOverlayStore.setState({ ...FILE_DROP_OVERLAY_IDLE });
}

function applyDragPosition(position: OsDragPosition | null): void {
  if (!dragSession) return;
  const target = resolveDropTargetAt(position);
  dragSession.destDir = target.dir;
  const state = useFileDropOverlayStore.getState();
  if (state.targetDir !== target.dir || state.highlight !== target.highlight) {
    useFileDropOverlayStore.setState({ targetDir: target.dir, highlight: target.highlight });
  }
}

function scheduleDragPosition(position: OsDragPosition | null): void {
  pendingPosition = position;
  if (positionFrame) return;
  positionFrame = requestAnimationFrame(() => {
    positionFrame = 0;
    applyDragPosition(pendingPosition);
  });
}

function beginDragSession(paths: string[], position: OsDragPosition | null): void {
  const cleaned = paths.map((path) => path.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  const directories = resolveDroppedDirectories(cleaned);
  const session: DragSession = { key: dropPathsKey(cleaned), directories, destDir: "" };
  dragSession = session;
  armDragIdleTimer();

  const markdown = cleaned.filter((path) => isMarkdown(path)).length;
  const zip = cleaned.filter((path) => isZip(path)).length;
  const excel = cleaned.filter((path) => isImportableExcel(path)).length;
  const unknown = cleaned.length - markdown - zip - excel;
  const vaultMounted = useAppStore.getState().vaultMounted;
  useFileDropOverlayStore.setState({
    ...FILE_DROP_OVERLAY_IDLE,
    active: true,
    verdict: !vaultMounted ? "novault" : unknown > 0 ? "checking" : "accept",
    counts: { markdown, zip, excel, folders: 0 },
  });
  applyDragPosition(position);
  if (!vaultMounted || unknown === 0) return;

  void directories.then((dirs) => {
    if (dragSession !== session) return;
    const classified = classifyExplorerFileDrop(cleaned, dirs);
    if (classified.kind === "import") {
      useFileDropOverlayStore.setState({
        verdict: "accept",
        counts: { markdown, zip, excel, folders: classified.folders.length },
      });
    } else {
      const rejected = cleaned.find(
        (path) => !dirs.has(path) && !isMarkdown(path) && !isZip(path) && !isImportableExcel(path),
      );
      useFileDropOverlayStore.setState({ verdict: "reject", rejectName: rejected ? fileNameOf(rejected) : "" });
    }
  });
}

function handleOsDragEvent(event: OsDragEvent): void {
  switch (event.type) {
    case "enter":
      beginDragSession(event.paths, event.position);
      return;
    case "over":
      if (!dragSession) return;
      armDragIdleTimer();
      scheduleDragPosition(event.position);
      return;
    case "leave":
      endDragSession();
      return;
    case "drop": {
      const session = dragSession;
      if (session && event.position) {
        applyDragPosition(event.position);
      }
      endDragSession();
      const context =
        session && session.key === dropPathsKey(event.paths)
          ? { destDir: session.destDir, directories: session.directories }
          : undefined;
      void handleExplorerMarkdownDrop(event.paths, context);
      return;
    }
  }
}

export function useMarkdownFileDropImport(): void {
  useEffect(() => {
    if (!isTauri()) return;

    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };

    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      const paths = droppedPathsFromDataTransfer(event.dataTransfer);
      if (paths.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void handleExplorerMarkdownDrop(paths);
    };

    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop, true);

    window.addEventListener("blur", endDragSession);

    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listenOsFileDrag(handleOsDragEvent)
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.error("[Chestnut] listen file drop failed:", err);
      });

    return () => {
      cancelled = true;
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop, true);
      window.removeEventListener("blur", endDragSession);
      endDragSession();
      unlisten?.();
    };
  }, []);
}
