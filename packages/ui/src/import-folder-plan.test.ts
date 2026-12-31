import { describe, expect, it } from "vitest";
import {
  countImportFolderFiles,
  isImportableExcel,
  scanImportFolder,
  type ImportDirEntry,
} from "./import-folder-plan.js";

function fakeFs(tree: Record<string, ImportDirEntry[]>) {
  return async (absPath: string) => tree[absPath] ?? [];
}

describe("isImportableExcel", () => {
  it("matches .xlsx regardless of case and skips Office lock files", () => {
    expect(isImportableExcel("C:/docs/budget.xlsx")).toBe(true);
    expect(isImportableExcel("D:\\sheet.XLSX")).toBe(true);
    expect(isImportableExcel("~$budget.xlsx")).toBe(false);
    expect(isImportableExcel("C:/docs/~$budget.XLSX")).toBe(false);
    expect(isImportableExcel("C:/docs/budget.xls")).toBe(false);
    expect(isImportableExcel("C:/docs/note.md")).toBe(false);
  });
});

describe("scanImportFolder", () => {
  it("collects markdown and zip recursively and keeps folder structure", async () => {
    const list = fakeFs({
      "C:/docs": [
        { name: "a.md", kind: "file" },
        { name: "b.zip", kind: "file" },
        { name: "pic.png", kind: "file" },
        { name: "sub", kind: "directory" },
      ],
      "C:/docs/sub": [{ name: "c.MD", kind: "file" }],
    });

    const node = await scanImportFolder("C:/docs", list);
    expect(node).toEqual({
      name: "docs",
      absPath: "C:/docs",
      markdown: ["C:/docs/a.md"],
      zip: ["C:/docs/b.zip"],
      excel: [],
      children: [
        {
          name: "sub",
          absPath: "C:/docs/sub",
          markdown: ["C:/docs/sub/c.MD"],
          zip: [],
          excel: [],
          children: [],
        },
      ],
    });
    expect(countImportFolderFiles(node!)).toBe(3);
  });

  it("collects excel workbooks and skips Office lock files", async () => {
    const list = fakeFs({
      "C:/docs": [
        { name: "budget.xlsx", kind: "file" },
        { name: "Sheet.XLSX", kind: "file" },
        { name: "~$budget.xlsx", kind: "file" },
        { name: "old.xls", kind: "file" },
        { name: "sub", kind: "directory" },
      ],
      "C:/docs/sub": [{ name: "nested.xlsx", kind: "file" }],
    });

    const node = await scanImportFolder("C:/docs", list);
    expect(node).toEqual({
      name: "docs",
      absPath: "C:/docs",
      markdown: [],
      zip: [],
      excel: ["C:/docs/budget.xlsx", "C:/docs/Sheet.XLSX"],
      children: [
        {
          name: "sub",
          absPath: "C:/docs/sub",
          markdown: [],
          zip: [],
          excel: ["C:/docs/sub/nested.xlsx"],
          children: [],
        },
      ],
    });
    expect(countImportFolderFiles(node!)).toBe(3);
  });

  it("skips note image, hidden and vendor folders", async () => {
    const list = fakeFs({
      "C:/docs": [
        { name: "a_pic", kind: "directory" },
        { name: ".git", kind: "directory" },
        { name: "node_modules", kind: "directory" },
        { name: "note.md", kind: "file" },
      ],
      "C:/docs/a_pic": [{ name: "x.md", kind: "file" }],
      "C:/docs/.git": [{ name: "HEAD.md", kind: "file" }],
      "C:/docs/node_modules": [{ name: "readme.md", kind: "file" }],
    });

    const node = await scanImportFolder("C:/docs", list);
    expect(node?.children).toEqual([]);
    expect(node?.markdown).toEqual(["C:/docs/note.md"]);
  });

  it("returns null when nothing can be imported", async () => {
    const list = fakeFs({
      "D:\\empty": [{ name: "img", kind: "directory" }],
      "D:\\empty\\img": [{ name: "a.png", kind: "file" }],
    });
    expect(await scanImportFolder("D:\\empty", list)).toBeNull();
  });
});
