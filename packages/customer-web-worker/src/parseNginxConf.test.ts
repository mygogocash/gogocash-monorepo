import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConf } from "./parseNginxConf.ts";

const tokens = (text: string): string[][] =>
  parseConf(text).map((n) => n.tokens);

test("a comment starts at a `#` that begins a token, and runs to the end of the line", () => {
  assert.deepEqual(tokens("a 1; # c\nb 2;"), [
    ["a", "1"],
    ["b", "2"],
  ]);
  assert.deepEqual(tokens("a 1 # c ; x\n;"), [["a", "1"]]);
  assert.deepEqual(tokens("# only\n# comments\n"), []);
  assert.deepEqual(tokens("a 1;#glued\nb 2;"), [
    ["a", "1"],
    ["b", "2"],
  ]);
  // A quote in a comment opens nothing.
  assert.deepEqual(tokens("# don't\na 1; # \"x\nb 2;"), [
    ["a", "1"],
    ["b", "2"],
  ]);
});

test("a `#` inside a quoted string or in the middle of a token is data", () => {
  assert.deepEqual(tokens('add_header X "a # b; c" always; # tail'), [
    ["add_header", "X", "a # b; c", "always"],
  ]);
  assert.deepEqual(tokens("add_header X 'color:#fff';"), [
    ["add_header", "X", "color:#fff"],
  ]);
  assert.deepEqual(tokens("a b#c;"), [["a", "b#c"]]);
  assert.deepEqual(tokens('a "#x" ;'), [["a", "#x"]]);
});

test("a comment after a block opens or closes it", () => {
  const nodes = parseConf("location / { # open\n  a 1; # one\n} # close\nb 2;");
  assert.deepEqual(nodes[0]!.tokens, ["location", "/"]);
  assert.deepEqual(
    nodes[0]!.children!.map((c) => c.tokens),
    [["a", "1"]],
  );
  assert.deepEqual(nodes[1]!.tokens, ["b", "2"]);
});
