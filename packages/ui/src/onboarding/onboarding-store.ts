import { create } from "zustand";
import { prepareTourReadme } from "../default-readme.js";
import { revealFileInTreeWhenReady } from "../file-tree-expand-context.js";
import { fileTreeSelection } from "../file-tree-selection.js";
import { useAppStore, vaultService, workspaceStore } from "../store.js";
import { ONBOARDING_STEPS, type OnboardingContext } from "./onboarding-steps.js";

interface OnboardingState {
  active: boolean;
  /** `ONBOARDING_STEPS.length` means the finish page. */
  step: number;
  ctx: OnboardingContext;
  go: (step: number) => void;
  close: () => void;
}

const DEFAULT_CTX: OnboardingContext = { readmePath: "README_cn.md", picDir: "README_cn_pic" };

export const useOnboardingStore = create<OnboardingState>((set) => ({
  active: false,
  step: 0,
  ctx: DEFAULT_CTX,
  go: (step) => set({ step: Math.max(0, Math.min(ONBOARDING_STEPS.length, step)) }),
  close: () => set({ active: false, step: 0 }),
}));

async function resolveContext(): Promise<OnboardingContext> {
  const adapter = vaultService.getAdapter();
  if (!adapter) return DEFAULT_CTX;
  const readmePath = await prepareTourReadme(
    useAppStore.getState().locale,
    (path) => adapter.exists(path),
    (path) => vaultService.read(path),
    async (path, content) => {
      await vaultService.write(path, content, true);
    },
    (path, bytes) => vaultService.writeBinary(path, bytes),
  );
  await vaultService.ensureExportTargetDir();
  return { readmePath, picDir: `${readmePath.replace(/\.md$/i, "")}_pic` };
}

/** Open the welcome note and run the tour from step 1. Never touches the done marker. */
export async function startOnboarding(): Promise<void> {
  const ctx = await resolveContext();
  useAppStore.getState().refreshTree();
  useAppStore.getState().setShowNotePicFolders(true);
  fileTreeSelection.setSelectedFilePath(ctx.readmePath);
  void revealFileInTreeWhenReady(ctx.readmePath);
  workspaceStore.openFile(ctx.readmePath);
  useOnboardingStore.setState({ active: true, step: 0, ctx });
}
