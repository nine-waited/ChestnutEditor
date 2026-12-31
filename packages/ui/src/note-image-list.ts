import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import { extendListItemSchemaForTask } from "@milkdown/kit/preset/gfm";
import { $remark } from "@milkdown/kit/utils";

export interface MdNode {
  type: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  children?: MdNode[];
}

/**
 * A list item must start with a paragraph, but Crepe turns a lone image into a block, so an
 * empty paragraph was added in front and saved as `<br />`. Keep a leading image inside the
 * item's paragraph, and drop the empty one from notes already saved that way.
 */
export function keepListImagesInline(node: MdNode): void {
  const children = node.children;
  if (!children) return;
  if (node.type === "listItem") {
    if (children[0]?.type === "paragraph" && !children[0].children?.length && children[1]?.type === "image-block") {
      children.shift();
    }
    const first = children[0];
    if (first?.type === "image-block") {
      const { url, alt, title } = first;
      children[0] = { type: "paragraph", children: [{ type: "image", url, alt, title }] };
    }
  }
  children.forEach(keepListImagesInline);
}

const listImageRemark = $remark("remarkChestnutListImage", () => () => (tree) => keepListImagesInline(tree as MdNode));

/** Images inserted into an empty item in the editor: save without the empty paragraph. */
const listItemImageSchema = extendListItemSchemaForTask.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    toMarkdown: {
      match: base.toMarkdown.match,
      runner: (state, node) => {
        const first = node.firstChild;
        const leadingImage =
          node.childCount > 1 &&
          first?.type.name === "paragraph" &&
          first.content.size === 0 &&
          node.child(1).type.name === "image-block";
        base.toMarkdown.runner(state, leadingImage ? node.copy(node.content.cut(first.nodeSize)) : node);
      },
    },
  };
});

export const listImagePlugins: MilkdownPlugin[] = [listImageRemark, listItemImageSchema].flat();
