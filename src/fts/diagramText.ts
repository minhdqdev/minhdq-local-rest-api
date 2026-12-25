/**
 * The words a person sees in a diagram, pulled out of its file so search can index
 * them: an Obsidian canvas is JSON, a drawio file is XML whose labels are often HTML
 * escaped into attributes. No Obsidian or DOM imports, so it runs in plain Node.
 */
import { inflateRawSync } from "zlib";

export const DIAGRAM_EXTENSIONS = new Set(["canvas", "drawio"]);

// A compressed drawio page is deflated XML; refuse to expand one past this.
const MAX_INFLATED_BYTES = 10_000_000;

/** One line per label. A file that cannot be parsed yields "" rather than its raw
 *  markup: it stays findable by name, without matching on keys and style strings. */
export function diagramText(extension: string, content: string): string {
  return extension === "canvas" ? canvasText(content) : drawioText(content);
}

function canvasText(content: string): string {
  let data: { nodes?: unknown; edges?: unknown };
  try {
    data = JSON.parse(content) as { nodes?: unknown; edges?: unknown };
  } catch {
    return "";
  }
  const out: string[] = [];
  for (const list of [data?.nodes, data?.edges]) {
    if (!Array.isArray(list)) continue;
    for (const item of list as Array<Record<string, unknown> | null>) {
      for (const field of ["text", "label", "file", "url"]) {
        const value = item?.[field];
        if (typeof value === "string" && value.trim()) out.push(value.trim());
      }
    }
  }
  return out.join("\n");
}

function drawioText(content: string): string {
  const out: string[] = [];
  collectLabels(content, out);
  // By default drawio may store a page as base64(deflate(encodeURIComponent(xml))).
  for (const match of content.matchAll(/<diagram\b[^>]*>([^<]+)<\/diagram>/g)) {
    const data = match[1].trim();
    if (!data) continue;
    try {
      const inflated = inflateRawSync(Buffer.from(data, "base64"), { maxOutputLength: MAX_INFLATED_BYTES });
      collectLabels(decodeURIComponent(inflated.toString("utf8")), out);
    } catch {
      // Not a compressed page: skip it.
    }
  }
  return out.join("\n");
}

/** Page names (`name` on <diagram>) and every `value`, `label` and `tooltip`. */
function collectLabels(xml: string, out: string[]): void {
  for (const tag of xml.matchAll(/<([A-Za-z][\w.-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const wanted = tag[1] === "diagram" ? ["name"] : ["value", "label", "tooltip"];
    for (const attr of tag[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (!wanted.includes(attr[1])) continue;
      const text = plainText(attr[2] ?? attr[3]);
      if (text) out.push(text);
    }
  }
}

/** An attribute value as displayed: XML-unescaped, HTML tags dropped, entities resolved. */
function plainText(value: string): string {
  return decodeEntities(
    decodeEntities(value)
      // Inline formatting can split a word ("<b>K</b>afka"), so it leaves no space.
      .replace(/<\/?(b|i|u|s|em|strong|span|font|sub|sup|a)\b[^>]*>/gi, "")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
