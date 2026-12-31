/**
 * `<img src="data:image/...">` tags in Markdown. They stay raw HTML in the document so notes
 * are saved unchanged; only the display is an image. Attributes are read from an allowlist,
 * never injected as HTML.
 */
export interface HtmlImage {
  src: string;
  alt: string;
  title: string;
  width: string;
  height: string;
}

const IMG_TAG = /<img(?=[\s/])(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/iy;
const ATTRIBUTE = /\s([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+[;,]/i;
const DIMENSION = /^\d+(?:\.\d+)?%?$/;

const ENTITIES: Record<string, string> = { "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };

function decodeAttribute(value: string): string {
  return value.replace(/&(?:quot|#39|lt|gt|amp);/g, (entity) => ENTITIES[entity]!);
}

function encodeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The complete `<img ...>` tag starting at `pos`, or null. */
export function matchImgTag(text: string, pos = 0): string | null {
  IMG_TAG.lastIndex = pos;
  return IMG_TAG.exec(text)?.[0] ?? null;
}

/** Parse HTML that is exactly one `<img>` with an embedded image; anything else is null. */
export function parseHtmlImage(html: string): HtmlImage | null {
  const text = html.trim();
  const tag = matchImgTag(text);
  if (!tag || tag.length !== text.length) return null;

  const attrs = new Map<string, string>();
  for (const match of tag.matchAll(ATTRIBUTE)) {
    const name = match[1]!.toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeAttribute(match[2] ?? match[3] ?? match[4] ?? ""));
  }

  let src = attrs.get("src")?.trim() ?? "";
  if (!DATA_IMAGE.test(src)) return null;
  // Tools often wrap long base64 payloads over several lines.
  if (/^[^,]*;base64,/i.test(src)) src = src.replace(/\s+/g, "");

  const dimension = (name: string) => {
    const value = (attrs.get(name) ?? "").trim().replace(/px$/i, "");
    return DIMENSION.test(value) ? value : "";
  };
  return {
    src,
    alt: attrs.get("alt") ?? "",
    title: attrs.get("title") ?? "",
    width: dimension("width"),
    height: dimension("height"),
  };
}

/** Set `alt` on an `<img>` tag, leaving the rest of the source as written. */
export function setHtmlImageAlt(html: string, alt: string): string {
  const next = ` alt="${encodeAttribute(alt)}"`;
  for (const match of html.matchAll(ATTRIBUTE)) {
    if (match[1]!.toLowerCase() !== "alt") continue;
    return html.slice(0, match.index) + next + html.slice(match.index + match[0].length);
  }
  return html.replace(/<img/i, (open) => open + next);
}

/** Safe HTML for preview / export, rebuilt from the allowlisted attributes. */
export function renderHtmlImage(image: HtmlImage): string {
  return `<img${(["src", "alt", "title", "width", "height"] as const)
    .filter((name) => image[name] || name === "alt")
    .map((name) => ` ${name}="${encodeAttribute(image[name])}"`)
    .join("")}>`;
}

/** Markdown images, plus raw HTML nodes that display as an image. */
export function isImageNode(node: { type: { name: string }; attrs: Record<string, unknown> }): boolean {
  if (node.type.name === "html") return parseHtmlImage(String(node.attrs.value ?? "")) !== null;
  return node.type.name.toLowerCase().includes("image");
}
