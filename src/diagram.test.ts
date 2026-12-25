import { deflateRawSync } from "zlib";
import { editDiagram, outlineDiagram } from "./diagram";
import { validateText } from "./validate";

const drawio = `<mxfile>
  <diagram id="p1" name="Main">
    <mxGraphModel>
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="g" value="Group" style="swimlane;" vertex="1" parent="1">
          <mxGeometry x="0" y="0" width="400" height="300" as="geometry" />
        </mxCell>
        <mxCell id="a" value="Old &lt;b&gt;label&lt;/b&gt;&lt;br&gt;two" style="rounded=1;html=1;" vertex="1" parent="g">
          <mxGeometry x="10" y="20" width="120" height="40" as="geometry" />
        </mxCell>
        <object id="b" label="Wrapped" custom="keep">
          <mxCell style="ellipse;" vertex="1" parent="1">
            <mxGeometry x="500" y="20" width="80" height="80" as="geometry" />
          </mxCell>
        </object>
        <mxCell id="e" value="" edge="1" parent="1" source="a" target="b">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="el" value="yes" style="edgeLabel;" vertex="1" parent="e">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
`;

const canvas = `{
\t"nodes":[
\t\t{"id":"g","type":"group","label":"G","x":0,"y":0,"width":500,"height":300},
\t\t{"id":"a","type":"text","text":"A","x":10,"y":10,"width":100,"height":50,"color":"4"},
\t\t{"id":"b","type":"text","text":"B","x":800,"y":10,"width":100,"height":50}
\t],
\t"edges":[
\t\t{"id":"e","fromNode":"a","fromSide":"right","toNode":"b","toSide":"left"}
\t]
}`;

const sound = (path: string, text: string) => expect(validateText(path, text).errors).toEqual([]);

describe("drawio", () => {
  test("outlines nodes, groups, edges and edge labels, without styles", () => {
    expect(outlineDiagram("drawio", drawio)).toEqual([
      {
        id: "p1",
        name: "Main",
        nodes: [
          { id: "g", label: "Group" },
          { id: "a", label: "Old label\ntwo", group: "g" },
          { id: "b", label: "Wrapped" },
        ],
        edges: [{ id: "e", source: "a", target: "b", labels: [{ id: "el", label: "yes" }] }],
      },
    ]);
    expect(outlineDiagram("drawio", drawio, { geometry: true })[0].nodes[1]).toMatchObject({ x: 10, y: 20, width: 120, height: 40 });
  });

  test("outlines a compressed page but refuses to edit it", () => {
    const page = '<mxGraphModel><root><mxCell id="0"/><mxCell id="n" value="Z" vertex="1" parent="0"/></root></mxGraphModel>';
    const file = `<mxfile><diagram>${deflateRawSync(encodeURIComponent(page)).toString("base64")}</diagram></mxfile>`;
    expect(outlineDiagram("drawio", file)[0].nodes).toEqual([{ id: "n", label: "Z" }]);
    expect(() => editDiagram("drawio", file, [{ op: "delete", id: "n" }])).toThrow(/compressed/);
  });

  test("updating a label changes only that attribute, escaped for its style", () => {
    const { content } = editDiagram("drawio", drawio, [{ op: "update", id: "a", label: 'x < "y"\nz' }]);
    expect(content).toBe(
      drawio.replace("Old &lt;b&gt;label&lt;/b&gt;&lt;br&gt;two", "x &amp;lt; &quot;y&quot;&lt;br&gt;z"),
    );
    expect(outlineDiagram("drawio", content)[0].nodes[1].label).toBe('x < "y"\nz');
    const wrapped = editDiagram("drawio", drawio, [{ op: "update", id: "b", label: "New", x: 600 }]).content;
    expect(wrapped).toBe(drawio.replace('label="Wrapped"', 'label="New"').replace('x="500"', 'x="600"'));
  });

  test("moves an edge end and adds nodes and edges that pass validation", () => {
    const { content, results } = editDiagram("drawio", drawio, [
      { op: "add", id: "c", label: "C", like: "b", x: 700, y: 20 },
      { op: "add", source: "c", target: "a", label: "back" },
      { op: "update", id: "e", target: "c" },
    ]);
    sound("x.drawio", content);
    const page = outlineDiagram("drawio", content, { geometry: true })[0];
    expect(page.nodes[3]).toEqual({ id: "c", label: "C", x: 700, y: 20, width: 80, height: 80 });
    expect(page.edges.map((e) => [e.source, e.target])).toEqual([["a", "c"], ["c", "a"]]);
    expect(results[1].id).toMatch(/^[0-9a-f]{16}$/);
    expect(content).toContain('\n        <mxCell id="c"');
    expect(content).toContain("\n      </root>");
  });

  test("deleting a node takes its edges and their labels, and keeps a full group", () => {
    const { content, results } = editDiagram("drawio", drawio, [{ op: "delete", id: "a" }]);
    expect(results[0].alsoDeleted).toEqual(["e", "el"]);
    sound("x.drawio", content);
    expect(outlineDiagram("drawio", content)[0].nodes.map((n) => n.id)).toEqual(["g", "b"]);
    expect(() => editDiagram("drawio", drawio, [{ op: "delete", id: "g" }])).toThrow(/contains other nodes/);
  });

  test("names the failing operation", () => {
    expect(() =>
      editDiagram("drawio", drawio, [{ op: "update", id: "a", label: "ok" }, { op: "update", id: "zz", label: "no" }]),
    ).toThrow('operation 2 (update): no node or edge "zz"');
  });
});

describe("canvas", () => {
  test("outlines with spatial groups", () => {
    expect(outlineDiagram("canvas", canvas)[0]).toEqual({
      nodes: [{ id: "g", label: "G" }, { id: "a", label: "A", group: "g" }, { id: "b", label: "B" }],
      edges: [{ id: "e", source: "a", target: "b" }],
    });
  });

  test("keeps Obsidian's layout, changing only the edited line", () => {
    const { content } = editDiagram("canvas", canvas, [{ op: "update", id: "a", label: "A2" }]);
    expect(content).toBe(canvas.replace('"text":"A"', '"text":"A2"'));
  });

  test("adds, reconnects and deletes", () => {
    const { content, results } = editDiagram("canvas", canvas, [
      { op: "add", id: "c", label: "C", like: "a", x: 10, y: 600 },
      { op: "add", id: "f", source: "a", target: "c" },
      { op: "delete", id: "b" },
    ]);
    expect(results[2].alsoDeleted).toEqual(["e"]);
    sound("x.canvas", content);
    const data = JSON.parse(content) as { nodes: unknown[]; edges: unknown[] };
    expect(data.nodes[2]).toEqual({ id: "c", type: "text", text: "C", x: 10, y: 600, width: 100, height: 50, color: "4" });
    expect(data.edges).toEqual([{ id: "f", fromNode: "a", toNode: "c", fromSide: "bottom", toSide: "top" }]);
    expect(() => editDiagram("canvas", canvas, [{ op: "add", label: "no position" }])).toThrow(/needs x/);
  });
});
