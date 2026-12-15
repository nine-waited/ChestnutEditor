import { create } from "zustand";
import { resolveWelcomeReadmePath } from "../default-readme.js";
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
  const locale = useAppStore.getState().locale;
  const readmePath = adapter
    ? await resolveWelcomeReadmePath(locale, (path) => adapter.exists(path))
    : DEFAULT_CTX.readmePath;
  return { readmePath, picDir: `${readmePath.replace(/\.md$/i, "")}_pic` };
}

/** Open the welcome note and run the tour from step 1. Never touches the done marker. */
export async function startOnboarding(): Promise<void> {
  const ctx = await resolveContext();
  useAppStore.getState().setShowNotePicFolders(true);
  fileTreeSelection.setSelectedFilePath(ctx.readmePath);
  void revealFileInTreeWhenReady(ctx.readmePath);
  workspaceStore.openFile(ctx.readmePath);
  useOnboardingStore.setState({ active: true, step: 0, ctx });
}
