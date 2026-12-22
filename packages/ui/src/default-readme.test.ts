import { describe, expect, it } from "vitest";
import {
  MERMAID_DEMO_PATH,
  README_CN_PATH,
  README_EN_PATH,
  cnWelcomeLogoBlankParagraphsToAdd,
  ensureCnWelcomeReadmeTrailingBlankLines,
  ensureDefaultReadme,
  prepareTourReadme,
  resolveDefaultNotesSeededVaults,
  vaultDefaultNotesSeedKey,
  welcomeReadmeContentFor,
} from "./default-readme.js";

describe("vaultDefaultNotesSeedKey", () => {
  it("normalizes slashes and trailing slash", () => {
    expect(vaultDefaultNotesSeedKey("C:\\Users\\me\\.chestnut\\")).toBe("c:/users/me/.chestnut");
  });
});

describe("resolveDefaultNotesSeededVaults", () => {
  it("is empty on a fresh install", () => {
    expect(resolveDefaultNotesSeededVaults({})).toEqual([]);
  });

  it("treats the previous vault as already seeded when the flag is missing", () => {
    expect(
      resolveDefaultNotesSeededVaults({ localVaultPath: "C:\\Users\\me\\.chestnut" }),
    ).toEqual(["c:/users/me/.chestnut"]);
  });

  it("uses the explicit seeded list when present", () => {
    expect(
      resolveDefaultNotesSeededVaults({
        localVaultPath: "C:/old",
        defaultNotesSeededVaults: ["C:/vault/a", "C:\\vault\\a"],
      }),
    ).toEqual(["c:/vault/a"]);
  });
});

describe("ensureDefaultReadme", () => {
  it("writes missing sample notes on first init", async () => {
    const written: string[] = [];
    const created = await ensureDefaultReadme(
      async () => false,
      async (path) => {
        written.push(path);
      },
    );
    expect(created).toBe(true);
    expect(written).toEqual([README_EN_PATH, README_CN_PATH, MERMAID_DEMO_PATH]);
  });

  it("puts the logo in each welcome note's _pic folder", async () => {
    const binaries: Array<{ path: string; size: number }> = [];
    await ensureDefaultReadme(
      async () => false,
      async () => {},
      false,
      async (path, bytes) => {
        binaries.push({ path, size: bytes.length });
      },
    );
    expect(binaries.map((item) => item.path)).toEqual([
      "README_en_pic/chestnut-logo.svg",
      "README_cn_pic/chestnut-logo.svg",
    ]);
    expect(binaries.every((item) => item.size > 100 && item.size < 4096)).toBe(true);
  });

  it("does not recreate notes after the vault has already been seeded", async () => {
    const written: string[] = [];
    const created = await ensureDefaultReadme(
      async () => false,
      async (path) => {
        written.push(path);
      },
      true,
    );
    expect(created).toBe(false);
    expect(written).toEqual([]);
  });

  it("does not overwrite sample notes that already exist", async () => {
    const written: string[] = [];
    const created = await ensureDefaultReadme(
      async () => true,
      async (path) => {
        written.push(path);
      },
    );
    expect(created).toBe(false);
    expect(written).toEqual([]);
  });
});

describe("cnWelcomeLogoBlankParagraphsToAdd", () => {
  it("asks for three blank lines under the README_cn logo only", () => {
    const logo = { logo: true, emptyParagraph: false };
    const empty = { logo: false, emptyParagraph: true };
    const text = { logo: false, emptyParagraph: false };
    expect(cnWelcomeLogoBlankParagraphsToAdd("README_cn(2).md", [text, logo])).toBe(3);
    expect(cnWelcomeLogoBlankParagraphsToAdd("README_cn.md", [logo, empty])).toBe(2);
    expect(cnWelcomeLogoBlankParagraphsToAdd("README_cn.md", [logo, empty, empty, empty])).toBe(0);
    expect(cnWelcomeLogoBlankParagraphsToAdd("README_en.md", [logo])).toBe(0);
    expect(cnWelcomeLogoBlankParagraphsToAdd("README_cn.md", [logo, text])).toBe(0);
  });
});

describe("ensureCnWelcomeReadmeTrailingBlankLines", () => {
  it("restores three blank lines only for README_cn notes whose last line is the logo", () => {
    const logo = "![Chestnut](README_cn_pic/chestnut-logo.svg)\n";
    expect(ensureCnWelcomeReadmeTrailingBlankLines("README_cn.md", logo)).toBe(
      "![Chestnut](README_cn_pic/chestnut-logo.svg)\n\n\n",
    );
    expect(ensureCnWelcomeReadmeTrailingBlankLines("notes/other.md", logo)).toBe(logo);
    expect(ensureCnWelcomeReadmeTrailingBlankLines("README_en.md", logo)).toBe(logo);
    expect(ensureCnWelcomeReadmeTrailingBlankLines("README_cn.md", `${logo}more\n`)).toBe(`${logo}more\n`);
    const escaped = "![1.00](README_cn\\(2\\)_pic/chestnut-logo.svg)\n";
    expect(ensureCnWelcomeReadmeTrailingBlankLines("README_cn(2).md", escaped)).toBe(
      "![1.00](README_cn\\(2\\)_pic/chestnut-logo.svg)\n\n\n",
    );
    expect(
      ensureCnWelcomeReadmeTrailingBlankLines(
        "README_cn(2).md",
        "![1.00](README_cn\\(2\\)_pic/chestnut-logo.svg)\n\n<br />\n",
      ),
    ).toBe("![1.00](README_cn\\(2\\)_pic/chestnut-logo.svg)\n\n\n");
  });
});

describe("prepareTourReadme", () => {
  function fakeVault(files: Record<string, string>) {
    const binaries: string[] = [];
    return {
      files,
      binaries,
      exists: async (path: string) =>
        path in files || binaries.includes(path) || Object.keys(files).some((f) => f.startsWith(`${path}/`)),
      read: async (path: string) => files[path] ?? "",
      write: async (path: string, content: string) => {
        files[path] = content;
      },
      writeBinary: async (path: string) => {
        binaries.push(path);
      },
    };
  }

  it("creates README_cn.md with its logo when missing", async () => {
    const vault = fakeVault({});
    const path = await prepareTourReadme("zh-CN", vault.exists, vault.read, vault.write, vault.writeBinary);
    expect(path).toBe(README_CN_PATH);
    expect(vault.binaries).toEqual(["README_cn_pic/chestnut-logo.svg"]);
    expect(vault.files[README_CN_PATH]!.endsWith("![Chestnut](README_cn_pic/chestnut-logo.svg)\n\n\n")).toBe(true);
    expect(vault.files[README_CN_PATH]!.endsWith("\n\n\n\n")).toBe(false);
  });

  it("puts the three blank lines back when the editor dropped them", async () => {
    const stripped = `${welcomeReadmeContentFor("zh-CN", README_CN_PATH).trimEnd()}\n`;
    const vault = fakeVault({
      [README_CN_PATH]: stripped,
      "README_cn_pic/chestnut-logo.svg": "<svg/>",
    });
    const path = await prepareTourReadme("zh-CN", vault.exists, vault.read, vault.write, vault.writeBinary);
    expect(path).toBe(README_CN_PATH);
    expect(vault.files[README_CN_PATH]).toBe(`${stripped.trimEnd()}\n\n\n`);
  });

  it("does not reuse a welcome note whose logo line was removed", async () => {
    const vault = fakeVault({
      [README_CN_PATH]: welcomeReadmeContentFor("zh-CN", README_CN_PATH).replace(/^!\[.*$/m, ""),
      "README_cn_pic/chestnut-logo.svg": "<svg/>",
    });
    const path = await prepareTourReadme("zh-CN", vault.exists, vault.read, vault.write, vault.writeBinary);
    expect(path).toBe("README_cn(1).md");
    expect(vault.files[path]).toContain("README_cn(1)_pic/chestnut-logo.svg");
  });

  it("reuses an untouched welcome note", async () => {
    const vault = fakeVault({
      [README_CN_PATH]: welcomeReadmeContentFor("zh-CN", README_CN_PATH).replace(/\n/g, "\r\n"),
      "README_cn_pic/chestnut-logo.svg": "<svg/>",
    });
    const path = await prepareTourReadme("zh-CN", vault.exists, vault.read, vault.write, vault.writeBinary);
    expect(path).toBe(README_CN_PATH);
    expect(vault.binaries).toEqual([]);
  });

  it("still reuses the note after the editor re-serialized it", async () => {
    const path = "README_cn(1).md";
    const reformatted = welcomeReadmeContentFor("zh-CN", path)
      .replace(/^!\[Chestnut\]\(<([^>]+)>\)/m, (_, src: string) => `![1.00](${src.replace(/[()]/g, "\\$&")})`)
      .replace(/^- /gm, "* ")
      .replace(/\n\* /g, "\n\n* ");
    const vault = fakeVault({
      [README_CN_PATH]: "my notes",
      [path]: reformatted,
      "README_cn(1)_pic/chestnut-logo.svg": "<svg/>",
    });
    expect(await prepareTourReadme("zh-CN", vault.exists, vault.read, vault.write, vault.writeBinary)).toBe(path);
    expect(vault.binaries).toEqual([]);
  });

  it("writes README_cn(N).md instead of overwriting edited notes or existing _pic folders", async () => {
    const vault = fakeVault({
      [README_CN_PATH]: "my notes",
      "README_cn(1)_pic/photo.png": "x",
    });
    const path = await prepareTourReadme("zh-CN", vault.exists, vault.read, vault.write, vault.writeBinary);
    expect(path).toBe("README_cn(2).md");
    expect(vault.files[README_CN_PATH]).toBe("my notes");
    expect(vault.binaries).toEqual(["README_cn(2)_pic/chestnut-logo.svg"]);
    const content = vault.files["README_cn(2).md"]!;
    expect(content.endsWith("![Chestnut](<README_cn(2)_pic/chestnut-logo.svg>)\n\n\n")).toBe(true);
    expect(content).toContain("`README_cn(2)_pic/`");
    expect(content).not.toContain("README_cn_pic/");
  });
});
