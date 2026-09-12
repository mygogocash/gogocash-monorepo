import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Every status line on the records tab used to render in `styles.empty` —
 * colours.muted, the same rules as "Nothing here yet" — at the very foot of
 * the page. "Could not delete that. Try again." looked like the empty state,
 * and it landed a screenful below the delete button that produced it.
 *
 * That is the defect the Overview tab fixed on 2026-09-11 (see
 * spend-honest-states.render.test.tsx). This is the same fix on the other tab,
 * and this table is the part a render test cannot reach: ten call sites, only
 * three landing places.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(testDir, "../screens/CustomerSpendAllScreen.tsx"),
  "utf8",
);

/** In source order. Text, tone, and the control the line is anchored to. */
const EXPECTED: ReadonlyArray<readonly [string, string, string]> = [
  ["Type an amount first.", "bad", "row"],
  ["Give the category a name.", "bad", "row"],
  ["Changed.", "good", "page"],
  ["Could not change that. Try again.", "bad", "row"],
  ["Type an amount first.", "bad", "add"],
  ["Give the category a name.", "bad", "add"],
  ["Saved.", "good", "page"],
  ["Could not save that. Try again.", "bad", "add"],
  ["Deleted.", "good", "page"],
  ["Could not delete that. Try again.", "bad", "row"],
];

function calls(): Array<readonly [string, string, string]> {
  const out: Array<readonly [string, string, string]> = [];
  const pattern = /setMessage\(\{([\s\S]*?)\}\);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const body = match[1];
    const text = /tc\("([^"]+)"\)/.exec(body);
    const tone = /tone: "(good|bad)"/.exec(body);
    const at = /at: "(add|row|page)"/.exec(body);
    if (!text || !tone || !at) {
      throw new Error(`setMessage call is missing text, tone or at: ${body.trim()}`);
    }
    out.push([text[1], tone[1], at[1]] as const);
  }
  return out;
}

describe("the records tab says what kind of message it is", () => {
  it("every setMessage carries a tone and a landing place, in order", () => {
    expect(calls()).toEqual(EXPECTED);
  });

  it("a failure or a validation line lands on the control that caused it", () => {
    // The rule, derived from the code rather than imposed on it: onSave,
    // onAdd and onDelete each close their control on success only, so a
    // success has no control left to sit under and a failure always does.
    for (const [text, tone, at] of calls()) {
      if (tone === "bad") expect(at, text).not.toBe("page");
      else expect(at, text).toBe("page");
    }
  });

  it("no status line renders in the empty-state rules any more", () => {
    // `styles.empty` still draws the real empty state at the top of the list.
    expect(source).not.toContain("<Text style={styles.empty}>{message}");
    expect(source).toContain("styles.messageBad");
  });

  it("failure is announced, success is not", () => {
    expect(source).toContain('accessibilityRole={message.tone === "bad" ? "alert" : undefined}');
  });
});
