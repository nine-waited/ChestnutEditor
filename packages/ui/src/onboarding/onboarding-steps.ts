import {
  EXPORT_TARGET_DIR,
  markdownExportDirPath,
  markdownExportFilePath,
  pdfPathForMarkdown,
  zipPathForMarkdown,
} from "@chestnut/core";

export type OnboardingExportKind = "markdown" | "zip" | "pdf";

export interface OnboardingContext {
  readmePath: string;
  picDir: string;
  /** What the user exported during the export step, if anything. */
  exportKind?: OnboardingExportKind;
}

/**
 * How a step notices the user followed along:
 * - image: clicked an image-toolbar button or edited the source line
 * - click: clicked one of the highlighted targets
 * - pin / export: the matching store change happened
 */
export type OnboardingSignal = "image" | "click" | "pin" | "export";

export interface OnboardingStep {
  id: string;
  kicker: "image" | "organize" | "share" | "import" | "efficiency";
  signal: OnboardingSignal;
  targets: (ctx: OnboardingContext) => string[];
  /** Used while none of `targets` is on screen (e.g. the user closed the menu). */
  fallbackTargets?: (ctx: OnboardingContext) => string[];
  /** Control shown in its highlighted (accent) state while the step is open. */
  focus?: string;
  /** Spotlight padding around the targets; tight for items inside a menu. */
  holePad?: number;
  /** Go to the next step as soon as the user follows along. */
  advanceOnFollow?: boolean;
  /** Picks `onboarding.<id>.<variant>.*` copy instead of `onboarding.<id>.*`. */
  variant?: (ctx: OnboardingContext) => string;
}

function treeRow(path: string): string {
  return `[data-file-tree-path="${CSS.escape(path)}"]`;
}

/** Tree path of what the tour's export produced: the MD folder, the ZIP or the PDF. */
export function exportOutputPath(ctx: OnboardingContext): string | null {
  switch (ctx.exportKind) {
    case "markdown":
      return markdownExportDirPath(ctx.readmePath);
    case "zip":
      return zipPathForMarkdown(ctx.readmePath);
    case "pdf":
      return pdfPathForMarkdown(ctx.readmePath);
    default:
      return null;
  }
}

/** MD export: reveal the exported note so its folder expands. Others only need `target` expanded. */
export function exportRevealPath(ctx: OnboardingContext): string | null {
  return ctx.exportKind === "markdown" ? markdownExportFilePath(ctx.readmePath) : null;
}

/** First direct child row of `target` in tree order. */
function firstTargetChildPath(): string | null {
  const prefix = `${EXPORT_TARGET_DIR}/`;
  for (const el of document.querySelectorAll<HTMLElement>(`[data-file-tree-path^="${prefix}"]`)) {
    const path = el.getAttribute("data-file-tree-path") ?? "";
    if (!path.slice(prefix.length).includes("/")) return path;
  }
  return null;
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: "image",
    kicker: "image",
    signal: "image",
    targets: () => [
      ".chestnut-note-image-block--selected",
      ".chestnut-note-image-toolbar",
      ".chestnut-image-source-line",
    ],
  },
  { id: "picDir", kicker: "image", signal: "click", targets: (ctx) => [treeRow(ctx.picDir)] },
  { id: "picToggle", kicker: "image", signal: "click", targets: () => ['[data-onboarding="pic-toggle"]'] },
  {
    id: "pin",
    kicker: "organize",
    signal: "pin",
    targets: () => ['[data-onboarding="pin-item"]'],
    holePad: 2,
    fallbackTargets: (ctx) => [treeRow(ctx.readmePath)],
  },
  {
    id: "export",
    kicker: "share",
    signal: "export",
    advanceOnFollow: true,
    targets: () => ['[data-onboarding="export-item"]'],
    holePad: 2,
    fallbackTargets: (ctx) => [treeRow(ctx.readmePath), treeRow("target")],
  },
  {
    id: "exportResult",
    kicker: "share",
    signal: "click",
    variant: (ctx) => (ctx.exportKind === "markdown" ? "markdown" : ctx.exportKind ? "file" : "none"),
    targets: (ctx) => {
      if (ctx.exportKind === "markdown") {
        const dir = markdownExportDirPath(ctx.readmePath);
        return [treeRow(dir), `[data-file-tree-path^="${CSS.escape(`${dir}/`)}"]`];
      }
      const item = firstTargetChildPath();
      return item ? [treeRow(EXPORT_TARGET_DIR), treeRow(item)] : [treeRow(EXPORT_TARGET_DIR)];
    },
  },
  {
    id: "import",
    kicker: "import",
    signal: "click",
    targets: () => ['[data-onboarding="import"]', '[data-onboarding="import-item"]'],
    focus: '[data-onboarding="import"]',
  },
  {
    id: "layout",
    kicker: "efficiency",
    signal: "click",
    targets: () => ['[data-onboarding="split"]', '[data-onboarding="always-on-top"]'],
  },
];
