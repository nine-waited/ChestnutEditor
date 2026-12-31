import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isTauri } from "@chestnut/storage-adapters";
import type { PaneId } from "@chestnut/core";
import { useT } from "../i18n/index.js";
import { useAppStore, workspaceStore } from "../store.js";

const overlays = ".chestnut-modal-overlay, .chestnut-context-menu, .chestnut-tour-scrim, [role=dialog], [role=menu], .chestnut-drop-overlay";
const subscribe = (cb: () => void) => workspaceStore.subscribe(cb);

// Keep inactive Office tabs alive without mounting an editor for every Markdown tab.
export function OfficeTabs({ paneId }: { paneId: PaneId }) {
  const snapshot = useSyncExternalStore(subscribe, () => {
    const pane = workspaceStore.getState().panes[paneId];
    return JSON.stringify(pane.leaves.filter(l => l.type === "office" && l.path)
      .map(l => [l.id, l.path, l.id === pane.activeId]));
  });
  const tabs = JSON.parse(snapshot) as [string, string, boolean][];
  return tabs.map(([id,path,active]) => <OfficeView key={`${id}:${path}`} path={path} active={active} />);
}

function OfficeView({ path, active }: { path: string; active: boolean }) {
  const t = useT();
  const root = useAppStore(s => s.vaultKind === "tauri" ? s.localVaultPath : null);
  const slot = useRef<HTMLDivElement>(null);
  const [status,setStatus] = useState("loading");
  const [attempt,retry] = useState(0);
  const [started,setStarted] = useState(active);
  useEffect(() => { if (active) setStarted(true); }, [active]);

  useEffect(() => {
    if (!started) return;
    if (!root || !isTauri() || !navigator.userAgent.includes("Windows")) {
      setStatus("unsupported");
      return;
    }
    const key = crypto.randomUUID();
    let stopped = false;
    let resize: ResizeObserver | undefined;
    let overlaysChanged: MutationObserver | undefined;
    let timer = 0;
    let close: (() => void) | undefined;
    const start = async () => {
      const { invoke } = await import(/* @vite-ignore */ "@tauri-apps/api/core");
      if (stopped) return;
      const send = (action: string, args = {}) =>
        invoke<string>("office_preview", { request: { key, action, ...args } });
      close = () => { void send("close").catch(() => {}); };
      setStatus("loading");
      let phase = await send("open", {root,path});
      if (stopped) { if (phase === "loading") close(); return; }
      if (phase !== "loading") {
        setStatus(phase);
        return;
      }
      let pending = false;
      let dirty = false;
      const tick = async () => {
        if (stopped) return;
        if (pending) { dirty = true; return; }
        pending = true;
        dirty = false;
        clearTimeout(timer);
        const rect = slot.current?.getBoundingClientRect();
        const d = window.devicePixelRatio;
        const visible = rect && rect.width > 0 && rect.height > 0 && !document.hidden &&
          !document.querySelector(overlays);
        const bounds = visible ? {
          x: Math.round(rect.left*d), y: Math.round(rect.top*d),
          width: Math.round(rect.width*d), height: Math.round(rect.height*d),
        } : null;
        phase = await send("layout", { bounds });
        if (stopped) return;
        setStatus(phase);
        if (phase !== "loading" && phase !== "ready") return;
        pending = false;
        // Serialize layout requests and coalesce resize events during IPC.
        timer = window.setTimeout(run, phase === "loading" ? 200 : dirty ? 0 : 1000);
      };
      const run = () => { void tick().catch(fail); };
      resize = new ResizeObserver(run);
      if (slot.current) resize.observe(slot.current);
      // Native siblings cover DOM overlays regardless of CSS z-index.
      overlaysChanged = new MutationObserver(records => {
        for (const change of records) {
          for (const node of [...change.addedNodes, ...change.removedNodes]) {
            if (node instanceof Element && (node.matches(overlays) || node.querySelector(overlays))) {
              run();
              return;
            }
          }
        }
      });
      overlaysChanged.observe(document.body, { childList: true, subtree: true });
      run();
    };
    const fail = (error: unknown) => {
      if (stopped) return;
      close?.();
      setStatus(["busy","missing","invalid","closed"].includes(String(error)) ? String(error) : "unavailable");
    };
    // Defer one turn so StrictMode's setup/cleanup probe never launches an extra process.
    timer = window.setTimeout(() => void start().catch(fail), 0);
    const dispose = () => {
      stopped = true;
      resize?.disconnect();
      overlaysChanged?.disconnect();
      clearTimeout(timer);
      close?.();
    };
    window.addEventListener("pagehide", dispose);
    return () => { window.removeEventListener("pagehide", dispose); dispose(); };
  }, [started,root,path,attempt]);

  return (
    <section className="chestnut-office" hidden={!active}>
      <header>ONLYOFFICE <span>{t("office.readOnly")}</span></header>
      <div ref={slot} className="chestnut-office-slot">
        {status !== "ready" && <div role="status">
          <strong>{path.split("/").pop()}</strong>
          <p>{t(`office.${status}`)}</p>
          {status !== "loading" && status !== "unsupported" &&
            <button type="button" onClick={() => retry(n => n+1)}>{t("office.retry")}</button>}
        </div>}
      </div>
    </section>
  );
}
