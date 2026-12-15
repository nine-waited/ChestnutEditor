import { useEffect, useRef, useState } from "react";
import { isTauri } from "@chestnut/storage-adapters";
import { ImportIcon } from "../icons/toolbar-icons.js";
import { importAndOpenPickedFolder, importAndOpenPickedMarkdownFiles } from "../markdown-bundle-import.js";
import { isPickCancelled } from "../vault-path-utils.js";
import { useT } from "../i18n/index.js";
import { useAppStore } from "../store.js";
import { ContextMenuFrame } from "./ContextMenuFrame.js";
import { ToolbarIconButton } from "./ToolbarIconButton.js";

export function ToolbarImportMarkdownButton() {
  const t = useT();
  const setStatusText = useAppStore((s) => s.setStatusText);
  const anchorRef = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event.target instanceof Node && anchorRef.current?.contains(event.target)) return;
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  if (!isTauri()) return null;

  const run = (action: () => Promise<void>) => {
    setMenu(null);
    void action().catch((err) => {
      if (isPickCancelled(err)) return;
      console.error("[Chestnut] import failed:", err);
      setStatusText(t("status.importMarkdownFailed"));
    });
  };

  return (
    <>
      <ToolbarIconButton
        label={t("toolbar.importMarkdownTooltip")}
        onboarding="import"
        onClick={(event) => {
          if (menu) {
            setMenu(null);
            return;
          }
          anchorRef.current = event.currentTarget;
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom + 4 });
        }}
      >
        <ImportIcon />
      </ToolbarIconButton>
      {menu && (
        <ContextMenuFrame x={menu.x} y={menu.y}>
          <button
            type="button"
            className="chestnut-context-menu-item"
            data-onboarding="import-item"
            onClick={() => run(() => importAndOpenPickedMarkdownFiles())}
          >
            {t("toolbar.importFiles")}
          </button>
          <button
            type="button"
            className="chestnut-context-menu-item"
            data-onboarding="import-item"
            onClick={() => run(() => importAndOpenPickedFolder())}
          >
            {t("toolbar.importFolder")}
          </button>
        </ContextMenuFrame>
      )}
    </>
  );
}
