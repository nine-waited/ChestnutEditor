import { describe, expect, it } from "vitest";
import { assertOfficeUsesBinaryIo, isOffice } from "./types.js";

describe("isOffice", () => {
  it("matches docx, xlsx, and pptx regardless of case", () => {
    expect(isOffice("notes/a.docx")).toBe(true);
    expect(isOffice("sheet.XLSX")).toBe(true);
    expect(isOffice("deck.Pptx")).toBe(true);
  });

  it("rejects other office-like and document extensions", () => {
    expect(isOffice("notes/a.doc")).toBe(false);
    expect(isOffice("notes/a.xls")).toBe(false);
    expect(isOffice("notes/a.ppt")).toBe(false);
    expect(isOffice("notes/a.pdf")).toBe(false);
    expect(isOffice("notes/a.md")).toBe(false);
    expect(isOffice("notes/docx")).toBe(false);
  });
});

describe("assertOfficeUsesBinaryIo", () => {
  it("throws for office paths and allows other files", () => {
    expect(() => assertOfficeUsesBinaryIo("a.docx")).toThrow(/binary I\/O/);
    expect(() => assertOfficeUsesBinaryIo("a.md")).not.toThrow();
    expect(() => assertOfficeUsesBinaryIo("a.pdf")).not.toThrow();
  });
});
