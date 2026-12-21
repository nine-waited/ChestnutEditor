import { isTauri, TauriFsAdapter } from "@chestnut/storage-adapters";
import { vaultService } from "./store.js";
import { formatNativePath } from "./vault-path-utils.js";

/** True when the pointer has left the app window. */
export function pointerLeftApp(
  clientX: number,
  clientY: number,
  width = globalThis.innerWidth,
  height = globalThis.innerHeight,
): boolean {
  return clientX < 0 || clientY < 0 || clientX >= width || clientY >= height;
}

function absoluteVaultPaths(relativePaths: string[]): string[] {
  const adapter = vaultService.getAdapter();
  if (!adapter || adapter.kind !== "tauri" || !("getAbsolutePath" in adapter)) return [];
  const tauri = adapter as TauriFsAdapter;
  return relativePaths
    .map((path) => formatNativePath(tauri.getAbsolutePath(path)))
    .filter((path) => path.length > 0);
}

/**
 * Hand the current drag to the OS so the files can be dropped on another app.
 * Call while the mouse button is still down; the shell owns the gesture until release.
 */
export function startOsFileDrag(relativePaths: string[]): void {
  if (!isTauri() || relativePaths.length === 0) return;
  const paths = absoluteVaultPaths(relativePaths);
  if (paths.length === 0) return;
  void (async () => {
    try {
      const { invoke } = await import(/* @vite-ignore */ "@tauri-apps/api/core");
      await invoke("start_file_drag", { paths });
    } catch (err) {
      console.warn("[Chestnut] start_file_drag failed:", err);
    }
  })();
}
