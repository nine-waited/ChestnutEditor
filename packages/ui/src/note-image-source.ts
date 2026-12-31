import { SchemaReady, prosePluginsCtx } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import type { Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $nodeSchema, getMarkdown, markdownToSlice } from "@milkdown/kit/utils";
import { syncImageCaptionDom } from "./note-image-caption.js";

const LINE_NODE = "chestnut_image_source";
const META = "chestnut-image-source";

interface SourceLineState {
  /** Position of the source line; the image block follows it directly. */
  linePos: number;
  /** The image itself is selected (toolbar shown); keep the line while either has focus. */
  imageFocused: boolean;
}

type SourceLineMeta = SourceLineState | { imageFocused: boolean } | null;

const pluginKey = new PluginKey<SourceLineState | null>(META);

/**
 * Editable `![alt](src)` line shown above a clicked image. It never reaches Markdown:
 * saving while it is open writes the note unchanged.
 */
export const imageSourceLineSchema = $nodeSchema(LINE_NODE, () => ({
  content: "text*",
  group: "block",
  marks: "",
  code: true,
  defining: true,
  selectable: false,
  parseDOM: [],
  toDOM: () => ["p", { class: "chestnut-image-source-line", spellcheck: "false" }, 0],
  parseMarkdown: {
    match: () => false,
    runner: () => {},
  },
  toMarkdown: {
    match: (node) => node.type.name === LINE_NODE,
    runner: () => {},
  },
}));

function isImageBlock(node: Node | null | undefined): boolean {
  return !!node && node.isBlock && node.type.name.toLowerCase().includes("image");
}

function lineAt(doc: Node, state: SourceLineState | null): { line: Node; imagePos: number; image: Node } | null {
  if (!state) return null;
  const line = doc.nodeAt(state.linePos);
  if (!line || line.type.name !== LINE_NODE) return null;
  const imagePos = state.linePos + line.nodeSize;
  const image = doc.nodeAt(imagePos);
  if (!image || !isImageBlock(image)) return null;
  return { line, imagePos, image };
}

function selectionInLine(state: EditorState, linePos: number, line: Node): boolean {
  const { from, to } = state.selection;
  return linePos < from && to < linePos + line.nodeSize;
}

/** The image the source line currently parses to, or null while it is not a valid image. */
function parseImageSource(ctx: Ctx, text: string, imageType: Node["type"]): Node | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const slice = markdownToSlice(trimmed)(ctx);
    const first = slice.content.childCount === 1 ? slice.content.firstChild : null;
    return first && first.type === imageType ? first : null;
  } catch {
    return null;
  }
}

function removeLine(tr: Transaction, linePos: number, line: Node): void {
  tr.delete(linePos, linePos + line.nodeSize);
}

/** Insert the source line above the image block at `imagePos` (or refocus an existing one). */
export function showImageSource(ctx: Ctx, view: EditorView, imagePos: number): void {
  const state = view.state;
  const current = pluginKey.getState(state) ?? null;
  const open = lineAt(state.doc, current);
  if (open && open.imagePos === imagePos) {
    view.dispatch(state.tr.setMeta(META, { imageFocused: true } satisfies SourceLineMeta).setMeta("addToHistory", false));
    return;
  }
  const image = state.doc.nodeAt(imagePos);
  if (!image || !isImageBlock(image)) return;
  // Embedded data can be megabytes of base64; a source line would bury the note.
  if (/^data:/i.test(String(image.attrs.src ?? ""))) return;
  const source = getMarkdown({ from: imagePos, to: imagePos + image.nodeSize })(ctx)?.trim();
  if (!source) return;
  const lineType = state.schema.nodes[LINE_NODE];
  if (!lineType) return;

  const tr = state.tr;
  if (open) removeLine(tr, current!.linePos, open.line);
  const at = tr.mapping.map(imagePos);
  tr.insert(at, lineType.create(null, state.schema.text(source)));
  view.dispatch(
    tr.setMeta(META, { linePos: at, imageFocused: true } satisfies SourceLineMeta).setMeta("addToHistory", false),
  );
}

/** The image lost its selection; the line goes away unless the caret is in it. */
export function blurImageSource(view: EditorView): void {
  if (!pluginKey.getState(view.state)) return;
  view.dispatch(view.state.tr.setMeta(META, { imageFocused: false } satisfies SourceLineMeta).setMeta("addToHistory", false));
}

function closeLineTransaction(state: EditorState, placeCaretAfterImage: boolean): Transaction | null {
  const current = pluginKey.getState(state) ?? null;
  const open = lineAt(state.doc, current);
  if (!current || !open) return null;
  const tr = state.tr;
  removeLine(tr, current.linePos, open.line);
  if (placeCaretAfterImage) {
    const after = tr.mapping.map(open.imagePos + open.image.nodeSize);
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(after, tr.doc.content.size))));
  }
  return tr.setMeta(META, null).setMeta("addToHistory", false);
}

/** Close the source line now, before the image is changed from outside it. */
export function closeImageSource(view: EditorView): void {
  const tr = closeLineTransaction(view.state, false);
  if (tr) view.dispatch(tr);
}

function createImageSourcePlugin(ctx: Ctx): Plugin<SourceLineState | null> {
  let pointerDown = false;
  let editorView: EditorView | null = null;

  const syncCaption = (view: EditorView, imagePos: number) => {
    const image = view.state.doc.nodeAt(imagePos);
    const dom = view.nodeDOM(imagePos);
    const img = dom instanceof HTMLElement ? dom.querySelector("img") : null;
    if (!image || !img) return;
    syncImageCaptionDom(img, String(image.attrs.caption ?? ""));
  };

  return new Plugin<SourceLineState | null>({
    key: pluginKey,
    view(view) {
      editorView = view;
      const doc = view.dom.ownerDocument;
      // Decide on removal once the press ends so content does not shift under the pointer.
      // Document capture runs before the image click handler blurs the image.
      const onPointerDown = (event: PointerEvent) => {
        if (event.button === 0) pointerDown = true;
      };
      const onPointerUp = () => {
        if (!pointerDown) return;
        pointerDown = false;
        if (!editorView || !pluginKey.getState(editorView.state)) return;
        editorView.dispatch(editorView.state.tr.setMeta("addToHistory", false));
      };
      doc.addEventListener("pointerdown", onPointerDown, true);
      doc.addEventListener("pointerup", onPointerUp, true);
      doc.addEventListener("pointercancel", onPointerUp, true);
      return {
        update(view, prev) {
          const open = lineAt(view.state.doc, pluginKey.getState(view.state) ?? null);
          if (open && view.state.doc !== prev.doc) syncCaption(view, open.imagePos);
        },
        destroy() {
          doc.removeEventListener("pointerdown", onPointerDown, true);
          doc.removeEventListener("pointerup", onPointerUp, true);
          doc.removeEventListener("pointercancel", onPointerUp, true);
          editorView = null;
        },
      };
    },
    state: {
      init: () => null,
      apply(tr, value, _old, newState) {
        const meta = tr.getMeta(META) as SourceLineMeta | undefined;
        let next = value;
        if (meta === null) next = null;
        else if (meta && "linePos" in meta) next = meta;
        else {
          if (next && tr.docChanged) next = { ...next, linePos: tr.mapping.map(next.linePos, 1) };
          if (next && meta) next = { ...next, imageFocused: meta.imageFocused };
        }
        if (next && !lineAt(newState.doc, next)) next = null;
        return next;
      },
    },
    props: {
      handleKeyDown(view, event) {
        const current = pluginKey.getState(view.state) ?? null;
        const open = lineAt(view.state.doc, current);
        if (!current || !open || !selectionInLine(view.state, current.linePos, open.line)) return false;
        const { from, to } = view.state.selection;
        // Joining would move the source text into a real paragraph that gets saved.
        if (event.key === "Backspace" && from === to && from === current.linePos + 1) return true;
        if (event.key === "Delete" && from === to && to === current.linePos + open.line.nodeSize - 1) return true;
        if (event.key !== "Enter" && event.key !== "Escape") return false;
        event.preventDefault();
        const tr = closeLineTransaction(view.state, true);
        if (tr) view.dispatch(tr);
        return true;
      },
    },
    appendTransaction(transactions, _old, newState) {
      const current = pluginKey.getState(newState) ?? null;
      const open = lineAt(newState.doc, current);
      if (!current || !open) {
        if (!transactions.some((tr) => tr.docChanged)) return null;
        // A line detached from its image (e.g. the image was deleted): drop it.
        const stray: Array<{ pos: number; size: number }> = [];
        newState.doc.forEach((node, pos) => {
          if (node.type.name === LINE_NODE) stray.push({ pos, size: node.nodeSize });
        });
        if (!stray.length) return null;
        const tr = newState.tr;
        for (const item of stray.reverse()) tr.delete(item.pos, item.pos + item.size);
        return tr.setMeta(META, null).setMeta("addToHistory", false);
      }
      if (!current.imageFocused && !pointerDown && !selectionInLine(newState, current.linePos, open.line)) {
        return closeLineTransaction(newState, false);
      }
      if (!transactions.some((tr) => tr.docChanged)) return null;
      // Same as editing the image link on the source page: the image follows the line.
      const parsed = parseImageSource(ctx, open.line.textContent, open.image.type);
      if (!parsed) return null;
      const attrs = { ...open.image.attrs, ...parsed.attrs };
      if (Object.keys(attrs).every((key) => attrs[key] === open.image.attrs[key])) return null;
      return newState.tr.setNodeMarkup(open.imagePos, undefined, attrs);
    },
  });
}

export const imageSourceLinePlugin: MilkdownPlugin[] = [
  imageSourceLineSchema,
  ((ctx) => async () => {
    await ctx.wait(SchemaReady);
    const plugin = createImageSourcePlugin(ctx);
    ctx.update(prosePluginsCtx, (plugins) => [plugin, ...plugins]);
    return () => {
      ctx.update(prosePluginsCtx, (plugins) => plugins.filter((item) => item !== plugin));
    };
  }) as MilkdownPlugin,
].flat();
