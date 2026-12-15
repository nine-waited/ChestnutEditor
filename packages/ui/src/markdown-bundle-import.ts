import {
  extractMarkdownImageRefs,
  fileBaseName,
  isMarkdown,
  isZip,
  joinPath,
  notePicDirPath,
  rewriteBundleImagesForNote,
  resolveImportableImageRef,
  notePicMarkdownPrefix,
} from "@chestnut/core";
import {
  externalPathExists,
  isTauri,
  listDirectory,
  pickFolder,
  pickMarkdownFiles,
  readExternalBinary,
  readExternalText,
} from "@chestnut/storage-adapters";
import { resolveNewItemParentDir, fileTreeSelection } from "./file-tree-selection.js";
import { revealFileInTreeWhenReady } from "./file-tree-expand-context.js";
import { getT } from "./i18n/index.js";
import { fetchMarkdownImageBytes } from "./markdown-remote-images.js";
import { useAppStore, vaultService, workspaceStore } from "./store.js";
import { useExportProgressStore, type ExportPhase } from "./export-progress.js";
import {
  createImportImageStats,
  importMarkdownNotesFromZipPath,
  type ImportImageStats,
} from "./markdown-zip-import.js";
import {
  countImportFolderFiles,
  joinAbsPath,
  scanImportFolder,
  type ImportFolderNode,
} from "./import-folder-plan.js";

export interface ImportSources {
  markdown: string[];
  zip: string[];
  folders: string[];
}

export class EmptyImportFolderError extends Error {
  constructor() {
    super("No markdown or zip file found in the selected folder");
    this.name = "EmptyImportFolderError";
  }
}

function absParentDir(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, "");
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return slash >= 0 ? trimmed.slice(0, slash) : trimmed;
}

function absFileName(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return normalized.split("/").pop() ?? path;
}

function uniqueDestImageName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }

  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let index = 2;
  while (used.has(`${stem}-${index}${ext}`)) index += 1;
  const next = `${stem}-${index}${ext}`;
  used.add(next);
  return next;
}

async function copyImportableImages(
  content: string,
  sourceDir: string,
  notePath: string,
  stats: ImportImageStats,
): Promise<string> {
  const picDir = notePicDirPath(notePath);
  const picPrefix = notePicMarkdownPrefix(notePath);
  const fileNameMap = new Map<string, string>();
  const usedNames = new Set<string>();
  const missing = new Set<string>();

  for (const ref of extractMarkdownImageRefs(content)) {
    if (fileNameMap.has(ref) || missing.has(ref)) continue;

    const importable = resolveImportableImageRef(ref);
    if (!importable) continue;

    let bytes: Uint8Array;
    let fileName: string;
    try {
      if (importable.kind === "remote") {
        bytes = await fetchMarkdownImageBytes(importable.url);
        fileName = importable.suggestedFileName;
      } else {
        const sourceAbs =
          importable.kind === "local-abs"
            ? importable.absPath
            : joinAbsPath(sourceDir, importable.relativePath);
        if (!(await externalPathExists(sourceAbs))) {
          missing.add(ref);
          continue;
        }
        bytes = await readExternalBinary(sourceAbs);
        fileName = importable.fileName;
      }
    } catch (err) {
      console.warn("[Chestnut] import: image unavailable, keeping link:", ref, err);
      missing.add(ref);
      continue;
    }

    const destName = uniqueDestImageName(fileName, usedNames);
    fileNameMap.set(ref, destName);
    await vaultService.writeBinary(joinPath(picDir, destName), bytes);
  }

  stats.missingImages += missing.size;
  return rewriteBundleImagesForNote(content, picPrefix, fileNameMap);
}

function openImportedNote(notePath: string, count: number, missingImages: number): void {
  useAppStore.getState().refreshTree();
  fileTreeSelection.setSelectedFilePath(notePath);
  void revealFileInTreeWhenReady(notePath);
  workspaceStore.openFile(notePath);
  const t = getT();
  const imported =
    count > 1
      ? t("status.importMarkdownSuccessMultiple", { count })
      : t("status.importMarkdownSuccess", { path: notePath });
  useAppStore
    .getState()
    .setStatusText(
      missingImages > 0
        ? `${imported} ${t("status.importImagesMissing", { count: missingImages })}`
        : imported,
    );
}

function importProgressLabel(paths: string[]): string {
  const names = paths.map((path) => path.replace(/\\/g, "/").split("/").pop() ?? path);
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function importSourcesWithProgress(
  sources: ImportSources,
  destDir: string,
  stats: ImportImageStats,
): Promise<string[]> {
  const { markdown, zip, folders } = sources;
  const all = [...folders, ...zip, ...markdown];
  if (all.length === 0) return [];

  const progress = useExportProgressStore.getState();
  progress.start({
    fileName: importProgressLabel(all),
    titleKey: "importFiles.title",
    phasePrefix: "importFiles",
  });

  try {
    progress.setProgress(4, "prepare");
    await yieldToUi();

    const folderNodes: ImportFolderNode[] = [];
    for (const folder of folders) {
      const node = await scanImportFolder(folder, listDirectory);
      if (node) folderNodes.push(node);
    }

    const total =
      zip.length +
      markdown.length +
      folderNodes.reduce((sum, node) => sum + countImportFolderFiles(node), 0);
    if (total === 0) throw new EmptyImportFolderError();

    const notes: string[] = [];
    let done = 0;
    const setSlice = (phase: ExportPhase, fraction: number) => {
      const pct = Math.round(((done + fraction) / total) * 92);
      progress.setProgress(Math.min(92, Math.max(4, pct)), phase);
    };

    const importZip = async (zipAbsPath: string, dir: string) => {
      setSlice("render", 0);
      const imported = await importMarkdownNotesFromZipPath(
        zipAbsPath,
        dir,
        (i, n) => setSlice("images", n > 0 ? i / n : 1),
        stats,
      );
      notes.push(...imported);
      done += 1;
      setSlice("save", 0);
      await yieldToUi();
    };

    const importMd = async (mdAbsPath: string, dir: string) => {
      setSlice("generate", 0);
      notes.push(await importMarkdownBundleFromMdPath(mdAbsPath, dir, stats));
      done += 1;
      await yieldToUi();
    };

    const importFolder = async (node: ImportFolderNode, parentDir: string) => {
      const vaultDir = await vaultService.createFolder(parentDir, node.name);
      for (const zipAbsPath of node.zip) await importZip(zipAbsPath, vaultDir);
      for (const mdAbsPath of node.markdown) await importMd(mdAbsPath, vaultDir);
      for (const child of node.children) await importFolder(child, vaultDir);
    };

    for (const node of folderNodes) await importFolder(node, destDir);
    for (const zipAbsPath of zip) await importZip(zipAbsPath, destDir);
    for (const mdAbsPath of markdown) await importMd(mdAbsPath, destDir);

    progress.setProgress(96, "save");
    await progress.finishSuccess();
    return notes;
  } catch (err) {
    progress.fail();
    throw err;
  }
}

/** Import a markdown file from disk, copying local/remote images into `{title}_pic`. */
export async function importMarkdownBundleFromMdPath(
  mdAbsPath: string,
  destDir = resolveNewItemParentDir(),
  stats: ImportImageStats = createImportImageStats(),
): Promise<string> {
  if (!isTauri()) throw new Error("Markdown import requires desktop app");

  const content = await readExternalText(mdAbsPath);
  const title = fileBaseName(absFileName(mdAbsPath));
  const notePath = await vaultService.createNote(destDir, title);
  const rewritten = await copyImportableImages(content, absParentDir(mdAbsPath), notePath, stats);
  await vaultService.write(notePath, rewritten, true);
  return notePath;
}

export async function importAndOpenDroppedMarkdownFiles(
  mdAbsPaths: string[],
  destDir = resolveNewItemParentDir(),
): Promise<void> {
  await importAndOpenSources({ markdown: mdAbsPaths, zip: [], folders: [] }, destDir);
}

export async function importAndOpenSources(
  sources: ImportSources,
  destDir = resolveNewItemParentDir(),
): Promise<void> {
  const stats = createImportImageStats();
  const notes = await importSourcesWithProgress(sources, destDir, stats);
  if (notes.length === 0) return;
  openImportedNote(notes[notes.length - 1]!, notes.length, stats.missingImages);
}

export function importFailedStatusKey(
  sources: ImportSources,
  err: unknown,
): "status.importFolderEmpty" | "status.importZipFailed" | "status.importMarkdownFailed" {
  if (err instanceof EmptyImportFolderError) return "status.importFolderEmpty";
  const onlyZip = sources.zip.length > 0 && sources.markdown.length === 0 && sources.folders.length === 0;
  return onlyZip ? "status.importZipFailed" : "status.importMarkdownFailed";
}

async function importAndOpenPickedSources(sources: ImportSources, destDir: string): Promise<void> {
  try {
    await importAndOpenSources(sources, destDir);
  } catch (err) {
    console.error("[Chestnut] import picked sources failed:", err);
    useAppStore.getState().setStatusText(getT()(importFailedStatusKey(sources, err)));
  }
}

export async function importAndOpenPickedMarkdownFiles(
  destDir = resolveNewItemParentDir(),
): Promise<void> {
  const paths = await pickMarkdownFiles();
  await importAndOpenPickedSources(
    {
      markdown: paths.filter((path) => isMarkdown(path)),
      zip: paths.filter((path) => isZip(path)),
      folders: [],
    },
    destDir,
  );
}

export async function importAndOpenPickedFolder(
  destDir = resolveNewItemParentDir(),
): Promise<void> {
  if (!isTauri()) throw new Error("Folder import requires desktop app");
  const folder = await pickFolder();
  await importAndOpenPickedSources({ markdown: [], zip: [], folders: [folder] }, destDir);
}
