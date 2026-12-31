import { isMarkdown, isNotePicFolder, isZip } from "@chestnut/core";

export interface ImportDirEntry {
  name: string;
  kind: "file" | "directory";
}

/** An external folder to import; only branches that contain `.md` / `.zip` / `.xlsx` are kept. */
export interface ImportFolderNode {
  name: string;
  absPath: string;
  markdown: string[];
  zip: string[];
  excel: string[];
  children: ImportFolderNode[];
}

export function joinAbsPath(dir: string, fileName: string): string {
  const trimmed = dir.replace(/[/\\]+$/, "");
  const sep = trimmed.includes("\\") ? "\\" : "/";
  return `${trimmed}${sep}${fileName.replace(/[/\\]/g, sep)}`;
}

export function folderBaseName(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

/** Excel workbooks that can be imported; skips Office `~$` lock files. Case-insensitive. */
export function isImportableExcel(path: string): boolean {
  const name = folderBaseName(path);
  return !name.startsWith("~$") && name.toLowerCase().endsWith(".xlsx");
}

export function shouldSkipImportDir(name: string): boolean {
  return (
    name.startsWith(".") ||
    name === "node_modules" ||
    name === "__MACOSX" ||
    isNotePicFolder(name)
  );
}

export async function scanImportFolder(
  absPath: string,
  list: (absPath: string) => Promise<ImportDirEntry[]>,
): Promise<ImportFolderNode | null> {
  const entries = await list(absPath);
  const node: ImportFolderNode = {
    name: folderBaseName(absPath),
    absPath,
    markdown: [],
    zip: [],
    excel: [],
    children: [],
  };

  for (const entry of entries) {
    const childPath = joinAbsPath(absPath, entry.name);
    if (entry.kind === "directory") {
      if (shouldSkipImportDir(entry.name)) continue;
      const child = await scanImportFolder(childPath, list);
      if (child) node.children.push(child);
    } else if (isMarkdown(entry.name)) {
      node.markdown.push(childPath);
    } else if (isZip(entry.name)) {
      node.zip.push(childPath);
    } else if (isImportableExcel(entry.name)) {
      node.excel.push(childPath);
    }
  }

  if (
    node.markdown.length === 0 &&
    node.zip.length === 0 &&
    node.excel.length === 0 &&
    node.children.length === 0
  ) {
    return null;
  }
  return node;
}

export function countImportFolderFiles(node: ImportFolderNode): number {
  return (
    node.markdown.length +
    node.zip.length +
    node.excel.length +
    node.children.reduce((sum, child) => sum + countImportFolderFiles(child), 0)
  );
}
