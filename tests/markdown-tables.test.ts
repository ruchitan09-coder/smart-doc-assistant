import { describe, it, expect } from "vitest";
import { splitMarkdownTables, type TableBlock } from "../src/lib/markdown-tables";

function tables(markdown: string): TableBlock[] {
  return splitMarkdownTables(markdown).filter((b): b is TableBlock => b.type === "table");
}

describe("splitMarkdownTables", () => {
  it("separates a table from the text around it", () => {
    const blocks = splitMarkdownTables("Intro\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nOutro");
    expect(blocks.map((b) => b.type)).toEqual(["markdown", "table", "markdown"]);
    const t = blocks[1] as TableBlock;
    expect(t.header).toEqual(["A", "B"]);
    expect(t.rows).toEqual([["1", "2"]]);
    expect((blocks[0] as { text: string }).text.trim()).toBe("Intro");
    expect((blocks[2] as { text: string }).text.trim()).toBe("Outro");
  });

  it("reads a table shaped like the model's real answer, keeping citations in the cells", () => {
    const answer = [
      "Supporting details",
      "",
      "| Section | What the report covers |",
      "|---------|------------------------|",
      "| Title & context | The report is titled “Phishing URL Detection System / PhishGuard”.[1] |",
      "| Executive summary | PhishGuard is an end-to-end framework with a React.js dashboard[5] |",
      "| Evaluation results | A 67 % reduction in phishing susceptibility[13] |",
    ].join("\n");
    const [t] = tables(answer);
    expect(t.header).toEqual(["Section", "What the report covers"]);
    expect(t.rows.length).toBe(3);
    expect(t.rows[0][1].endsWith(".[1]")).toBe(true);
    expect(t.rows[2]).toEqual(["Evaluation results", "A 67 % reduction in phishing susceptibility[13]"]);
  });

  it("reads column alignment from the separator row", () => {
    const [t] = tables("| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 | 2 | 3 | 4 |");
    expect(t.align).toEqual(["left", "center", "right", null]);
  });

  it("treats \\| as a literal pipe inside a cell", () => {
    const [t] = tables("| Expr | Meaning |\n|---|---|\n| a \\| b | either |");
    expect(t.rows[0]).toEqual(["a | b", "either"]);
  });

  it("pads short rows and trims long ones to the header width", () => {
    const [t] = tables("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |");
    expect(t.rows).toEqual([["1", ""], ["1", "2"]]);
  });

  it("accepts tables without leading or trailing pipes", () => {
    const [t] = tables("A | B\n--- | ---\n1 | 2");
    expect(t.header).toEqual(["A", "B"]);
    expect(t.rows).toEqual([["1", "2"]]);
  });

  it("leaves tables inside code fences alone", () => {
    const md = "```\n| a | b |\n|---|---|\n| 1 | 2 |\n```";
    expect(tables(md).length).toBe(0);
    expect(splitMarkdownTables(md).length).toBe(1);
  });

  it("does not treat ordinary pipe text as a table", () => {
    expect(tables("a | b | c").length).toBe(0);
    expect(tables("| a | b |\n| 1 | 2 |").length).toBe(0); // no separator row
    expect(tables("| a | b |\n|---|").length).toBe(0); // column counts differ
  });

  it("draws a table that is still streaming in", () => {
    expect(tables("| a | b |\n|---|---|")[0].rows).toEqual([]);
    expect(tables("| a | b |\n|---|---|\n| 1 | 2 |\n| 3")[0].rows).toEqual([["1", "2"], ["3", ""]]);
  });

  it("ends the table at the first blank line", () => {
    const blocks = splitMarkdownTables("| a |\n|---|\n| 1 |\n\n| not a row |");
    expect((blocks[0] as TableBlock).rows).toEqual([["1"]]);
    expect(blocks.length).toBe(2);
  });

  it("returns plain text unchanged as one block", () => {
    expect(splitMarkdownTables("Just a paragraph.\n\n- one\n- two")).toEqual([
      { type: "markdown", text: "Just a paragraph.\n\n- one\n- two" },
    ]);
  });

  it("finds several tables in one answer", () => {
    const md = "| a |\n|---|\n| 1 |\n\ntext\n\n| b |\n|---|\n| 2 |";
    expect(tables(md).length).toBe(2);
  });
});
