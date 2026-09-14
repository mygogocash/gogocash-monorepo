import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Mirrors `spend-records-message-tone.test.ts`. The Add tab
 * (`CustomerSpendImportScreen`) has no `at` field the way Records does — this
 * page has exactly one message slot, so there is nowhere else for a line to
 * land — but the same risk applies: twelve call sites, all through one
 * `<Text>`, and a render test alone cannot reach every branch (some need a
 * mocked picker rejection or a poll timeout to even fire).
 *
 * One deliberate ruling a render test cannot explain either: "No new cashback
 * purchases to add." is tone "good" (not announced) even though it is not a
 * true success — the pull ran fine and simply found nothing new, which is
 * closer to information than to news worth interrupting a screen reader for.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(testDir, "../screens/CustomerSpendImportScreen.tsx"),
  "utf8",
);

/**
 * In source order. The second column is the raw expression passed to `tc(...)`,
 * whitespace-normalized — a string literal for the plain cases, the bare JS
 * expression for the three call sites whose text is not a literal (the poll's
 * dynamic error code, its generic catch, and the enqueue-catch ternary).
 */
const EXPECTED: ReadonlyArray<readonly [string, "good" | "bad"]> = [
  // The finish line is chosen by `spendImportSuccessCopy`: a partial import
  // names the rows it skipped, so the text is no longer a literal here.
  ["done.text, done.values", "good"],
  ["spendImportUserMessage(job.error_code)", "bad"],
  ["spendImportUserMessage()", "bad"],
  ["SPEND_IMPORT_STILL_RUNNING", "bad"],
  ['"That file is over 12 MB. Split the export into 12-month chunks."', "bad"],
  [
    '"This app build cannot pick files yet. Update GoGoCash, or open in the browser."',
    "bad",
  ],
  ['"That file is over 12 MB. Split the export into 12-month chunks."', "bad"],
  ['"Import queued. Stay on this page while we read it."', "good"],
  [
    'code === "IN_FLIGHT" ? spendImportUserMessage("IN_FLIGHT") : "Could not start the import. Try the file again."',
    "bad",
  ],
  ['"No new cashback purchases to add."', "good"],
  ['"Added purchases from your cashback history."', "good"],
  ['"Could not add cashback purchases. Try again."', "bad"],
];

function calls(): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  const pattern =
    /setMessage\(\{\s*text:\s*tc\(([\s\S]*?)\),\s*tone:\s*"(good|bad)",?\s*\}\);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const text = match[1].replace(/\s+/g, " ").trim().replace(/,$/, "");
    out.push([text, match[2]] as const);
  }
  return out;
}

describe("the Add tab says what kind of message it is", () => {
  it("every non-null setMessage carries a tone, in source order", () => {
    expect(calls()).toEqual(EXPECTED);
  });

  it("failure is announced, success (and the one informational line) are not", () => {
    expect(source).toContain(
      'accessibilityRole={message.tone === "bad" ? "alert" : undefined}',
    );
  });

  it("the failure count matches what the report claims: 8 bad, 4 not", () => {
    const tones = calls().map(([, tone]) => tone);
    expect(tones.filter((tone) => tone === "bad")).toHaveLength(8);
    expect(tones.filter((tone) => tone === "good")).toHaveLength(4);
  });

  it("no call site still passes a bare string to setMessage", () => {
    // Every site went through the {text, tone} refactor — none left calling
    // setMessage with a plain translated string (or without a tone).
    expect(source).not.toMatch(/setMessage\(tc\(/);
  });

  it("colours the surface, not the text style, for a bad message", () => {
    // `messageBad` is a surface tone the shared `message`/`messageBad` styles
    // apply — never a change to the figures this screen renders (there are
    // none in these lines to begin with).
    expect(source).toContain("styles.messageBad");
  });
});
