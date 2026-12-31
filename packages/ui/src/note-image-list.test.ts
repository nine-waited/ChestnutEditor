import { describe, expect, it } from "vitest";
import { keepListImagesInline, type MdNode } from "./note-image-list.js";

const block = { type: "image-block", url: "a.png", alt: "图", title: null };
const inline = { type: "paragraph", children: [{ type: "image", url: "a.png", alt: "图", title: null }] };
const text = { type: "paragraph", children: [{ type: "text" }] };
const run = (children: MdNode[]) => {
  const tree: MdNode = { type: "root", children: [{ type: "list", children: [{ type: "listItem", children }] }] };
  keepListImagesInline(tree);
  return tree.children![0]!.children![0]!.children;
};

describe("keepListImagesInline", () => {
  it("keeps a leading image in the item's paragraph", () => {
    expect(run([{ ...block }, text])).toEqual([inline, text]);
  });

  it("drops the empty paragraph left by earlier saves", () => {
    expect(run([{ type: "paragraph", children: [] }, { ...block }])).toEqual([inline]);
  });

  it("leaves images after text, and outside lists, as blocks", () => {
    expect(run([text, { ...block }])).toEqual([text, block]);
    const tree = { type: "root", children: [{ ...block }] };
    keepListImagesInline(tree);
    expect(tree.children).toEqual([block]);
  });
});
