import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The picture an approved board draws in a page head's icon tile, read from
 * the board file itself (#5739 I1 review round 1), so a test can hold the code
 * to what the board draws instead of to a comment that says so.
 *
 * The boards in `docs/design/admin-redesign/canvas/project` draw a page head
 * one of two ways:
 * - written out: the tile's `<path d="…">` sits just before `>Title</h1>`
 *   (Missing, Rewards, Dashboard, the Withdraw list);
 * - from data: a header object names its icon from the board's own `I`
 *   dictionary (`icon: I.store, … title: 'Brands'` on Brands and Fee, or
 *   `title: 'Pending', … icon: I.clock` on the Withdraw sub-pages).
 *
 * Anything else throws, so a test cannot pass on a board it did not read.
 */
const BOARDS = resolve(
  __dirname,
  "../../../../../docs/design/admin-redesign/canvas/project",
);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The `d` of the icon a board's page head draws beside the H1 `title`. */
export function boardHeaderPath(board: string, title: string): string {
  const html = readFileSync(resolve(BOARDS, board), "utf8");

  const h1 = html.indexOf(`>${title}</h1>`);
  if (h1 >= 0) {
    const paths = [
      ...html.slice(Math.max(0, h1 - 1500), h1).matchAll(/<path d="([^"{]+)"/g),
    ];
    const last = paths.at(-1);
    if (!last) throw new Error(`${board}: no tile path before "${title}"`);
    return last[1];
  }

  const t = escape(title);
  const named = new RegExp(
    `icon: I\\.(\\w+),[^\\n]*?title: '${t}'|title: '${t}'[^}]*?icon: I\\.(\\w+)`,
  ).exec(html);
  if (!named) throw new Error(`${board}: no page head titled "${title}"`);
  const name = named[1] ?? named[2];
  const dictionary = html.indexOf("const I = {");
  const path =
    dictionary >= 0
      ? new RegExp(`\\n\\s+${name}: '([^']+)'`).exec(html.slice(dictionary))
      : null;
  if (!path) throw new Error(`${board}: no "${name}" in its icon dictionary`);
  return path[1];
}
