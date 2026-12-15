import { describe, expect, it } from "vitest";
import {
  countImportFolderFiles,
  scanImportFolder,
  type ImportDirEntry,
} from "./import-folder-plan.js";

function fakeFs(tree: Record<string, ImportDirEntry[]>) {
  return async (absPath: string) => tree[absPath] ?? [];
}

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
      children: [
        { name: "sub", absPath: "C:/docs/sub", markdown: ["C:/docs/sub/c.MD"], zip: [], children: [] },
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
