/**
 * A small strict XML reader, enough to check a drawio file is well formed and to walk
 * it. The plugin's tests run without a DOM, so DOMParser is not an option.
 */
export interface XmlElement {
  name: string;
  /** Raw values, entities left as written. */
  attributes: Map<string, string>;
  children: XmlElement[];
  /** Character data directly inside this element. */
  text: string;
  /** Offsets into the source: the "<", just past the opening tag, and just past the
   *  whole element. For editing a file without rewriting what does not change. */
  start: number;
  openEnd: number;
  end: number;
}

const NAME = "[A-Za-z_:\\u0080-\\uFFFF][\\w.:\\-\\u0080-\\uFFFF]*";
const BAD_AMPERSAND = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/;

/** The root element. Throws an Error naming the line of the first problem. */
export function parseXml(source: string): XmlElement {
  const token = new RegExp(
    [
      "<!--[\\s\\S]*?-->",
      "<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>",
      "<\\?[\\s\\S]*?\\?>",
      "<!DOCTYPE[^>]*>",
      `</(${NAME})\\s*>`,
      `<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`,
      "([^<]+)",
    ].join("|"),
    "y",
  );
  const attribute = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "g");
  const top: XmlElement = { name: "", attributes: new Map(), children: [], text: "", start: 0, openEnd: 0, end: 0 };
  const stack = [top];
  let at = 0;
  const fail = (problem: string): never => {
    throw new Error(`${problem} (line ${source.slice(0, at).split("\n").length})`);
  };
  const characters = (value: string) => {
    if (BAD_AMPERSAND.test(value)) fail("unescaped &");
  };
  while (at < source.length) {
    token.lastIndex = at;
    const m = token.exec(source);
    if (!m) fail("malformed tag");
    const [, cdata, closing, opening, attributes, selfClosing, text] = m;
    const parent = stack[stack.length - 1];
    if (opening !== undefined) {
      if (stack.length === 1 && top.children.length) fail("more than one root element");
      const element: XmlElement = {
        name: opening, attributes: new Map(), children: [], text: "",
        start: at, openEnd: token.lastIndex, end: token.lastIndex,
      };
      for (const [, name, double, single] of attributes.matchAll(attribute)) {
        if (element.attributes.has(name)) fail(`attribute "${name}" repeated`);
        characters(double ?? single);
        element.attributes.set(name, double ?? single);
      }
      parent.children.push(element);
      if (!selfClosing) stack.push(element);
    } else if (closing !== undefined) {
      if (stack.length === 1 || parent.name !== closing) fail(`unexpected </${closing}>`);
      parent.end = token.lastIndex;
      stack.pop();
    } else if (text !== undefined) {
      characters(text);
      if (stack.length === 1 && text.trim()) fail("text outside the root element");
      parent.text += text;
    } else if (cdata !== undefined) {
      parent.text += cdata;
    }
    at = token.lastIndex;
  }
  if (stack.length > 1) fail(`<${stack[stack.length - 1].name}> is never closed`);
  if (!top.children.length) fail("no root element");
  return top.children[0];
}
