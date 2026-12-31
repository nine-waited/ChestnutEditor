import { isInExportTargetFolder, isInNotePicFolder } from "@chestnut/core";
import type { OsDragPosition } from "@chestnut/storage-adapters";
import { parentDirOfVaultPath } from "./file-tree-selection.js";

export function osDragClientPoint(position: OsDragPosition, devicePixelRatio: number): { x: number; y: number } {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return { x: position.x / dpr, y: position.y / dpr };
}

/** Vault folder that receives an OS drop over a file-tree row; skips `_pic` and export folders. */
export function importDirForTreeRow(path: string, kind: "file" | "directory"): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  let dir = kind === "file" ? parentDirOfVaultPath(normalized) : normalized;
  while (dir && (isInNotePicFolder(dir) || isInExportTargetFolder(dir))) {
    dir = parentDirOfVaultPath(dir);
  }
  return dir;
}

export function dropTargetPathLabel(dir: string): string {
  return dir.split("/").filter(Boolean).join(" / ");
}

export interface DropCounts {
  markdown: number;
  zip: number;
  folders: number;
  excel?: number;
}
