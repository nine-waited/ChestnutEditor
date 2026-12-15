import { describe, expect, it } from "vitest";
import { parseOsDragEvent } from "@chestnut/storage-adapters";
import { dropTargetPathLabel, importDirForTreeRow, osDragClientPoint } from "./file-drop-target.js";

describe("importDirForTreeRow", () => {
  it("uses a folder row directly and a file row's parent", () => {
    expect(importDirForTreeRow("Omni/携程优化", "directory")).toBe("Omni/携程优化");
    expect(importDirForTreeRow("Omni/携程优化/a.md", "file")).toBe("Omni/携程优化");
    expect(importDirForTreeRow("a.md", "file")).toBe("");
  });

  it("climbs out of note image and export folders", () => {
    expect(importDirForTreeRow("Omni/Note_pic", "directory")).toBe("Omni");
    expect(importDirForTreeRow("Omni/Note_pic/x.png", "file")).toBe("Omni");
    expect(importDirForTreeRow("target", "directory")).toBe("");
    expect(importDirForTreeRow("target/Note.zip", "file")).toBe("");
  });
});

describe("dropTargetPathLabel", () => {
  it("joins vault path segments for display", () => {
    expect(dropTargetPathLabel("Omni Optimization/携程优化")).toBe("Omni Optimization / 携程优化");
    expect(dropTargetPathLabel("")).toBe("");
  });
});

describe("osDragClientPoint", () => {
  it("converts physical pixels to CSS pixels", () => {
    expect(osDragClientPoint({ x: 350, y: 175 }, 1.75)).toEqual({ x: 200, y: 100 });
    expect(osDragClientPoint({ x: 10, y: 20 }, 0)).toEqual({ x: 10, y: 20 });
  });
});

describe("parseOsDragEvent", () => {
  it("maps Tauri drag phases", () => {
    expect(parseOsDragEvent({ type: "enter", paths: ["C:\\a.md"], position: { x: 1, y: 2 } })).toEqual({
      type: "enter",
      paths: ["C:\\a.md"],
      position: { x: 1, y: 2 },
    });
    expect(parseOsDragEvent({ type: "over", position: { x: 3, y: 4 } })).toEqual({
      type: "over",
      position: { x: 3, y: 4 },
    });
    expect(parseOsDragEvent({ type: "leave" })).toEqual({ type: "leave" });
    expect(parseOsDragEvent({ type: "drop", paths: ["C:\\a.md"] })).toEqual({
      type: "drop",
      paths: ["C:\\a.md"],
      position: null,
    });
    expect(parseOsDragEvent({ paths: [] })).toBeNull();
  });
});
