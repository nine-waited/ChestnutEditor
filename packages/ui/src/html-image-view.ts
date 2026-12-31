import { htmlSchema } from "@milkdown/kit/preset/commonmark";
import { DOMSerializer } from "@milkdown/kit/prose/model";
import { $view } from "@milkdown/kit/utils";
import { parseHtmlImage } from "./html-image.js";

/** Live editor: show embedded `<img>` tags as images; other HTML keeps its source text. */
export const htmlImageView = $view(htmlSchema.node, () => (node) => {
  const source = () => DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node)).dom as HTMLElement;
  const image = parseHtmlImage(String(node.attrs.value ?? ""));
  if (!image) return { dom: source() };

  const dom = document.createElement("span");
  dom.className = "chestnut-html-image";
  dom.dataset.type = "html";
  dom.dataset.value = String(node.attrs.value);
  const img = document.createElement("img");
  img.alt = image.alt;
  if (image.title) img.title = image.title;
  if (image.width) img.setAttribute("width", image.width);
  if (image.height) img.setAttribute("height", image.height);
  // Broken or truncated data: show the source so the user can see what is wrong.
  img.addEventListener("error", () => dom.replaceChildren(source()), { once: true });
  img.src = image.src;
  dom.append(img);
  return { dom, ignoreMutation: () => true };
});
