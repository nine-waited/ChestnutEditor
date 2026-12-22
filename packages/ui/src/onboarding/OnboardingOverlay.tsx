import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { EXPORT_TARGET_DIR, sortFileTreeEntries } from "@chestnut/core";
import { useExportProgressStore, type ExportPhasePrefix } from "../export-progress.js";
import { revealFileInTreeWhenReady } from "../file-tree-expand-context.js";
import { useT } from "../i18n/index.js";
import { useAppStore, vaultService } from "../store.js";
import {
  exportOutputPath,
  exportRevealPath,
  ONBOARDING_STEPS,
  type OnboardingContext,
  type OnboardingExportKind,
  type OnboardingStep,
} from "./onboarding-steps.js";
import { startOnboarding, useOnboardingStore } from "./onboarding-store.js";

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const HOLE_PAD = 6;
const CARD_GAP = 14;
const EDGE = 12;
/** Esc belongs to these while they are open (except the menus the tour opens itself). */
const ESC_OWNERS =
  ".chestnut-context-menu, .chestnut-confirm-overlay, .chestnut-note-image-lightbox, .chestnut-note-image-toolbar--caption-open";

/** Inactive tabs stay laid out under `visibility: hidden`, so a size check alone still finds them. */
const INACTIVE_SLOT_SELECTOR = ".chestnut-note-pane-slot:not(.is-active), .chestnut-note-mode-slot:not(.is-active)";

function isVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && !el.closest(INACTIVE_SLOT_SELECTOR);
}

function visibleElements(selectors: string[]): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (isVisible(el)) found.push(el);
    }
  }
  return found;
}

function targetElements(step: OnboardingStep, ctx: OnboardingContext): HTMLElement[] {
  const found = visibleElements(step.targets(ctx));
  if (found.length > 0 || !step.fallbackTargets) return found;
  return visibleElements(step.fallbackTargets(ctx));
}

const PIN_ITEM_SELECTOR = '[data-onboarding="pin-item"]';
const EXPORT_ITEM_SELECTOR = '[data-onboarding="export-item"]';
const CONTEXT_MENU_SELECTOR = ".chestnut-context-menu";

/** Right-click the welcome note's tree row so its pin / export items are on screen. */
function openNoteContextMenu(readmePath: string): void {
  const row = document.querySelector<HTMLElement>(`[data-file-tree-path="${CSS.escape(readmePath)}"]`);
  if (!row) return;
  const rect = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left + Math.min(rect.width - 8, 120),
      clientY: rect.top + rect.height / 2,
    }),
  );
}

/** File-tree and import menus close on any window click. */
function closeNoteContextMenu(): void {
  if (document.querySelector(`${CONTEXT_MENU_SELECTOR} [data-onboarding]`)) {
    window.dispatchEvent(new MouseEvent("click"));
  }
}

const EXPORT_KIND_BY_PREFIX: Partial<Record<ExportPhasePrefix, OnboardingExportKind>> = {
  exportMarkdown: "markdown",
  exportZip: "zip",
  exportPdf: "pdf",
};

/** First entry under `target` in tree order (nothing was exported during the tour). */
async function firstTargetEntryPath(): Promise<string | null> {
  const adapter = vaultService.getAdapter();
  if (!adapter || !(await adapter.exists(EXPORT_TARGET_DIR))) return null;
  const entries = sortFileTreeEntries(await adapter.list(EXPORT_TARGET_DIR), EXPORT_TARGET_DIR);
  return entries[0]?.path ?? null;
}

const IMPORT_ITEM_SELECTOR = '[data-onboarding="import-item"]';

function openImportMenu(): void {
  if (document.querySelector(IMPORT_ITEM_SELECTOR)) return;
  document.querySelector<HTMLButtonElement>('[data-onboarding="import"]')?.click();
}

function closeImportMenu(): void {
  if (document.querySelector(IMPORT_ITEM_SELECTOR)) window.dispatchEvent(new MouseEvent("click"));
}

function unionBox(elements: HTMLElement[], pad = HOLE_PAD): Box | null {
  if (elements.length === 0) return null;
  let top = Infinity;
  let left = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    top = Math.min(top, r.top);
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return {
    top: top - pad,
    left: left - pad,
    width: right - left + pad * 2,
    height: bottom - top + pad * 2,
  };
}

function sameBox(a: Box | null, b: Box | null): boolean {
  if (!a || !b) return a === b;
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

function placeCard(hole: Box | null, card: { width: number; height: number }): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampLeft = (x: number) => Math.max(EDGE, Math.min(vw - card.width - EDGE, x));
  const clampTop = (y: number) => Math.max(EDGE, Math.min(vh - card.height - EDGE, y));
  if (!hole) return { top: clampTop((vh - card.height) / 2), left: clampLeft((vw - card.width) / 2) };

  const right = hole.left + hole.width;
  const bottom = hole.top + hole.height;
  if (right + CARD_GAP + card.width + EDGE <= vw) {
    return { top: clampTop(hole.top), left: right + CARD_GAP };
  }
  if (bottom + CARD_GAP + card.height + EDGE <= vh) {
    return { top: bottom + CARD_GAP, left: clampLeft(hole.left) };
  }
  if (hole.left - CARD_GAP - card.width >= EDGE) {
    return { top: clampTop(hole.top), left: hole.left - CARD_GAP - card.width };
  }
  return { top: clampTop(hole.top - CARD_GAP - card.height), left: clampLeft(hole.left) };
}

function dispatchPointer(target: EventTarget, type: "pointerdown" | "pointerup"): void {
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0, pointerType: "mouse" }),
  );
}

function selectedNoteImage(): HTMLElement | null {
  return visibleElements([".chestnut-note-image-block--selected"])[0] ?? null;
}

/** Keep the welcome note's logo selected so its toolbar and source line stay up (saving a caption deselects it). */
function keepWelcomeImageSelected(signal: { cancelled: boolean }): void {
  let scrolled = false;
  const tick = () => {
    if (signal.cancelled) return;
    window.setTimeout(tick, scrolled ? 400 : 150);
    if (selectedNoteImage() || visibleElements([KEEP_IMAGE_SELECTION_PAUSERS]).length > 0) return;
    const img = [...document.querySelectorAll<HTMLImageElement>(".chestnut-editor-area .ProseMirror img")].find(
      (el) => isVisible(el),
    );
    if (!img) return;
    if (!scrolled) {
      img.scrollIntoView({ block: "center" });
      scrolled = true;
    }
    dispatchPointer(img, "pointerdown");
    dispatchPointer(document, "pointerup");
  };
  tick();
}

/** Source line being edited, or an image dialog open: leave the selection alone. */
const KEEP_IMAGE_SELECTION_PAUSERS =
  ".chestnut-image-source-line, .chestnut-note-image-lightbox, .chestnut-confirm-overlay";

const IMAGE_DELETE_SELECTOR = ".chestnut-note-image-toolbar__delete";

/** Delete / Backspace would remove the selected image unless the caret is in a text field or the source line. */
function isDeletingSelectedImage(): boolean {
  if (!selectedNoteImage()) return false;
  if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) {
    return false;
  }
  const node = window.getSelection()?.anchorNode;
  const el = node instanceof Element ? node : node?.parentElement;
  return !el?.closest(".chestnut-image-source-line");
}

function clearNoteImageSelection(): void {
  if (!selectedNoteImage()) return;
  dispatchPointer(document.body, "pointerdown");
  dispatchPointer(document.body, "pointerup");
}

/** `**word**` → accent-coloured emphasis. */
function renderDesc(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <em key={i} className="chestnut-tour-em">
        {part.slice(2, -2)}
      </em>
    ) : (
      part
    ),
  );
}

function useFollowAlong(step: OnboardingStep | undefined, ctx: OnboardingContext, onDone: () => void): void {
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    if (!step) return;
    const fire = () => onDoneRef.current();

    if (step.signal === "pin") {
      let count = useAppStore.getState().pinnedFilePaths.length;
      return useAppStore.subscribe((s) => {
        if (s.pinnedFilePaths.length > count) fire();
        count = s.pinnedFilePaths.length;
      });
    }
    if (step.signal === "export") {
      return useExportProgressStore.subscribe((s, prev) => {
        if (s.open && !prev.open && s.phasePrefix !== "importFiles") fire();
      });
    }
    if (step.signal === "image") {
      const onClick = (event: MouseEvent) => {
        if (event.target instanceof Element && event.target.closest(".chestnut-note-image-toolbar button")) fire();
      };
      const onInput = () => {
        const node = window.getSelection()?.anchorNode;
        const el = node instanceof Element ? node : node?.parentElement;
        if (el?.closest(".chestnut-image-source-line")) fire();
      };
      document.addEventListener("click", onClick, true);
      document.addEventListener("input", onInput, true);
      return () => {
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("input", onInput, true);
      };
    }
    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted || !(event.target instanceof Node)) return;
      const node = event.target;
      if (targetElements(step, ctx).some((el) => el.contains(node))) fire();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [step, ctx]);
}

export function OnboardingOverlay() {
  const active = useOnboardingStore((s) => s.active);
  if (!active) return null;
  return createPortal(<OnboardingTour />, document.body);
}

function OnboardingTour() {
  const t = useT();
  const stepIndex = useOnboardingStore((s) => s.step);
  const ctx = useOnboardingStore((s) => s.ctx);
  const go = useOnboardingStore((s) => s.go);
  const close = useOnboardingStore((s) => s.close);
  const total = ONBOARDING_STEPS.length;
  const finished = stepIndex >= total;
  const step = finished ? undefined : ONBOARDING_STEPS[stepIndex];

  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [hole, setHole] = useState<Box | null>(null);
  /** Hole plus any open context menu; the card is placed outside it. */
  const [avoid, setAvoid] = useState<Box | null>(null);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null);
  const [followed, setFollowed] = useState(false);
  const [notice, setNotice] = useState<{ top: number; left: number } | null>(null);
  const noticeTimer = useRef(0);
  const showNotice = useCallback((anchor: Element | null) => {
    const rect = anchor?.getBoundingClientRect();
    const pos = rect
      ? { top: rect.top, left: rect.left + rect.width / 2 }
      : { top: window.innerHeight / 2, left: window.innerWidth / 2 };
    setNotice(pos);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2000);
  }, []);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  useEffect(() => setFollowed(false), [stepIndex]);

  // Prepare / leave the image step.
  useEffect(() => {
    if (step?.id !== "image") return;
    const signal = { cancelled: false };
    keepWelcomeImageSelected(signal);
    return () => {
      signal.cancelled = true;
      clearNoteImageSelection();
    };
  }, [step]);

  // Scroll tree targets into view once.
  useEffect(() => {
    if (!step || step.id === "image" || step.id === "pin" || step.id === "export") return;
    const timer = window.setTimeout(() => {
      targetElements(step, ctx)[0]?.scrollIntoView({ block: "nearest" });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [step, ctx]);

  // Pin / export steps: open the note's context menu; scroll first, since tree menus close on scroll.
  const readmePath = ctx.readmePath;
  useEffect(() => {
    if (step?.id !== "pin") return;
    const row = document.querySelector<HTMLElement>(`[data-file-tree-path="${CSS.escape(readmePath)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    const timer = window.setTimeout(() => openNoteContextMenu(readmePath), 200);
    return () => {
      window.clearTimeout(timer);
      closeNoteContextMenu();
    };
  }, [step, readmePath]);

  useEffect(() => {
    if (step?.id !== "export") return;
    const row = document.querySelector<HTMLElement>(`[data-file-tree-path="${CSS.escape(readmePath)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    const timer = window.setTimeout(() => openNoteContextMenu(readmePath), 200);
    // Remember which export ran so the next step can point at its output.
    const unsubscribe = useExportProgressStore.subscribe((s, prev) => {
      if (!s.open || prev.open) return;
      const exportKind = EXPORT_KIND_BY_PREFIX[s.phasePrefix];
      if (exportKind) useOnboardingStore.setState((st) => ({ ctx: { ...st.ctx, exportKind } }));
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      closeNoteContextMenu();
    };
  }, [step, readmePath]);

  // Export result step: expand `target` (and the MD folder) so the output rows exist.
  useEffect(() => {
    if (step?.id !== "exportResult") return;
    let cancelled = false;
    const startedAt = Date.now();
    const reveal = async () => {
      const path = exportRevealPath(ctx) ?? (await firstTargetEntryPath());
      if (cancelled || !path) return;
      void revealFileInTreeWhenReady(path);
    };
    void reveal();
    // The export may still be running when the user moves on; keep revealing until its row shows up.
    const timer = window.setInterval(() => {
      const output = exportOutputPath(ctx);
      const ready = !output || document.querySelector(`[data-file-tree-path="${CSS.escape(output)}"]`);
      if (ready || Date.now() - startedAt > 15000) {
        window.clearInterval(timer);
        if (ready && output) void reveal();
        return;
      }
      void reveal();
    }, 600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [step, ctx]);

  // Lets CSS style app UI per step (e.g. dim non-export items in the note menu).
  useEffect(() => {
    if (!step) return;
    document.documentElement.setAttribute("data-tour-step", step.id);
    return () => document.documentElement.removeAttribute("data-tour-step");
  }, [step]);

  // Accent the step's main control; re-query since the toolbar may re-render.
  useEffect(() => {
    const selector = step?.focus;
    if (!selector) return;
    let current: HTMLElement | null = null;
    const sync = () => {
      const el = document.querySelector<HTMLElement>(selector);
      if (el === current) return;
      current?.removeAttribute("data-tour-focus");
      el?.setAttribute("data-tour-focus", "");
      current = el;
    };
    sync();
    const timer = window.setInterval(sync, 300);
    return () => {
      window.clearInterval(timer);
      current?.removeAttribute("data-tour-focus");
    };
  }, [step]);

  // Import step: expand the import menu under its toolbar button.
  useEffect(() => {
    if (step?.id !== "import") return;
    const timer = window.setTimeout(openImportMenu, 150);
    return () => {
      window.clearTimeout(timer);
      closeImportMenu();
    };
  }, [step]);

  // Track the target box every frame; layout shifts (tree reveal, image load) are common.
  useEffect(() => {
    if (!step) {
      setHole(null);
      return;
    }
    let frame = 0;
    let last: Box | null = null;
    let lastAvoid: Box | null = null;
    const loop = () => {
      const targets = targetElements(step, ctx);
      const next = unionBox(targets, step.holePad);
      if (!sameBox(last, next)) {
        last = next;
        setHole(next);
      }
      const nextAvoid = unionBox([...targets, ...visibleElements([CONTEXT_MENU_SELECTOR])]);
      if (!sameBox(lastAvoid, nextAvoid)) {
        lastAvoid = nextAvoid;
        setAvoid(nextAvoid);
      }
      frame = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(frame);
      setAvoid(null);
    };
  }, [step, ctx]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const place = () => setCardPos(placeCard(avoid, { width: card.offsetWidth, height: card.offsetHeight }));
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [avoid, stepIndex, followed]);

  useFollowAlong(followed ? undefined : step, ctx, () => {
    if (step?.advanceOnFollow) go(stepIndex + 1);
    else setFollowed(true);
  });

  // Keep tour clicks / keys away from editor-level handlers (image deselect, Enter/Delete on a selected image).
  useEffect(() => {
    const inTour = (event: Event) => event.target instanceof Node && !!rootRef.current?.contains(event.target);
    const onPointer = (event: PointerEvent) => {
      if (inTour(event)) event.stopPropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const owners = [...document.querySelectorAll(ESC_OWNERS)];
        const tourMenu = `${PIN_ITEM_SELECTOR}, ${EXPORT_ITEM_SELECTOR}, ${IMPORT_ITEM_SELECTOR}`;
        if (!owners.some((el) => !el.querySelector(tourMenu))) close();
        return;
      }
      if (inTour(event)) {
        event.stopPropagation();
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && isDeletingSelectedImage()) {
        event.preventDefault();
        event.stopPropagation();
        showNotice(selectedNoteImage());
      }
    };
    // The tour walks through the welcome note's image; deleting it would break the remaining steps.
    const onClick = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest(IMAGE_DELETE_SELECTOR) : null;
      if (button) {
        event.preventDefault();
        event.stopPropagation();
        showNotice(button);
      }
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("pointerup", onPointer, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("pointerup", onPointer, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("click", onClick, true);
    };
  }, [close, showNotice]);

  const scrimRects: CSSProperties[] = hole
    ? [
        { top: 0, left: 0, right: 0, height: Math.max(0, hole.top) },
        { top: hole.top + hole.height, left: 0, right: 0, bottom: 0 },
        { top: hole.top, left: 0, width: Math.max(0, hole.left), height: hole.height },
        { top: hole.top, left: hole.left + hole.width, right: 0, height: hole.height },
      ]
    : [{ inset: 0 }];

  if (finished) {
    return (
      <div ref={rootRef} className="chestnut-tour" role="dialog" aria-modal="true" aria-label={t("onboarding.aria")}>
        <div className="chestnut-tour-scrim" style={scrimRects[0]} onClick={close} />
        <div className="chestnut-tour-card chestnut-tour-finish">
          <div className="chestnut-tour-title">{t("onboarding.finishTitle")}</div>
          <div className="chestnut-tour-desc">{t("onboarding.finishBody")}</div>
          <div className="chestnut-tour-actions">
            <button type="button" className="chestnut-tour-btn" onClick={() => void startOnboarding()}>
              {t("onboarding.replay")}
            </button>
            <button type="button" className="chestnut-tour-btn chestnut-tour-btn--primary" autoFocus onClick={close}>
              {t("onboarding.start")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const variant = step!.variant?.(ctx);
  const prefix = variant ? `onboarding.${step!.id}.${variant}` : `onboarding.${step!.id}`;
  const output = exportOutputPath(ctx);
  const descParams = { picDir: ctx.picDir, dir: output ?? EXPORT_TARGET_DIR, file: output?.split("/").pop() ?? "" };
  const pointsRaw = t(`${prefix}.points`);
  const points = pointsRaw && pointsRaw !== `${prefix}.points` ? pointsRaw.split("|") : [];
  const isLast = stepIndex === total - 1;

  return (
    <div ref={rootRef} className="chestnut-tour" role="dialog" aria-modal="false" aria-label={t("onboarding.aria")}>
      {scrimRects.map((style, i) => (
        <div key={i} className="chestnut-tour-scrim" style={style} />
      ))}
      {hole && <div className="chestnut-tour-ring" style={hole} />}
      <button type="button" className="chestnut-tour-skip" onClick={close}>
        {t("onboarding.skip")}
      </button>
      {notice && (
        <div className="chestnut-tour-notice" role="status" style={notice}>
          {t("onboarding.deleteImageBlocked")}
        </div>
      )}
      <div
        ref={cardRef}
        className="chestnut-tour-card"
        style={cardPos ? { top: cardPos.top, left: cardPos.left } : { visibility: "hidden" }}
      >
        <div className="chestnut-tour-kicker">
          {t(`onboarding.kicker.${step!.kicker}`)} · {stepIndex + 1}/{total}
        </div>
        <div className="chestnut-tour-title">
          {t(`${prefix}.title`)}
          {followed && <span className="chestnut-tour-followed">✓ {t("onboarding.followed")}</span>}
        </div>
        <div className="chestnut-tour-desc">{renderDesc(t(`${prefix}.desc`, descParams))}</div>
        {points.length > 0 && (
          <div className="chestnut-tour-points">
            {points.map((point) => (
              <span key={point} className="chestnut-tour-point">
                {point}
              </span>
            ))}
          </div>
        )}
        <div className="chestnut-tour-footer">
          <div className="chestnut-tour-dots" aria-hidden="true">
            {ONBOARDING_STEPS.map((s, i) => (
              <span
                key={s.id}
                className={`chestnut-tour-dot${i === stepIndex ? " is-current" : i < stepIndex ? " is-past" : ""}`}
              />
            ))}
          </div>
          <div className="chestnut-tour-actions">
            <button
              type="button"
              className="chestnut-tour-btn"
              disabled={stepIndex === 0}
              onClick={() => go(stepIndex - 1)}
            >
              {t("onboarding.prev")}
            </button>
            <button
              type="button"
              className="chestnut-tour-btn chestnut-tour-btn--primary"
              onClick={() => go(stepIndex + 1)}
            >
              {isLast ? t("onboarding.start") : t("onboarding.next")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
