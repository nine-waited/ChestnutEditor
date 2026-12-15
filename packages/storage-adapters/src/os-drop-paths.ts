function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function stringPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

/** Physical pixels relative to the webview, as reported by Tauri. */
export interface OsDragPosition {
  x: number;
  y: number;
}

export type OsDragEvent =
  | { type: "enter"; paths: string[]; position: OsDragPosition | null }
  | { type: "over"; position: OsDragPosition | null }
  | { type: "leave" }
  | { type: "drop"; paths: string[]; position: OsDragPosition | null };

function dragPosition(value: unknown): OsDragPosition | null {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  return typeof x === "number" && typeof y === "number" ? { x, y } : null;
}

/** Tauri 2 drag-drop payload to enter, over, leave, or drop. A raw `{ paths }` object counts as a drop. */
export function parseOsDragEvent(payload: unknown): OsDragEvent | null {
  if (!isRecord(payload)) return null;
  const position = dragPosition(payload.position);
  switch (payload.type) {
    case "enter":
      return { type: "enter", paths: stringPaths(payload.paths), position };
    case "over":
      return { type: "over", position };
    case "leave":
      return { type: "leave" };
    default: {
      const paths = isRecord(payload.drop) ? stringPaths(payload.drop.paths) : stringPaths(payload.paths);
      if (paths.length === 0) return null;
      return { type: "drop", paths, position };
    }
  }
}

/**
 * Absolute file paths from a Tauri 2 drag-drop payload.
 * Ignores hover enter/over/leave; accepts `{ type: "drop", paths }` and raw `{ paths }`.
 */
export function droppedPathsFromOsDropPayload(payload: unknown): string[] {
  const event = parseOsDragEvent(payload);
  return event?.type === "drop" ? event.paths : [];
}
