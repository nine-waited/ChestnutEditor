import { describe, expect, it } from "vitest";
import { imageBlockAlt } from "./note-image-alt.js";

describe("imageBlockAlt", () => {
  it("keeps the author's text, even after a resize", () => {
    expect(imageBlockAlt("架构图", 1)).toBe("架构图");
    expect(imageBlockAlt("架构图", 0.5)).toBe("架构图");
  });

  it("does not add a ratio to an image that was not resized", () => {
    expect(imageBlockAlt("", 1)).toBe("");
    expect(imageBlockAlt("1.00", 1)).toBe("1.00");
    expect(imageBlockAlt("2024", 2024)).toBe("2024");
    expect(imageBlockAlt("0", 1)).toBe("0");
  });

  it("saves a changed ratio when there is no text", () => {
    expect(imageBlockAlt("", 0.5)).toBe("0.50");
    expect(imageBlockAlt("1.00", 0.75)).toBe("0.75");
  });
});
