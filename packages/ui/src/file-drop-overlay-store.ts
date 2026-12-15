import { create } from "zustand";
import type { DropCounts } from "./file-drop-target.js";

export type DropVerdict = "checking" | "accept" | "reject" | "novault";

interface FileDropOverlayState {
  active: boolean;
  verdict: DropVerdict;
  counts: DropCounts;
  rejectName: string;
  targetDir: string;
  /** Vault folder highlighted in the file tree: `""` = tree root, `null` = none. */
  highlight: string | null;
}

export const FILE_DROP_OVERLAY_IDLE: FileDropOverlayState = {
  active: false,
  verdict: "accept",
  counts: { markdown: 0, zip: 0, folders: 0 },
  rejectName: "",
  targetDir: "",
  highlight: null,
};

export const useFileDropOverlayStore = create<FileDropOverlayState>(() => ({ ...FILE_DROP_OVERLAY_IDLE }));

/** Tree highlight for an OS drag that can actually be imported. */
export function selectOsDropHighlight(state: FileDropOverlayState): string | null {
  if (!state.active || state.verdict === "reject" || state.verdict === "novault") return null;
  return state.highlight;
}
