import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isRefusal, refusalWords } from "./refusal";

const NO_PERMISSION =
  "You don't have permission to do that. Ask an administrator if you need access.";

describe("isRefusal: a 403, which trying again cannot change (#5363)", () => {
  it("reads the status from the admin client's answer or a raw axios error", () => {
    // The admin client rejects with the response itself, status on top.
    expect(isRefusal({ status: 403 })).toBe(true);
    expect(isRefusal({ status: 403, data: { message: "Refused." } })).toBe(
      true,
    );
    expect(isRefusal(Object.assign(new Error("No."), { status: 403 }))).toBe(
      true,
    );
    // A raw axios error carries it on `response`.
    expect(isRefusal({ response: { status: 403 } })).toBe(true);
    expect(
      isRefusal(
        Object.assign(new Error(""), { response: { status: 403, data: {} } }),
      ),
    ).toBe(true);
  });

  // Only a 403 loses Try again. A bad request, a sign-in that lapsed, a
  // missing route, a timeout and a rate limit can read differently next time
  // (the app keeps its retries for 429), and so can a 5xx or an edge page.
  it.each([400, 401, 404, 408, 409, 429, 500, 502, 503, 504])(
    "a %i is not a refusal, as the admin client's answer or as an axios error",
    (status) => {
      expect(isRefusal({ status })).toBe(false);
      expect(isRefusal({ response: { status } })).toBe(false);
      expect(isRefusal(Object.assign(new Error("x"), { status }))).toBe(false);
    },
  );

  it("no answer at all, or something that is not an answer, is not a refusal", () => {
    expect(isRefusal(new Error("Network Error"))).toBe(false);
    expect(isRefusal(new Error("offline"))).toBe(false);
    expect(isRefusal(null)).toBe(false);
    expect(isRefusal(undefined)).toBe(false);
    expect(isRefusal("403")).toBe(false);
    expect(isRefusal(403)).toBe(false);
    expect(isRefusal({ status: "403" })).toBe(false);
    expect(isRefusal({ response: null, status: 500 })).toBe(false);
  });
});

describe("refusalWords: what a 403 says (#5363)", () => {
  it("the server's own words, from the admin client's answer or an axios error", () => {
    const body = {
      statusCode: 403,
      message: "This record is outside your assigned markets.",
    };
    expect(refusalWords({ status: 403, data: body })).toBe(
      "This record is outside your assigned markets.",
    );
    expect(refusalWords({ response: { status: 403, data: body } })).toBe(
      "This record is outside your assigned markets.",
    );
  });

  it("a 403 with no words of its own reads the plain no-permission line, never that the server did not answer", () => {
    for (const error of [
      { status: 403, data: "" },
      { status: 403, data: "<html>403 Forbidden</html>" },
      { status: 403, data: { statusCode: 403, message: "" } },
      { response: { status: 403, data: {} } },
    ]) {
      expect(refusalWords(error)).toBe(NO_PERMISSION);
    }
  });
});

/**
 * Every non-test source file under `src/redesign`, read once.
 */
function redesignSources(): { file: string; text: string }[] {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.tsx?$/.test(entry.name) &&
        !/\.test\.tsx?$/.test(entry.name)
      ) {
        out.push({
          file: path.relative(root, full),
          text: fs.readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(root);
  return out;
}

/**
 * Top-level `function name(...): boolean { ... }` declarations whose only
 * HTTP status is 403: a page's own copy of the refusal check.
 */
function ownRefusalChecks(text: string): string[] {
  const found: string[] = [];
  const declaration =
    /^(?:export\s+)?function\s+(\w+)\s*\([^)]*\)\s*:\s*boolean\s*\{([\s\S]*?)^\}/gm;
  for (const match of text.matchAll(declaration)) {
    const statuses = new Set(match[2].match(/\b[1-5]\d\d\b/g) ?? []);
    if (statuses.size === 1 && statuses.has("403")) found.push(match[1]);
  }
  return found;
}

describe("one refusal check for the redesign (#5363)", () => {
  it("no redesign page keeps its own copy of the 403 check: each imports the kit's", () => {
    const copies = redesignSources()
      .filter(({ file }) => file !== path.join("ui", "refusal.ts"))
      .flatMap(({ file, text }) =>
        ownRefusalChecks(text).map((name) => `${file}: ${name}`),
      );
    expect(copies).toEqual([]);
  });

  it("the scan finds a copy, so the pin above can fail", () => {
    expect(
      ownRefusalChecks(
        [
          "export function readRefused(error: unknown): boolean {",
          "  return (error as { status?: unknown }).status === 403;",
          "}",
        ].join("\n"),
      ),
    ).toEqual(["readRefused"]);
    // A check that means something else (a 400 too, or a 404 too) is not a copy.
    expect(
      ownRefusalChecks(
        [
          "function isRefusal(error: unknown): boolean {",
          "  return status === 400 || status === 403;",
          "}",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("the kit's own check is found by the same scan", () => {
    const kit = redesignSources().find(
      ({ file }) => file === path.join("ui", "refusal.ts"),
    );
    expect(kit && ownRefusalChecks(kit.text)).toEqual(["isRefusal"]);
  });
});
