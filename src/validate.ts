/**
 * Structural checks run on a file's new text before it is written, so a text edit
 * cannot quietly corrupt it. They know nothing of whether the content is right.
 * No Obsidian or DOM imports, so this runs in plain Node.
 */
import { inflateRawSync } from "zlib";
import { parse as parseYaml } from "yaml";
import { parseXml, type XmlElement } from "./xml";

export interface Issue {
  /** Identifies the problem across two versions of a file, so it leaves out line
   *  numbers and anything else an unrelated edit would shift. */
  key: string;
  message: string;
}

export interface Report {
  /** The file does not parse at all, so nothing further could be checked. */
  unparseable: boolean;
  errors: Issue[];
  /** Ugly but not broken. */
  warnings: Issue[];
}

const MAX_INFLATED_BYTES = 10_000_000;
const MAX_REPORTED = 5;

function report(): Report {
  return { unparseable: false, errors: [], warnings: [] };
}

function broken(key: string, message: string): Report {
  return { unparseable: true, errors: [{ key, message }], warnings: [] };
}

function add(list: Issue[], message: string): void {
  list.push({ key: message, message });
}

function reason(error: unknown): string {
  // Both JSON.parse and the YAML parser throw Errors.
  return (error as Error).message.split("\n")[0];
}

export function validateText(path: string, text: string): Report {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const body = text.replace(/^\uFEFF/, "");
  if (extension === "canvas") return validateCanvas(body);
  if (extension === "drawio") return validateDrawio(body);
  if (extension === "base") return validateYaml(body, "YAML");
  if (extension === "md") {
    const frontmatter = /^---\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(body);
    return frontmatter && frontmatter.index === 0 ? validateYaml(frontmatter[1], "frontmatter YAML") : report();
  }
  return report();
}

/**
 * What a write of `after` over `before` (null: a new file) should be refused for,
 * and what it should only mention. Only problems the write introduces block it:
 * a file that was already broken stays editable, or it could never be repaired.
 */
export function judgeWrite(path: string, before: string | null, after: string): { errors: string[]; warnings: string[] } {
  const next = validateText(path, after);
  if (next.errors.length === 0 && next.warnings.length === 0) return { errors: [], warnings: [] };
  const previous = before === null ? report() : validateText(path, before);
  const known = new Set(previous.errors.map((i) => i.key));
  const knownWarnings = new Set(previous.warnings.map((i) => i.key));
  const introduced = previous.unparseable ? [] : next.errors.filter((i) => !known.has(i.key));
  return {
    errors: introduced.map((i) => i.message),
    warnings: [
      ...next.errors.filter((i) => !introduced.includes(i)).map((i) => `Already broken before this write: ${i.message}`),
      ...next.warnings.filter((i) => !knownWarnings.has(i.key)).map((i) => i.message),
    ],
  };
}

/** The first few messages, and how many more there are. */
export function listIssues(messages: string[]): string {
  const shown = messages.slice(0, MAX_REPORTED).join("; ");
  return messages.length > MAX_REPORTED ? `${shown}; and ${messages.length - MAX_REPORTED} more` : shown;
}

function validateYaml(text: string, what: string): Report {
  try {
    parseYaml(text);
    return report();
  } catch (error) {
    return broken(what, `invalid ${what}: ${reason(error)}`);
  }
}

function validateCanvas(text: string): Report {
  // Obsidian creates a new canvas as an empty file.
  if (!text.trim()) return report();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return broken("json", `invalid JSON: ${reason(error)}`);
  }
  if (!isObject(data)) return broken("shape", "a canvas must be a JSON object");

  const out = report();
  const boxes: Array<{ id: string; x: number; y: number; width: number; height: number }> = [];
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  const items = (name: "nodes" | "edges"): unknown[] => {
    const value = data[name];
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    add(out.errors, `"${name}" must be an array`);
    return [];
  };
  const takeId = (item: unknown, kind: string, seen: Set<string>): string | null => {
    const id = isObject(item) ? item.id : undefined;
    if (typeof id !== "string" || !id) {
      add(out.errors, `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} has no id`);
      return null;
    }
    if (seen.has(id)) add(out.errors, `duplicate ${kind} id "${id}"`);
    seen.add(id);
    return id;
  };

  for (const node of items("nodes")) {
    const id = takeId(node, "node", nodeIds);
    if (id === null || !isObject(node)) continue;
    const missing = ["x", "y", "width", "height"].filter((k) => !Number.isFinite(node[k]));
    if (missing.length) add(out.errors, `node "${id}" needs a number for ${missing.join(", ")}`);
    else if (node.type !== "group") boxes.push({ ...(node as unknown as (typeof boxes)[number]), id });
  }
  for (const edge of items("edges")) {
    const id = takeId(edge, "edge", edgeIds);
    if (id === null || !isObject(edge)) continue;
    for (const end of ["fromNode", "toNode"]) {
      const target = edge[end];
      if (typeof target !== "string") add(out.errors, `edge "${id}" has no ${end}`);
      else if (!nodeIds.has(target)) add(out.errors, `edge "${id}" points to node "${target}", which does not exist`);
    }
  }

  boxes.sort((a, b) => a.x - b.x);
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length && boxes[j].x < a.x + a.width; j++) {
      const b = boxes[j];
      if (b.y < a.y + a.height && a.y < b.y + b.height) {
        add(out.warnings, `nodes "${[a.id, b.id].sort().join('" and "')}" overlap`);
      }
    }
  }
  return out;
}

function validateDrawio(text: string): Report {
  if (!text.trim()) return report();
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (error) {
    // The line number is in the message for the reader but not in the key.
    return broken("xml", `invalid XML: ${reason(error)}`);
  }
  if (root.name === "mxGraphModel") {
    const out = report();
    checkPage(root, "", out);
    return out;
  }
  if (root.name !== "mxfile") return broken("shape", `a drawio file must be <mxfile> or <mxGraphModel>, not <${root.name}>`);

  const out = report();
  const pageIds = new Set<string>();
  root.children
    .filter((child) => child.name === "diagram")
    .forEach((diagram, index) => {
      const id = diagram.attributes.get("id");
      if (id !== undefined) {
        if (pageIds.has(id)) add(out.errors, `duplicate page id "${id}"`);
        pageIds.add(id);
      }
      const page = `page "${diagram.attributes.get("name") ?? index + 1}": `;
      const compressed = diagram.text.trim();
      if (diagram.children.length === 0 && compressed) {
        try {
          const inflated = inflateRawSync(Buffer.from(compressed, "base64"), { maxOutputLength: MAX_INFLATED_BYTES });
          checkPage(parseXml(decodeURIComponent(inflated.toString("utf8"))), page, out);
        } catch {
          add(out.errors, `${page}compressed content cannot be read`);
        }
      } else {
        checkPage(diagram, page, out);
      }
    });
  return out;
}

/** Ids are unique within a page, and source/target/parent name a cell of that page. */
function checkPage(page: XmlElement, where: string, out: Report): void {
  const ids = new Set<string>();
  const cells: Array<{ id: string; cell: XmlElement }> = [];
  const visit = (element: XmlElement, wrapperId: string | undefined) => {
    // <object>/<UserObject> wraps a cell and carries its id.
    const wraps = element.name === "object" || element.name === "UserObject";
    if (element.name === "mxCell" || wraps) {
      const id = element.attributes.get("id") ?? wrapperId;
      if (element.attributes.has("id") || wraps) {
        if (id === undefined) add(out.errors, `${where}a <${element.name}> has no id`);
        else if (ids.has(id)) add(out.errors, `${where}duplicate id "${id}"`);
        else ids.add(id);
      } else if (id === undefined) add(out.errors, `${where}an <mxCell> has no id`);
      if (element.name === "mxCell") cells.push({ id: id ?? "?", cell: element });
    }
    for (const child of element.children) visit(child, wraps ? element.attributes.get("id") : undefined);
  };
  visit(page, undefined);
  for (const { id, cell } of cells) {
    for (const ref of ["source", "target", "parent"]) {
      const target = cell.attributes.get(ref);
      if (target !== undefined && !ids.has(target)) {
        add(out.errors, `${where}cell "${id}" has ${ref} "${target}", which does not exist`);
      }
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
