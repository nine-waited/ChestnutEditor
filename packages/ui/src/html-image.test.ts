import { describe, expect, it } from "vitest";
import { isImageNode, matchImgTag, parseHtmlImage, renderHtmlImage, setHtmlImageAlt } from "./html-image.js";

const SRC = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

describe("parseHtmlImage", () => {
  it("reads an embedded image, including a tag wrapped over lines", () => {
    expect(parseHtmlImage(`<img\nsrc="${SRC}" alt="a &amp; b" width="120px" />`)).toEqual({
      src: SRC,
      alt: "a & b",
      title: "",
      width: "120",
      height: "",
    });
    expect(parseHtmlImage(`<IMG src='${SRC}'>`)?.src).toBe(SRC);
    expect(parseHtmlImage(`<img src="data:image/jpeg;base64,/9j/\n  4AAQSkZJRg==">`)?.src).toBe(SRC);
  });

  it("ignores everything that is not a single embedded image", () => {
    for (const html of [
      `<img src="https://example.com/a.png">`,
      `<img src="data:text/html;base64,AAAA">`,
      `<img src="javascript:alert(1)">`,
      `<image src="${SRC}">`,
      `<img src="${SRC}`,
      `<img src="${SRC}"><b>x</b>`,
      `<img data-src="${SRC}">`,
    ]) {
      expect(parseHtmlImage(html)).toBeNull();
    }
  });

  it("handles multi-megabyte payloads", () => {
    const src = `data:image/png;base64,${"A".repeat(12_000_000)}`;
    expect(parseHtmlImage(`<img src="${src}">`)?.src.length).toBe(src.length);
  });
});

describe("rendering and editing", () => {
  it("drops event handlers and escapes attribute values", () => {
    const image = parseHtmlImage(`<img src="${SRC}" onerror="alert(1)" alt='"><script>'>`)!;
    expect(renderHtmlImage(image)).toBe(`<img src="${SRC}" alt="&quot;&gt;&lt;script&gt;">`);
  });

  it("changes only alt in the source", () => {
    expect(setHtmlImageAlt(`<img src="${SRC}" alt="old" width=9>`, 'n"$&')).toBe(
      `<img src="${SRC}" alt="n&quot;$&amp;" width=9>`,
    );
    expect(setHtmlImageAlt(`<img\nsrc="${SRC}">`, "new")).toBe(`<img alt="new"\nsrc="${SRC}">`);
  });

  it("matches a tag at an offset", () => {
    expect(matchImgTag(`a <img src="${SRC}"> b`, 2)).toBe(`<img src="${SRC}">`);
    expect(matchImgTag(`a <img src="${SRC}"> b`, 0)).toBeNull();
  });

  it("treats only embedded-image HTML nodes as images", () => {
    expect(isImageNode({ type: { name: "html" }, attrs: { value: `<img src="${SRC}">` } })).toBe(true);
    expect(isImageNode({ type: { name: "html" }, attrs: { value: "<br>" } })).toBe(false);
    expect(isImageNode({ type: { name: "image-block" }, attrs: {} })).toBe(true);
  });
});
