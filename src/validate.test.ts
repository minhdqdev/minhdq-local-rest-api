import { deflateRawSync } from "zlib";
import { judgeWrite, validateText } from "./validate";

const node = (id: string, x = 0) => ({ id, type: "text", text: id, x, y: 0, width: 100, height: 50 });
const canvas = (nodes: unknown[], edges: unknown[] = []) => JSON.stringify({ nodes, edges });
const messages = (path: string, text: string) => validateText(path, text).errors.map((e) => e.message);

const cells = (extra: string) =>
  `<mxfile><diagram id="p" name="P1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${extra}</root></mxGraphModel></diagram></mxfile>`;

describe("canvas", () => {
  test("accepts a sound canvas, an empty one and an empty file", () => {
    const edge = { id: "e", fromNode: "a", toNode: "b" };
    expect(messages("x.canvas", canvas([node("a"), node("b", 200)], [edge]))).toEqual([]);
    expect(messages("x.canvas", "{}")).toEqual([]);
    expect(messages("x.canvas", "")).toEqual([]);
  });

  test("names duplicate ids, dangling edges and missing geometry", () => {
    const bad = canvas([node("a"), node("a", 200), { id: "c" }], [{ id: "e12", fromNode: "a", toNode: "iv2" }]);
    expect(messages("x.canvas", bad)).toEqual([
      'duplicate node id "a"',
      'node "c" needs a number for x, y, width, height',
      'edge "e12" points to node "iv2", which does not exist',
    ]);
  });

  test("overlap is only a warning", () => {
    const r = validateText("x.canvas", canvas([node("a"), node("b", 50)]));
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.message)).toEqual(['nodes "a" and "b" overlap']);
  });
});

describe("drawio", () => {
  const edge = '<mxCell id="e" parent="1" source="a" target="b"/>';
  const two = '<object id="a" label="A &amp; B"><mxCell parent="1"/></object><mxCell id="b" parent="1" value="x&#10;y"/>';

  test("accepts wrapped cells, edges and compressed pages", () => {
    expect(messages("x.drawio", cells(two + edge))).toEqual([]);
    const page = '<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>';
    const data = deflateRawSync(encodeURIComponent(page)).toString("base64");
    expect(messages("x.drawio", `<mxfile><diagram>${data}</diagram></mxfile>`)).toEqual([]);
  });

  test("names duplicate ids and references to nothing", () => {
    expect(messages("x.drawio", cells(two + '<mxCell id="b" parent="9"/>' + edge.replace('"b"', '"zz"')))).toEqual([
      'page "P1": duplicate id "b"',
      'page "P1": cell "b" has parent "9", which does not exist',
      'page "P1": cell "e" has target "zz", which does not exist',
    ]);
  });

  test.each([
    ['<mxfile><diagram></mxfile>', /unexpected <\/mxfile>/],
    ['<mxfile a="1" a="2"/>', /repeated/],
    ['<mxfile a="x & y"/>', /unescaped &/],
    ['<mxfile a="<b>"/>', /malformed/],
    ['<mxfile/><mxfile/>', /more than one root/],
    ['<mxfile>', /never closed/],
  ])("rejects %s", (xml, problem) => {
    expect(messages("x.drawio", xml)[0]).toMatch(problem);
  });
});

describe("yaml", () => {
  test("checks frontmatter and .base files, and ignores other text", () => {
    expect(messages("a.md", "---\ntags: [x\n---\nbody")[0]).toMatch(/invalid frontmatter YAML/);
    expect(messages("a.md", "---\r\ntags: [x]\r\n---\r\nbody")).toEqual([]);
    expect(messages("a.md", "---\n\nA rule, not frontmatter")).toEqual([]);
    expect(messages("a.base", "filters: [x")[0]).toMatch(/invalid YAML/);
    expect(messages("a.py", "x = [")).toEqual([]);
  });
});

describe("judgeWrite", () => {
  const dangling = canvas([node("a")], [{ id: "e", fromNode: "a", toNode: "z" }]);

  test("refuses what the write introduces", () => {
    expect(judgeWrite("x.canvas", canvas([node("a")]), dangling).errors).toHaveLength(1);
    expect(judgeWrite("x.canvas", null, "{").errors).toHaveLength(1);
  });

  test("lets an already broken file be edited, with a warning", () => {
    const still = judgeWrite("x.canvas", dangling, dangling.replace('"text":"a"', '"text":"A"'));
    expect(still).toEqual({ errors: [], warnings: [expect.stringMatching(/^Already broken before this write/)] });
    expect(judgeWrite("x.canvas", "{", dangling).errors).toEqual([]);
  });
});
