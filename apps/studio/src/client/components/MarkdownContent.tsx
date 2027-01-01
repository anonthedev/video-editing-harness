import { Fragment, useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon } from "./Icons.js";

export type MarkdownBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "blockquote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "hr" };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) {
    return false;
  }
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const lang = fenceMatch[2] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(cur.trim())) {
          i++;
          break;
        }
        codeLines.push(cur);
        i++;
      }
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // ATX Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1]!.length,
        text: headingMatch[2]!,
      });
      i++;
      continue;
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|")) {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const match = ordered
          ? cur.match(/^\s*\d+[.)]\s+(.+)$/)
          : cur.match(/^\s*[-*+]\s+(.+)$/);
        if (match) {
          items.push(match[1]!.trim());
          i++;
        } else if (
          items.length > 0 &&
          cur.trim() &&
          /^\s{2,}/.test(cur) &&
          !cur.trim().startsWith("```")
        ) {
          items[items.length - 1] = `${items[items.length - 1]} ${cur.trim()}`;
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraph (consume until blank line or block boundary)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        /^(`{3,}|~{3,})/.test(nextTrim) ||
        /^#{1,4}\s+/.test(nextTrim) ||
        nextTrim.startsWith(">") ||
        /^(?:[-*_]\s*){3,}$/.test(nextTrim) ||
        /^\s*[-*+]\s+/.test(next) ||
        /^\s*\d+[.)]\s+/.test(next) ||
        (next.includes("|") &&
          i + 1 < lines.length &&
          isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(nextTrim);
      i++;
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

function isSafeHref(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("mailto:")
  );
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: inline code, markdown link, bold (** or __), strike (~~), italic (* or _)
  const pattern =
    /(`[^`\n]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*|__([^_\n]+)__)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*|_([^_\n]+)_)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const key = `${keyPrefix}-${tokenIdx++}`;

    if (match[1]) {
      const codeText = match[1].slice(1, -1);
      nodes.push(
        <code key={key} className="shilp-md-code">
          {codeText}
        </code>,
      );
    } else if (match[2] && match[3] && match[4]) {
      const label = match[3];
      const href = match[4];
      if (isSafeHref(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className="shilp-md-link"
          >
            {renderInline(label, `${key}-a`)}
          </a>,
        );
      } else {
        nodes.push(
          <code key={key} className="shilp-md-code">
            {label}
          </code>,
        );
      }
    } else if (match[5]) {
      const inner = match[6] ?? match[7] ?? "";
      nodes.push(
        <strong key={key}>{renderInline(inner, `${key}-b`)}</strong>,
      );
    } else if (match[8] && match[9]) {
      nodes.push(
        <del key={key}>{renderInline(match[9], `${key}-s`)}</del>,
      );
    } else if (match[10]) {
      const inner = match[11] ?? match[12] ?? "";
      nodes.push(<em key={key}>{renderInline(inner, `${key}-i`)}</em>);
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderMultilineInline(text: string, keyPrefix: string): ReactNode {
  const parts = text.split("\n");
  if (parts.length === 1) {
    return renderInline(text, keyPrefix);
  }
  return parts.map((line, idx) => (
    <Fragment key={`${keyPrefix}-l-${idx}`}>
      {idx > 0 && <br />}
      {renderInline(line, `${keyPrefix}-l-${idx}`)}
    </Fragment>
  ));
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="shilp-md-pre-wrap">
      <div className="shilp-md-pre-header">
        <span>{lang || "code"}</span>
        <button
          type="button"
          className="shilp-md-copy-btn"
          onClick={handleCopy}
          title="Copy code"
        >
          {copied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="shilp-md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownContent({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  const blocks = parseMarkdownBlocks(content);
  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className={`shilp-md ${className ?? ""}`.trim()}>
      {blocks.map((block, idx) => {
        const key = `b-${idx}`;
        switch (block.type) {
          case "heading": {
            const inner = renderInline(block.text, key);
            if (block.level === 1) return <h1 key={key}>{inner}</h1>;
            if (block.level === 2) return <h2 key={key}>{inner}</h2>;
            if (block.level === 3) return <h3 key={key}>{inner}</h3>;
            return <h4 key={key}>{inner}</h4>;
          }
          case "paragraph":
            return (
              <p key={key}>{renderMultilineInline(block.text, key)}</p>
            );
          case "code":
            return (
              <CodeBlock key={key} lang={block.lang} code={block.code} />
            );
          case "blockquote":
            return (
              <blockquote key={key}>
                {renderMultilineInline(block.lines.join("\n"), key)}
              </blockquote>
            );
          case "list":
            return block.ordered ? (
              <ol key={key}>
                {block.items.map((item, li) => (
                  <li key={`${key}-${li}`}>
                    {renderInline(item, `${key}-${li}`)}
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={key}>
                {block.items.map((item, li) => (
                  <li key={`${key}-${li}`}>
                    {renderInline(item, `${key}-${li}`)}
                  </li>
                ))}
              </ul>
            );
          case "table":
            return (
              <div key={key} className="shilp-md-table-wrap">
                <table className="shilp-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={`${key}-h-${hi}`}>
                          {renderInline(h, `${key}-h-${hi}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-r-${ri}`}>
                        {block.headers.map((_, ci) => (
                          <td key={`${key}-c-${ri}-${ci}`}>
                            {renderInline(row[ci] ?? "", `${key}-c-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={key} />;
        }
      })}
    </div>
  );
}
