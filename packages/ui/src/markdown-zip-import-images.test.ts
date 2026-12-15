import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";

const vault = vi.hoisted(() => ({
  written: new Map<string, string>(),
  binaries: [] as string[],
}));

vi.mock("./store.js", () => ({
  vaultService: {
    createNote: async (dir: string, title: string) => (dir ? `${dir}/${title}.md` : `${title}.md`),
    write: async (path: string, content: string) => {
      vault.written.set(path, content);
    },
    writeBinary: async (path: string) => {
      vault.binaries.push(path);
    },
  },
}));

vi.mock("./markdown-remote-images.js", () => ({
  fetchMarkdownImageBytes: async (url: string) => {
    if (url.includes("broken")) throw new Error("HTTP 404");
    return new Uint8Array([7]);
  },
}));

const { createImportImageStats, importMarkdownNotesFromZipBytes } = await import("./markdown-zip-import.js");

async function zipBytes(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files)) zip.file(name, data);
  return zip.generateAsync({ type: "uint8array" });
}

describe("importMarkdownNotesFromZipBytes image failures", () => {
  beforeEach(() => {
    vault.written.clear();
    vault.binaries.length = 0;
  });

  it("keeps importing when images are missing or downloads fail, and counts them", async () => {
    const bytes = await zipBytes({
      "Note/Note.md": [
        "![ok](cover.png)",
        "![gone](missing.png)",
        "![web](https://example.com/a.png)",
        "![dead](https://example.com/broken.png)",
      ].join("\n"),
      "Note/cover.png": new Uint8Array([1]),
      "Other.md": "plain",
    });
    const stats = createImportImageStats();

    const notes = await importMarkdownNotesFromZipBytes(bytes, "inbox", undefined, stats);

    expect(notes).toEqual(["inbox/Note.md", "inbox/Other.md"]);
    expect(stats.missingImages).toBe(2);
    expect(vault.binaries).toHaveLength(2);
    const content = vault.written.get("inbox/Note.md") ?? "";
    expect(content).toContain("missing.png");
    expect(content).toContain("https://example.com/broken.png");
    expect(content).not.toContain("](cover.png)");
    expect(content).not.toContain("https://example.com/a.png");
  });
});
