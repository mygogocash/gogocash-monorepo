// Relative markdown links only. Concepts and docs cross-reference by path, so a
// broken relative link is a broken graph — external URLs are not our problem and
// anchors resolve within a single file.
//
// Two parsing rules learned the hard way:
//   - Fenced code blocks are stripped first. Example snippets inside ``` are
//     illustrations, not links, and counting them produces false positives that
//     get a checker ignored.
//   - Angle-bracket targets `[t](<path>)` are supported, because that is the
//     only way to write a path containing parentheses — e.g. Next.js route
//     groups like `src/app/(admin)/page.tsx`.
const FENCE = /^```[\s\S]*?^```/gm;
const LINK = /\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)/g;
const EXTERNAL = /^(https?:|mailto:|tel:|file:|data:|okf:)/;

export function findRelativeLinks(body) {
  const prose = body.replace(FENCE, '');
  const out = [];
  for (const match of prose.matchAll(LINK)) {
    let target = match[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) {
      target = target.slice(1, -1).trim();
    }
    if (EXTERNAL.test(target)) continue;
    if (target.startsWith('#')) continue;
    if (target === '') continue;
    out.push(target);
  }
  return out;
}
