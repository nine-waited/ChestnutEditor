import {
  getDefaultMermaidDemoContent,
  getDefaultReadmeCnContent,
  getDefaultReadmeEnContent,
  type Locale,
} from "./i18n/messages.js";
import { DEFAULT_README_LOGO_FILE, defaultReadmeLogoBytes } from "./default-readme-logo.js";

export const README_EN_PATH = "README_en.md";
export const README_CN_PATH = "README_cn.md";
export const MERMAID_DEMO_PATH = "Mermaid_Demo.md";

/** `README_cn.md` → `README_cn_pic/chestnut-logo.png` (the note's own _pic folder). */
export function defaultReadmeLogoPath(readmePath: string): string {
  return `${readmePath.replace(/\.md$/i, "")}_pic/${DEFAULT_README_LOGO_FILE}`;
}

export function getDefaultReadmePathForLocale(locale: Locale): string {
  return locale === "zh-CN" ? README_CN_PATH : README_EN_PATH;
}

export function vaultDefaultNotesSeedKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
}

/** Vaults that already received sample notes, or the previous vault before this flag existed. */
export function resolveDefaultNotesSeededVaults(saved: {
  defaultNotesSeededVaults?: unknown;
  localVaultPath?: string | null;
}): string[] {
  if (Array.isArray(saved.defaultNotesSeededVaults)) {
    return [
      ...new Set(
        saved.defaultNotesSeededVaults
          .filter((path): path is string => typeof path === "string" && path.trim().length > 0)
          .map(vaultDefaultNotesSeedKey),
      ),
    ];
  }
  if (typeof saved.localVaultPath === "string" && saved.localVaultPath.trim()) {
    return [vaultDefaultNotesSeedKey(saved.localVaultPath)];
  }
  return [];
}

/**
 * Seed welcome notes only the first time a vault is initialized.
 * Later mounts (refresh / restart) must not recreate files the user deleted.
 */
export async function ensureDefaultReadme(
  exists: (path: string) => Promise<boolean>,
  write: (path: string, content: string) => Promise<void>,
  alreadySeeded = false,
  writeBinary?: (path: string, bytes: Uint8Array) => Promise<void>,
): Promise<boolean> {
  if (alreadySeeded) return false;

  let created = false;

  for (const [path, content] of [
    [README_EN_PATH, getDefaultReadmeEnContent()],
    [README_CN_PATH, getDefaultReadmeCnContent()],
  ] as const) {
    if (await exists(path)) continue;
    const logo = defaultReadmeLogoPath(path);
    if (writeBinary && !(await exists(logo))) {
      await writeBinary(logo, defaultReadmeLogoBytes());
    }
    await write(path, content);
    created = true;
  }
  if (!(await exists(MERMAID_DEMO_PATH))) {
    await write(MERMAID_DEMO_PATH, getDefaultMermaidDemoContent());
    created = true;
  }

  return created;
}

/** Pick the welcome note to open after vault mount. */
export async function resolveWelcomeReadmePath(
  locale: Locale,
  exists: (path: string) => Promise<boolean>,
): Promise<string> {
  const preferred = getDefaultReadmePathForLocale(locale);
  if (await exists(preferred)) return preferred;

  const alternate = locale === "zh-CN" ? README_EN_PATH : README_CN_PATH;
  if (await exists(alternate)) return alternate;

  if (await exists("README.md")) return "README.md";

  return preferred;
}
