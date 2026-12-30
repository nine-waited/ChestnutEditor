import type { ReactNode } from "react";
import { useT } from "../i18n/index.js";
import { useOnboardingStore } from "../onboarding/onboarding-store.js";
import { useAppStore } from "../store.js";
import { EdgeDrop } from "./EdgeDrop.js";

export function CollapsibleToolbar({ children, vaultMounted }: { children: ReactNode; vaultMounted: boolean }) {
  const t = useT();
  const touring = useOnboardingStore((s) => s.active);
  const collapsed = useAppStore((s) => s.toolbarMode !== "open") && !touring;
  const toggle = useAppStore((s) => s.toggleToolbar);

  return (
    <>
      <div className={`chestnut-toolbar-slide${collapsed ? " is-collapsed" : ""}`} inert={collapsed}>
        <div className="chestnut-toolbar-track">
          <div id="chestnut-navigation" className={`chestnut-toolbar${vaultMounted ? " chestnut-toolbar--vault-mounted" : ""}`}>
            {children}
          </div>
        </div>
      </div>
      {!touring && (
        <EdgeDrop
          edge="top"
          controls="chestnut-navigation"
          collapsed={collapsed}
          label={t(collapsed ? "toolbar.expand" : "toolbar.collapse")}
          onToggle={toggle}
        />
      )}
    </>
  );
}
