import { deflateRawSync } from "zlib";
import { diagramText } from "./diagramText";

describe("diagramText", () => {
  test("canvas: node text, group and edge labels, linked files and urls", () => {
    const canvas = JSON.stringify({
      nodes: [
        { id: "a", type: "text", text: "Hàng đợi Kafka", color: "1" },
        { id: "b", type: "group", label: "Ingest" },
        { id: "c", type: "file", file: "Resources/Kafka.md" },
        { id: "d", type: "link", url: "https://example.com" },
      ],
      edges: [{ id: "e", label: "publishes" }],
    });
    expect(diagramText("canvas", canvas).split("\n")).toEqual([
      "Hàng đợi Kafka", "Ingest", "Resources/Kafka.md", "https://example.com", "publishes",
    ]);
  });

  test("drawio: page names and labels, unescaped and without HTML or styles", () => {
    const xml = `<mxfile><diagram name="Luồng dữ liệu"><mxGraphModel><root>
      <mxCell id="1" value="&lt;b&gt;K&lt;/b&gt;afka&lt;br&gt;broker &amp;amp; queue" style="rounded=1" />
      <object label="Consumer" tooltip="đọc&#10;tin" id="2"><mxCell vertex="1"/></object>
    </root></mxGraphModel></diagram></mxfile>`;
    expect(diagramText("drawio", xml).split("\n")).toEqual([
      "Luồng dữ liệu", "Kafka broker & queue", "Consumer", "đọc tin",
    ]);
  });

  test("drawio: compressed pages are inflated", () => {
    const page = '<mxGraphModel><root><mxCell value="Sản phẩm"/></root></mxGraphModel>';
    const data = deflateRawSync(encodeURIComponent(page)).toString("base64");
    expect(diagramText("drawio", `<mxfile><diagram name="p1">${data}</diagram></mxfile>`)).toBe("p1\nSản phẩm");
  });

  test("unparseable files yield no text", () => {
    expect(diagramText("canvas", "not json")).toBe("");
    expect(diagramText("drawio", "<diagram>!!!</diagram>")).toBe("");
  });
});
