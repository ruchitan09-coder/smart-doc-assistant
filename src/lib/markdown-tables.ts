// Splits an answer's Markdown into ordinary Markdown blocks and table blocks.
//
// Why this exists: react-markdown only understands basic (CommonMark) Markdown.
// Tables are a GitHub-flavoured extension (remark-gfm), so a table written by
// the model showed up as one long line of "|" characters. Rather than add a
// dependency, tables are recognised here and drawn by our own component
// (src/components/markdown-content.tsx); everything else still goes through
// react-markdown unchanged.
//
// Recognised: a header row, a separator row (---, :---, ---:, :---:) with the
// same number of columns, then body rows. Leading/trailing pipes are optional,
// "\|" is a literal pipe inside a cell, and tables inside ``` code fences are
// left alone. A table that is still streaming in (header + separator, rows
// arriving) is drawn as far as it has got.

export type TableAlign = "left" | "center" | "right" | null;

export interface TextBlock {
  type: "markdown";
  text: string;
}

export interface TableBlock {
  type: "table";
  header: string[];
  align: TableAlign[];
  rows: string[][];
}

export type MarkdownBlock = TextBlock | TableBlock;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      current += "|";
      i++;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

const SEPARATOR_CELL = /^:?-+:?$/;

function isSeparatorRow(line: string): boolean {
  if (!line.includes("|") || !line.includes("-")) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((c) => SEPARATOR_CELL.test(c));
}

function alignOf(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function fit(cells: string[], width: number): string[] {
  const out = cells.slice(0, width);
  while (out.length < width) out.push("");
  return out;
}

export function splitMarkdownTables(markdown: string): MarkdownBlock[] {
  const lines = markdown.split("\n");
  const blocks: MarkdownBlock[] = [];
  let text: string[] = [];
  let inFence = false;

  const flushText = () => {
    if (text.length > 0) {
      blocks.push({ type: "markdown", text: text.join("\n") });
      text = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      text.push(line);
      i++;
      continue;
    }

    const next = lines[i + 1];
    if (
      !inFence &&
      line.includes("|") &&
      next !== undefined &&
      isSeparatorRow(next) &&
      splitRow(line).length === splitRow(next).length
    ) {
      flushText();
      const header = splitRow(line);
      const align = splitRow(next).map(alignOf);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(fit(splitRow(lines[i]), header.length));
        i++;
      }
      blocks.push({ type: "table", header, align, rows });
      continue;
    }

    text.push(line);
    i++;
  }

  flushText();
  return blocks;
}
