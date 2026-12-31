import { imageBlockSchema } from "@milkdown/kit/component/image-block";

/**
 * Alt text to save for an image block. Crepe keeps its resize ratio in the alt slot, which
 * replaced the author's text with "1.00"; write a ratio only when the image was really resized
 * and there is no text to lose.
 */
export function imageBlockAlt(alt: string, ratio: number): string {
  const stored = alt.trim() ? Number(alt) : 1;
  if (Number.isNaN(stored) || (stored || 1) === ratio) return alt;
  return ratio.toFixed(2);
}

/** Crepe's image block, remembering the alt text it was parsed from. */
export const imageBlockAltSchema = imageBlockSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    attrs: { ...base.attrs, alt: { default: "", validate: "string" } },
    parseDOM: base.parseDOM?.map((rule) => ({
      ...rule,
      getAttrs: (dom: HTMLElement) => {
        const attrs = rule.getAttrs?.(dom);
        return attrs ? { ...attrs, alt: dom.getAttribute("alt") ?? "" } : (attrs ?? null);
      },
    })),
    parseMarkdown: {
      match: base.parseMarkdown.match,
      runner: (state, node, type) => {
        const alt = typeof node.alt === "string" ? node.alt : "";
        state.addNode(type, {
          src: node.url as string,
          caption: (node.title as string | null) ?? "",
          ratio: Number(alt || 1) || 1,
          alt,
        });
      },
    },
    toMarkdown: {
      match: base.toMarkdown.match,
      runner: (state, node) => {
        state.openNode("paragraph");
        state.addNode("image", undefined, undefined, {
          title: node.attrs.caption,
          url: node.attrs.src,
          alt: imageBlockAlt(String(node.attrs.alt), Number(node.attrs.ratio)),
        });
        state.closeNode();
      },
    },
  };
});
