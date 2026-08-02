import type { ReactNode } from "react";

import {
  parseLegalMarkdown,
  type LegalMarkdownBlock,
} from "@/lib/legal/legalMarkdown";

function safeHref(value: string): string | null {
  try {
    const url = new URL(value);
    return ["https:", "mailto:"].includes(url.protocol) ? value : null;
  } catch {
    return null;
  }
}

function inlineMarkdown(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) tokens.push(text.slice(cursor, match.index));
    const token = match[0];
    if (token.startsWith("**")) {
      tokens.push(
        <strong key={`${match.index}-strong`}>{token.slice(2, -2)}</strong>,
      );
    } else if (token.startsWith("`")) {
      tokens.push(
        <code
          className="rounded bg-gray-100 px-1 dark:bg-gray-800"
          key={`${match.index}-code`}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const href = link ? safeHref(link[2]) : null;
      tokens.push(
        href ? (
          <a
            className="text-brand-600 dark:text-brand-400 underline"
            href={href}
            key={`${match.index}-link`}
            rel="noreferrer"
            target="_blank"
          >
            {link?.[1]}
          </a>
        ) : (
          token
        ),
      );
    }
    cursor = pattern.lastIndex;
  }
  if (cursor < text.length) tokens.push(text.slice(cursor));
  return tokens;
}

function Block({ block }: { block: LegalMarkdownBlock }) {
  if (block.kind === "heading") {
    const classes =
      block.level === 1
        ? "text-2xl font-bold"
        : block.level === 2
          ? "text-xl font-semibold"
          : "text-lg font-semibold";
    return <div className={classes}>{inlineMarkdown(block.text)}</div>;
  }
  if (block.kind === "paragraph") {
    return (
      <p className="leading-7 whitespace-pre-line">
        {inlineMarkdown(block.text)}
      </p>
    );
  }
  if (block.kind === "hr")
    return <hr className="border-gray-200 dark:border-gray-700" />;
  if (block.kind === "list" || block.kind === "orderedList") {
    const ordered = block.kind === "orderedList";
    const List = ordered ? "ol" : "ul";
    return (
      <List
        className={`space-y-1 pl-6 ${ordered ? "list-decimal" : "list-disc"}`}
        {...(ordered ? { start: block.startNumber } : {})}
      >
        {block.items.map((item) => (
          <li key={item}>{inlineMarkdown(item)}</li>
        ))}
      </List>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <tbody>
          {[block.headers, ...block.rows].map((row, rowIndex) => (
            <tr key={row.join("|")}>
              {row.map((cell) => {
                const Cell = rowIndex === 0 ? "th" : "td";
                return (
                  <Cell
                    className="border border-gray-200 p-2 dark:border-gray-700"
                    key={cell}
                  >
                    {inlineMarkdown(cell)}
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function LegalMarkdownPreview({
  markdown,
}: {
  markdown: string;
}) {
  const blocks = parseLegalMarkdown(markdown);
  if (blocks.length === 0) {
    return <p className="text-sm text-gray-500">Nothing to preview yet.</p>;
  }
  return (
    <article className="space-y-4 text-gray-800 dark:text-gray-100">
      {blocks.map((block, index) => (
        <Block block={block} key={`${block.kind}-${index}`} />
      ))}
    </article>
  );
}
