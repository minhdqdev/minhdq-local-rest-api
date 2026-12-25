/**
 * A diagram as nodes and edges: an outline to read it by, and edits addressed by id,
 * for Obsidian canvas and drawio files. drawio edits splice the source text, so
 * whatever an edit does not touch stays byte for byte. No Obsidian or DOM imports.
 */
import { inflateRawSync } from "zlib";
import { parseXml, type XmlElement } from "./xml";

export interface OutlineNode {
  id: string;
  label: string;
  group?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface OutlineEdge {
  id: string;
  source?: string;
  target?: string;
  label?: string;
  /** drawio only: text cells attached to the edge, editable by their own id. */
  labels?: Array<{ id: string; label: string }>;
}

export interface OutlinePage {
  id?: string;
  name?: string;
  nodes: OutlineNode[];
  edges: OutlineEdge[];
}

export interface DiagramOperation {
  op: "add" | "update" | "delete";
  id?: string;
  /** add only: "node" (default) or "edge"; an add with source or target is an edge. */
  kind?: "node" | "edge";
  label?: string;
  source?: string;
  target?: string;
  group?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** add only: an existing node or edge whose style and size to copy. */
  like?: string;
}

export interface OperationResult {
  op: DiagramOperation["op"];
  id: string;
  /** delete: edges and edge labels removed along with it. */
  alsoDeleted?: string[];
}

export type DiagramFormat = "canvas" | "drawio";

const GEOMETRY = ["x", "y", "width", "height"] as const;
const MAX_INFLATED_BYTES = 10_000_000;
const NODE_STYLE = "rounded=1;whiteSpace=wrap;html=1;";
const EDGE_STYLE = "edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;";

export function diagramFormat(path: string): DiagramFormat {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (extension === "canvas" || extension === "drawio") return extension;
  throw new Error(`${path} is not a .canvas or .drawio file.`);
}

export function outlineDiagram(
  format: DiagramFormat,
  content: string,
  { geometry = false }: { geometry?: boolean } = {},
): OutlinePage[] {
  const pages = format === "canvas" ? [canvasOutline(parseCanvas(content))] : drawioOutline(content);
  if (!geometry) {
    for (const page of pages) for (const node of page.nodes) for (const k of GEOMETRY) delete node[k];
  }
  return pages;
}

/** Applies the operations in order and returns the new content. Any failure throws,
 *  so a caller writes either all of them or none. */
export function editDiagram(
  format: DiagramFormat,
  content: string,
  operations: DiagramOperation[],
  { page }: { page?: string } = {},
): { content: string; results: OperationResult[] } {
  const results: OperationResult[] = [];
  const apply = <T>(index: number, run: () => T): T => {
    try {
      return run();
    } catch (error) {
      throw new Error(`operation ${index + 1} (${operations[index].op}): ${(error as Error).message}`);
    }
  };
  if (format === "canvas") {
    const canvas = parseCanvas(content);
    operations.forEach((o, i) => results.push(apply(i, () => editCanvas(canvas, o))));
    return { content: serializeCanvas(canvas), results };
  }
  let text = content;
  operations.forEach((o, i) =>
    results.push(
      apply(i, () => {
        const edited = editDrawio(text, o, page);
        text = edited.content;
        return edited.result;
      }),
    ),
  );
  return { content: text, results };
}

function newId(): string {
  let id = "";
  while (id.length < 16) id += Math.floor(Math.random() * 16).toString(16);
  return id;
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`needs ${what}`);
  return value;
}

// ---- canvas ---------------------------------------------------------------

interface CanvasItem {
  id: string;
  [key: string]: unknown;
}

interface Canvas {
  nodes: CanvasItem[];
  edges: CanvasItem[];
  [key: string]: unknown;
}

function parseCanvas(content: string): Canvas {
  const data = (content.trim() ? JSON.parse(content.replace(/^\uFEFF/, "")) : {}) as Partial<Canvas>;
  return { ...data, nodes: data.nodes ?? [], edges: data.edges ?? [] };
}

/** Obsidian's own layout -- one node or edge per line -- so a diff stays readable. */
function serializeCanvas(canvas: Canvas): string {
  const entries = Object.entries(canvas).map(([key, value]) => {
    if (!Array.isArray(value)) return `\t${JSON.stringify(key)}:${JSON.stringify(value)}`;
    const items = value.map((item) => `\t\t${JSON.stringify(item)}`).join(",\n");
    return `\t${JSON.stringify(key)}:[${items ? `\n${items}\n\t` : ""}]`;
  });
  return `{\n${entries.join(",\n")}\n}`;
}

const num = (value: unknown): number => (typeof value === "number" ? value : 0);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

function canvasLabel(node: CanvasItem): string {
  return str(node.text) ?? str(node.label) ?? str(node.file) ?? str(node.url) ?? "";
}

/** The smallest group whose box holds the node's: canvas groups are only spatial. */
function canvasGroup(canvas: Canvas, node: CanvasItem): string | undefined {
  const area = (n: CanvasItem) => num(n.width) * num(n.height);
  return canvas.nodes
    .filter(
      (g) =>
        g.type === "group" && g.id !== node.id && area(g) > area(node) &&
        num(node.x) >= num(g.x) && num(node.y) >= num(g.y) &&
        num(node.x) + num(node.width) <= num(g.x) + num(g.width) &&
        num(node.y) + num(node.height) <= num(g.y) + num(g.height),
    )
    .sort((a, b) => area(a) - area(b))[0]?.id;
}

function canvasOutline(canvas: Canvas): OutlinePage {
  return {
    nodes: canvas.nodes.map((n) => {
      const group = canvasGroup(canvas, n);
      return {
        id: n.id,
        label: canvasLabel(n),
        ...(group ? { group } : {}),
        x: num(n.x), y: num(n.y), width: num(n.width), height: num(n.height),
      };
    }),
    edges: canvas.edges.map((e) => ({
      id: e.id,
      source: str(e.fromNode),
      target: str(e.toNode),
      ...(str(e.label) ? { label: str(e.label) } : {}),
    })),
  };
}

/** The facing sides of two boxes, which is what Obsidian picks when drawing by hand. */
function sides(from: CanvasItem, to: CanvasItem): { fromSide: string; toSide: string } {
  const dx = num(to.x) + num(to.width) / 2 - (num(from.x) + num(from.width) / 2);
  const dy = num(to.y) + num(to.height) / 2 - (num(from.y) + num(from.height) / 2);
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx > 0 ? { fromSide: "right", toSide: "left" } : { fromSide: "left", toSide: "right" };
  }
  return dy > 0 ? { fromSide: "bottom", toSide: "top" } : { fromSide: "top", toSide: "bottom" };
}

function editCanvas(canvas: Canvas, o: DiagramOperation): OperationResult {
  if (o.group !== undefined) throw new Error("canvas groups are spatial: move the node inside the group with x and y");
  const node = (id: string | undefined) => canvas.nodes.find((n) => n.id === id);
  const edge = (id: string | undefined) => canvas.edges.find((e) => e.id === id);
  const endpoint = (id: string) => {
    const found = node(id);
    if (!found) throw new Error(`no node "${id}"`);
    return found;
  };

  if (o.op === "add") {
    const id = o.id ?? newId();
    if (node(id) || edge(id)) throw new Error(`id "${id}" is already used`);
    if (o.kind === "edge" || o.source !== undefined || o.target !== undefined) {
      const from = endpoint(required(o.source, "source"));
      const to = endpoint(required(o.target, "target"));
      const like = o.like === undefined ? undefined : required(edge(o.like), `an existing edge as like, not "${o.like}"`);
      canvas.edges.push({
        ...(like?.color ? { color: like.color } : {}),
        id, fromNode: from.id, toNode: to.id, ...sides(from, to),
        ...(o.label ? { label: o.label } : {}),
      });
    } else {
      const like = o.like === undefined ? undefined : required(node(o.like), `an existing node as like, not "${o.like}"`);
      const type = like?.type === "group" ? "group" : "text";
      canvas.nodes.push({
        id,
        type,
        ...(type === "group" ? { label: o.label ?? "" } : { text: o.label ?? "" }),
        x: required(o.x, "x"),
        y: required(o.y, "y"),
        width: o.width ?? (num(like?.width) || 250),
        height: o.height ?? (num(like?.height) || 60),
        ...(like?.color ? { color: like.color } : {}),
      });
    }
    return { op: o.op, id };
  }

  const id = required(o.id, "id");
  const asNode = node(id);
  const item = asNode ?? edge(id);
  if (!item) throw new Error(`no node or edge "${id}"`);

  if (o.op === "delete") {
    const gone = asNode ? canvas.edges.filter((e) => e.fromNode === id || e.toNode === id) : [];
    canvas.nodes = canvas.nodes.filter((n) => n !== item);
    canvas.edges = canvas.edges.filter((e) => e !== item && !gone.includes(e));
    return { op: o.op, id, ...(gone.length ? { alsoDeleted: gone.map((e) => e.id) } : {}) };
  }

  if (asNode) {
    if (o.source !== undefined || o.target !== undefined) throw new Error(`"${id}" is a node: it has no source or target`);
    if (o.label !== undefined) {
      if (item.type === "file" || item.type === "link") throw new Error(`"${id}" is a ${item.type} node: it has no label`);
      item[item.type === "group" ? "label" : "text"] = o.label;
    }
    for (const k of GEOMETRY) if (o[k] !== undefined) item[k] = o[k];
  } else {
    if (GEOMETRY.some((k) => o[k] !== undefined)) throw new Error(`"${id}" is an edge: it has no position or size`);
    if (o.label !== undefined) item.label = o.label;
    if (o.source !== undefined) item.fromNode = endpoint(o.source).id;
    if (o.target !== undefined) item.toNode = endpoint(o.target).id;
    if (o.source !== undefined || o.target !== undefined) {
      Object.assign(item, sides(endpoint(item.fromNode as string), endpoint(item.toNode as string)));
    }
  }
  return { op: o.op, id };
}

// ---- drawio ---------------------------------------------------------------

/** A cell of a page: the <mxCell>, and the <object>/<UserObject> around it if any. */
interface Cell {
  id: string;
  cell: XmlElement;
  /** The element that carries the id and the label, and is removed on delete. */
  outer: XmlElement;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, "&quot;").replace(/\n/g, "&#10;");

const isHtml = (style: string) => /(^|;)html=1(;|$)/.test(style);
const attr = (element: XmlElement, name: string): string | undefined => {
  const raw = element.attributes.get(name);
  return raw === undefined ? undefined : decode(raw);
};

/** The label as shown, one line per line of the diagram. */
function cellLabel({ cell, outer }: Cell): string {
  const raw = attr(outer, outer === cell ? "value" : "label") ?? "";
  if (!isHtml(attr(cell, "style") ?? "")) return raw.trim();
  return decode(
    raw.replace(/<br\s*\/?>|<\/(div|p|li|h[1-6])>/gi, "\n").replace(/<[^>]*>/g, ""),
  )
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** A plain label in the form the cell's style expects. */
function storedLabel(label: string, style: string): string {
  return isHtml(style) ? escapeText(label).replace(/\n/g, "<br>") : label;
}

function cellsOf(page: XmlElement): Cell[] {
  const cells: Cell[] = [];
  const visit = (element: XmlElement) => {
    const wrapped =
      element.name === "object" || element.name === "UserObject"
        ? element.children.find((c) => c.name === "mxCell")
        : undefined;
    const cell = wrapped ?? (element.name === "mxCell" ? element : undefined);
    if (cell) cells.push({ id: attr(element, "id") ?? "", cell, outer: element });
    else element.children.forEach(visit);
  };
  visit(page);
  return cells;
}

function pageElements(root: XmlElement): XmlElement[] {
  if (root.name === "mxGraphModel") return [root];
  if (root.name !== "mxfile") throw new Error(`not a drawio file: the root is <${root.name}>`);
  return root.children.filter((c) => c.name === "diagram");
}

const isCompressed = (page: XmlElement) => page.name === "diagram" && !page.children.length && !!page.text.trim();

function geometryOf({ cell }: Cell): XmlElement | undefined {
  return cell.children.find((c) => c.name === "mxGeometry");
}

function drawioOutline(content: string): OutlinePage[] {
  return pageElements(parseXml(content)).map((element) => {
    let page = element;
    if (isCompressed(element)) {
      const data = Buffer.from(element.text.trim(), "base64");
      page = parseXml(decodeURIComponent(inflateRawSync(data, { maxOutputLength: MAX_INFLATED_BYTES }).toString("utf8")));
    }
    const cells = cellsOf(page);
    const edgeIds = new Set(cells.filter((c) => attr(c.cell, "edge") === "1").map((c) => c.id));
    const vertices = cells.filter((c) => attr(c.cell, "vertex") === "1");
    const nodeIds = new Set(vertices.filter((c) => !edgeIds.has(attr(c.cell, "parent") ?? "")).map((c) => c.id));
    const out: OutlinePage = { id: attr(element, "id"), name: attr(element, "name"), nodes: [], edges: [] };
    for (const c of cells) {
      const parent = attr(c.cell, "parent") ?? "";
      if (nodeIds.has(c.id)) {
        const geometry = geometryOf(c);
        const box: Partial<OutlineNode> = {};
        for (const k of GEOMETRY) if (geometry) box[k] = Number(attr(geometry, k) ?? 0);
        out.nodes.push({ id: c.id, label: cellLabel(c), ...(nodeIds.has(parent) ? { group: parent } : {}), ...box });
      } else if (edgeIds.has(c.id)) {
        const label = cellLabel(c);
        const labels = vertices
          .filter((v) => attr(v.cell, "parent") === c.id)
          .map((v) => ({ id: v.id, label: cellLabel(v) }));
        out.edges.push({
          id: c.id,
          source: attr(c.cell, "source"),
          target: attr(c.cell, "target"),
          ...(label ? { label } : {}),
          ...(labels.length ? { labels } : {}),
        });
      }
    }
    return out;
  });
}

/** Set (or, with null, keep out) attributes in an element's opening tag. */
function withAttributes(content: string, element: XmlElement, changes: Record<string, string>): string {
  let tag = content.slice(element.start, element.openEnd);
  for (const [name, value] of Object.entries(changes)) {
    const written = `${name}="${escapeAttribute(value)}"`;
    const existing = new RegExp(`(\\s)${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
    tag = existing.test(tag)
      ? tag.replace(existing, (_m, space: string) => space + written)
      : tag.replace(/\s*(\/?)>$/, (_m, slash: string) => ` ${written}${slash ? " /" : ""}>`);
  }
  return content.slice(0, element.start) + tag + content.slice(element.openEnd);
}

/** Cut an element, with the indentation and line break that were only its own. */
function without(content: string, element: XmlElement): string {
  let start = element.start;
  while (start > 0 && (content[start - 1] === " " || content[start - 1] === "\t")) start--;
  if (content[start - 1] === "\n") start -= content[start - 2] === "\r" ? 2 : 1;
  else start = element.start;
  return content.slice(0, start) + content.slice(element.end);
}

function editDrawio(
  content: string,
  o: DiagramOperation,
  pageRef: string | undefined,
): { content: string; result: OperationResult } {
  const pages = pageElements(parseXml(content));
  let element: XmlElement | undefined;
  if (pageRef !== undefined) {
    element = pages.find((p) => attr(p, "id") === pageRef || attr(p, "name") === pageRef);
    if (!element) throw new Error(`no page "${pageRef}"`);
  } else if (pages.length === 1) {
    element = pages[0];
  } else {
    throw new Error(`the file has ${pages.length} pages: say which with page`);
  }
  if (isCompressed(element)) {
    throw new Error("this page is stored compressed; save it uncompressed in draw.io before editing");
  }
  const cells = cellsOf(element);
  const find = (id: string | undefined) => cells.find((c) => c.id === id);
  const isNode = (c: Cell) => attr(c.cell, "vertex") === "1";
  const isEdge = (c: Cell) => attr(c.cell, "edge") === "1";
  const node = (id: string, what: string) => {
    const found = find(id);
    if (!found || !isNode(found)) throw new Error(`no node "${id}" to use as ${what}`);
    return found;
  };

  if (o.op === "add") {
    const id = o.id ?? newId();
    if (find(id)) throw new Error(`id "${id}" is already used`);
    const edge = o.kind === "edge" || o.source !== undefined || o.target !== undefined;
    let like: Cell | undefined;
    if (o.like !== undefined) {
      like = find(o.like);
      if (!like || !(edge ? isEdge(like) : isNode(like))) throw new Error(`no ${edge ? "edge" : "node"} "${o.like}" to copy`);
    }
    const style = (like && attr(like.cell, "style")) ?? (edge ? EDGE_STYLE : NODE_STYLE);
    // The default layer: the first cell that sits directly under the root cell.
    const root = cells.find((c) => attr(c.cell, "parent") === undefined);
    const layer = cells.find((c) => root && attr(c.cell, "parent") === root.id);
    const parent =
      o.group !== undefined
        ? node(o.group, "group").id
        : ((like && attr(like.cell, "parent")) ?? required(layer, "a default layer in the file").id);
    const value = escapeAttribute(storedLabel(o.label ?? "", style));
    const open = `<mxCell id="${escapeAttribute(id)}" value="${value}" style="${escapeAttribute(style)}"`;
    let xml: string;
    if (edge) {
      const source = node(required(o.source, "source"), "source").id;
      const target = node(required(o.target, "target"), "target").id;
      xml =
        `${open} edge="1" parent="${escapeAttribute(parent)}" source="${escapeAttribute(source)}" target="${escapeAttribute(target)}">` +
        `<mxGeometry relative="1" as="geometry" /></mxCell>`;
    } else {
      const geometry = like && geometryOf(like);
      const size = (k: "width" | "height", fallback: number) => o[k] ?? Number((geometry && attr(geometry, k)) ?? fallback);
      xml =
        `${open} vertex="1" parent="${escapeAttribute(parent)}">` +
        `<mxGeometry x="${required(o.x, "x")}" y="${required(o.y, "y")}" width="${size("width", 160)}" height="${size("height", 60)}" as="geometry" /></mxCell>`;
    }
    const holder = findElement(element, "root");
    if (!holder) throw new Error("the page has no <root>");
    const closing = content.lastIndexOf("</", holder.end - 1);
    // Keep the closing tag's indentation, and indent the new cell like its siblings.
    const lineStart = content.lastIndexOf("\n", closing) + 1;
    const last = holder.children[holder.children.length - 1];
    const lead = last ? content.slice(content.lastIndexOf("\n", last.start) + 1, last.start) : "";
    const block = lineStart > 0 && /^[ \t]*$/.test(content.slice(lineStart, closing)) && /^[ \t]*$/.test(lead);
    const at = block ? lineStart : closing;
    const inserted = block ? `${lead}${xml}${content.includes("\r\n") ? "\r\n" : "\n"}` : xml;
    return { content: content.slice(0, at) + inserted + content.slice(at), result: { op: o.op, id } };
  }

  const id = required(o.id, "id");
  const found = find(id);
  if (!found || !(isNode(found) || isEdge(found))) throw new Error(`no node or edge "${id}"`);

  if (o.op === "delete") {
    const gone = new Set<Cell>([found]);
    const children = cells.filter((c) => attr(c.cell, "parent") === id);
    if (isNode(found) && children.some(isNode)) {
      throw new Error(`"${id}" contains other nodes: delete or move those first`);
    }
    if (isNode(found)) {
      children.forEach((c) => gone.add(c));
      cells.filter((c) => isEdge(c) && [attr(c.cell, "source"), attr(c.cell, "target")].includes(id)).forEach((c) => gone.add(c));
    }
    // Labels attached to any edge that goes.
    for (const cell of cells) {
      if ([...gone].some((g) => isEdge(g) && attr(cell.cell, "parent") === g.id)) gone.add(cell);
    }
    let text = content;
    for (const c of [...gone].sort((a, b) => b.outer.start - a.outer.start)) text = without(text, c.outer);
    const alsoDeleted = [...gone].filter((c) => c !== found).map((c) => c.id);
    return { content: text, result: { op: o.op, id, ...(alsoDeleted.length ? { alsoDeleted } : {}) } };
  }

  const cellChanges: Record<string, string> = {};
  if (o.source !== undefined || o.target !== undefined) {
    if (!isEdge(found)) throw new Error(`"${id}" is a node: it has no source or target`);
    if (o.source !== undefined) cellChanges.source = node(o.source, "source").id;
    if (o.target !== undefined) cellChanges.target = node(o.target, "target").id;
  }
  if (o.group !== undefined) {
    const group = node(o.group, "group");
    if (group.id === id) throw new Error("a node cannot be its own group");
    cellChanges.parent = group.id;
  }
  const geometryChanges: Record<string, string> = {};
  for (const k of GEOMETRY) if (o[k] !== undefined) geometryChanges[k] = String(o[k]);
  const moves = Object.keys(geometryChanges).length > 0;
  if (moves && !isNode(found)) throw new Error(`"${id}" is an edge: it has no position or size`);
  const geometry = geometryOf(found);
  if (moves && !geometry) throw new Error(`"${id}" has no geometry to change`);

  // Later in the file first, so the offsets of what is still to change stay good.
  let text = content;
  if (moves) text = withAttributes(text, geometry, geometryChanges);
  const label = o.label === undefined ? undefined : storedLabel(o.label, attr(found.cell, "style") ?? "");
  if (label !== undefined && found.outer === found.cell) cellChanges.value = label;
  if (Object.keys(cellChanges).length) text = withAttributes(text, found.cell, cellChanges);
  if (label !== undefined && found.outer !== found.cell) text = withAttributes(text, found.outer, { label });
  return { content: text, result: { op: o.op, id } };
}

function findElement(from: XmlElement, name: string): XmlElement | undefined {
  if (from.name === name) return from;
  for (const child of from.children) {
    const found = findElement(child, name);
    if (found) return found;
  }
  return undefined;
}
