import { formatImageMarkdown } from "@chestnut/core";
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

/** `README_cn.md` → `README_cn_pic/chestnut-logo.svg` (the note's own _pic folder). */
export function defaultReadmeLogoPath(readmePath: string): string {
  return `${readmePath.replace(/\.md$/i, "")}_pic/${DEFAULT_README_LOGO_FILE}`;
}

/** Welcome note content for `readmePath`, with the logo link and `_pic` mentions pointing at its own folder. */
export function welcomeReadmeContentFor(locale: Locale, readmePath: string): string {
  const base = getDefaultReadmePathForLocale(locale).replace(/\.md$/i, "");
  const stem = readmePath.replace(/\.md$/i, "");
  const content = locale === "zh-CN" ? getDefaultReadmeCnContent() : getDefaultReadmeEnContent();
  if (stem === base) return content;
  return content
    .replace(
      `![Chestnut](${defaultReadmeLogoPath(`${base}.md`)})`,
      formatImageMarkdown(defaultReadmeLogoPath(readmePath), "Chestnut"),
    )
    .replaceAll(`\`${base}_pic/\``, `\`${stem}_pic/\``);
}

const CN_WELCOME_README_RE = /^README_cn(?:\(\d+\))?\.md$/i;
const TRAILING_CN_LOGO_RE = /!\[[^\]]*\]\([^\n]*chestnut-logo\.svg[^\n]*\)\s*$/;
const CN_WELCOME_LOGO_BLANK_LINES = 3;

export function isCnWelcomeReadmePath(path: string): boolean {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? path;
  return CN_WELCOME_README_RE.test(name);
}

/** How many empty paragraphs to add so the README_cn logo is followed by three blank lines. */
export function cnWelcomeLogoBlankParagraphsToAdd(
  path: string,
  blocks: Array<{ logo: boolean; emptyParagraph: boolean }>,
): number {
  if (!isCnWelcomeReadmePath(path) || blocks.length === 0) return 0;
  let trailingEmpty = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.emptyParagraph) {
      trailingEmpty++;
      continue;
    }
    if (!block.logo) return 0;
    return Math.max(0, CN_WELCOME_LOGO_BLANK_LINES - trailingEmpty);
  }
  return 0;
}

/** Live editor drops trailing blank lines; keep three blank lines under the README_cn logo. */
export function ensureCnWelcomeReadmeTrailingBlankLines(path: string, content: string): string {
  if (!isCnWelcomeReadmePath(path)) return content;
  const nl = content.includes("\r\n") ? "\r\n" : "\n";
  // Focused empty paragraphs can serialize as `<br />`; keep the logo as the last content line.
  const body = content.replace(/(?:<br\s*\/?>|\s)+$/gi, "");
  if (!TRAILING_CN_LOGO_RE.test(body)) return content;
  const next = `${body}${nl}${nl}${nl}`;
  return next === content ? content : next;
}

/**
 * Same wording, ignoring Markdown formatting: opening a note re-serializes it
 * (list markers, blank lines, image alt / link escaping).
 */
function sameText(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("!["))
      .join("")
      .replace(/[\s*\-#>`\\]/g, "");
  return norm(a) === norm(b);
}

/**
 * Welcome note for the tour: reuse an untouched `README_cn.md` / `README_cn(N).md`,
 * otherwise write the next free `README_cn(N).md` with its logo. Never overwrites user files.
 */
export async function prepareTourReadme(
  locale: Locale,
  exists: (path: string) => Promise<boolean>,
  read: (path: string) => Promise<string>,
  write: (path: string, content: string) => Promise<void>,
  writeBinary: (path: string, bytes: Uint8Array) => Promise<void>,
): Promise<string> {
  const base = getDefaultReadmePathForLocale(locale).replace(/\.md$/i, "");
  for (let n = 0; ; n++) {
    const path = n === 0 ? `${base}.md` : `${base}(${n}).md`;
    const logo = defaultReadmeLogoPath(path);
    const content = welcomeReadmeContentFor(locale, path);
    if (await exists(path)) {
      if (await exists(logo)) {
        const current = await read(path);
        if (current.includes(DEFAULT_README_LOGO_FILE) && sameText(current, content)) {
          // Live editor drops trailing blank lines; put the three lines under the README_cn logo back.
          if (locale === "zh-CN") {
            const next = ensureCnWelcomeReadmeTrailingBlankLines(path, current);
            if (next !== current) await write(path, next);
          }
          return path;
        }
      }
      continue;
    }
    if (await exists(`${path.replace(/\.md$/i, "")}_pic`)) continue;
    await writeBinary(logo, defaultReadmeLogoBytes());
    await write(path, content);
    return path;
  }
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
