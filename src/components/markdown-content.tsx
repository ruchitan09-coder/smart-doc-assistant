import ReactMarkdown from "react-markdown";
import { splitMarkdownTables } from "@/lib/markdown-tables";

// A table cell is a single line of inline Markdown (bold, code, citations),
// so the paragraph wrapper react-markdown would add is removed.
const inlineOnly = {
  p: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
};

/**
 * Renders an answer's Markdown: headings, paragraphs, bullet and numbered
 * lists, code and links via react-markdown, and tables via our own renderer
 * (see src/lib/markdown-tables.ts for why). Styling is in globals.css under
 * ".chat-markdown".
 */
export function MarkdownContent({ text }: { text: string }) {
  const blocks = splitMarkdownTables(text);

  return (
    <div className="chat-markdown">
      {blocks.map((block, i) =>
        block.type === "markdown" ? (
          <ReactMarkdown key={i}>{block.text}</ReactMarkdown>
        ) : (
          <div key={i} className="md-table-wrap">
            <table>
              <thead>
                <tr>
                  {block.header.map((cell, c) => (
                    <th key={c} style={{ textAlign: block.align[c] ?? undefined }}>
                      <ReactMarkdown components={inlineOnly}>{cell}</ReactMarkdown>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} style={{ textAlign: block.align[c] ?? undefined }}>
                        <ReactMarkdown components={inlineOnly}>{cell}</ReactMarkdown>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
}
