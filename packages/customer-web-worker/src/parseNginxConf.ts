// A small nginx parser for the tests: comments dropped, quotes stripped,
// `${VAR}` kept whole. A comment starts at a `#` that begins a token (outside
// quotes) and runs to the end of the line, as in nginx: `a 1; # c` and
// `a 1 # c` end at the comment, while `a#b` and `"a # b"` keep their `#`. Shared by routes.test.ts and headers.test.ts.

export interface Node {
  tokens: string[];
  children?: Node[];
}

export function parseConf(src: string): Node[] {
  const text = src;
  let i = 0;
  function block(): Node[] {
    const out: Node[] = [];
    let tokens: string[] = [];
    let tok = "";
    let inTok = false;
    let quote = "";
    const push = () => {
      if (inTok) tokens.push(tok);
      tok = "";
      inTok = false;
    };
    while (i < text.length) {
      const c = text[i]!;
      i++;
      if (quote) {
        if (c === quote) quote = "";
        else tok += c;
      } else if (c === "#" && !inTok) {
        const end = text.indexOf("\n", i);
        i = end === -1 ? text.length : end;
      } else if (c === '"' || c === "'") {
        quote = c;
        inTok = true;
      } else if (c === "$" && text[i] === "{") {
        const end = text.indexOf("}", i);
        tok += `$${text.slice(i, end + 1)}`;
        inTok = true;
        i = end + 1;
      } else if (/\s/.test(c)) {
        push();
      } else if (c === ";") {
        push();
        out.push({ tokens });
        tokens = [];
      } else if (c === "{") {
        push();
        out.push({ tokens, children: block() });
        tokens = [];
      } else if (c === "}") {
        push();
        return out;
      } else {
        tok += c;
        inTok = true;
      }
    }
    return out;
  }
  return block();
}

export const arg = (n: Node, name: string): string[] | undefined =>
  n.children?.find((c) => c.tokens[0] === name)?.tokens.slice(1);
