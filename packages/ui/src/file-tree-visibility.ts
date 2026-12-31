import { isExcalidraw, isHiddenPath, isImage, isMarkdown, isNotePicFolder, isOffice, isPdf, isZip } from "@chestnut/core";
import type { VaultEntry } from "@chestnut/core";

/** Files the sidebar tree lists: notes, drawings, images, PDFs, Office docs, and ZIP exports. */
export function isFileTreeListedFile(path: string): boolean {
  if (isOffice(path) && /(?:^|\/)~\$/.test(path)) return false;
  return isMarkdown(path) || isExcalidraw(path) || isImage(path) || isPdf(path) || isOffice(path) || isZip(path);
}

export function isFileTreeEntryVisible(entry: VaultEntry, showNotePicFolders: boolean): boolean {
  if (isHiddenPath(entry.path)) return false;
  if (entry.kind === "directory") {
    if (!showNotePicFolders && isNotePicFolder(entry.path)) return false;
    return true;
  }
  return isFileTreeListedFile(entry.path);
}
