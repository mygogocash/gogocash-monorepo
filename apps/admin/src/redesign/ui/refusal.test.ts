import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "@typescript-eslint/parser";
import axios from "axios";
import { describe, expect, it } from "vitest";

import { isRefusal, refusalWords } from "./refusal";

const NO_PERMISSION =
  "You don't have permission to do that. Ask an administrator if you need access.";

/**
 * What axios itself rejects with for a 403 (`validateStatus` refuses it): an
 * AxiosError whose own message is axios's English, "Request failed with
 * status code 403", and whose `response` carries the server's body. Axios's
 * own fetch adapter reads a stubbed fetch, so the error is axios's, not ours.
 */
async function axiosRefusal(data: unknown): Promise<unknown> {
  const json = typeof data !== "string";
  const raw = axios.create({
    adapter: "fetch",
    env: {
      fetch: async () =>
        new Response(json ? JSON.stringify(data) : data, {
          status: 403,
          headers: {
            "content-type": json ? "application/json" : "text/html",
          },
        }),
    },
  });
  return raw.get("https://api.example.test/admin/product-access").then(
    () => {
      throw new Error("axios accepted a 403");
    },
    (error: unknown) => error,
  );
}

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

  it("reads a real AxiosError that axios rejected a 403 with", async () => {
    expect(isRefusal(await axiosRefusal(""))).toBe(true);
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

  it("the words apiClient throws a 403 with: its message, which holds the server's words", () => {
    expect(
      refusalWords(
        Object.assign(new Error("Ask for the Accountant role."), {
          status: 403,
        }),
      ),
    ).toBe("Ask for the Accountant role.");
  });

  // L3 on #5655: axios's own English is not the server's words.
  it("a real AxiosError: the server's words from its body, else the plain no-permission line, never axios's own message", async () => {
    expect(
      refusalWords(
        await axiosRefusal({
          statusCode: 403,
          message: "This record is outside your assigned markets.",
        }),
      ),
    ).toBe("This record is outside your assigned markets.");
    for (const data of [
      "",
      "<html>403 Forbidden</html>",
      {},
      { statusCode: 403, message: "" },
    ]) {
      const words = refusalWords(await axiosRefusal(data));
      expect(words).toBe(NO_PERMISSION);
      expect(words).not.toContain("Request failed with status code");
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

const KIT = path.join("ui", "refusal.ts");

/**
 * Only a file whose text holds one of these is parsed: a file without them
 * cannot test for a 403 or use the kit's names, and parsing every redesign
 * file would cost seconds.
 */
const MAY_TEST_403 = /\b403\b|\bForbidden\b|\bFORBIDDEN\b/;
const MAY_NAME_KIT = /\b(?:isRefusal|refusalWords)\b/;

/** A node of the ESTree the TypeScript parser returns, read loosely. */
type AstNode = {
  type: string;
  range: [number, number];
  loc: { start: { line: number } };
  [key: string]: unknown;
};

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

function parseSource(text: string, file: string): AstNode {
  try {
    return parse(text, {
      jsx: file.endsWith(".tsx"),
      range: true,
      loc: true,
    }) as unknown as AstNode;
  } catch (error) {
    throw new Error(`${file}: cannot parse (${String(error)})`);
  }
}

/** Calls `visit` on every node, with the nodes above it, outermost first. */
function walk(
  root: AstNode,
  visit: (node: AstNode, above: readonly AstNode[]) => void,
): void {
  const above: AstNode[] = [];
  const go = (node: AstNode) => {
    visit(node, above);
    above.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent") continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isAstNode(child)) go(child);
      }
    }
    above.pop();
  };
  go(root);
}

/** Type wrappers that leave the value as it is: `x as T`, `x!`, `<T>x`. */
const TYPE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/**
 * The HTTP status a node stands for: a whole-number literal from 100 to 599,
 * a name the file binds to one (`const FORBIDDEN = 403`), or axios's
 * `HttpStatusCode.Forbidden`. Null for anything else.
 */
function statusIn(
  node: unknown,
  named: ReadonlyMap<string, number>,
): number | null {
  if (!isAstNode(node)) return null;
  if (TYPE_WRAPPERS.has(node.type)) return statusIn(node.expression, named);
  if (node.type === "Literal") {
    const { value } = node;
    return typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 100 &&
      value <= 599
      ? value
      : null;
  }
  if (node.type === "Identifier") return named.get(node.name as string) ?? null;
  if (
    node.type === "MemberExpression" &&
    node.computed === false &&
    isAstNode(node.property) &&
    /^(?:Forbidden|FORBIDDEN)$/.test(node.property.name as string)
  ) {
    return 403;
  }
  return null;
}

const EQUALITY = new Set(["===", "==", "!==", "!="]);
const ORDER = new Set(["<", "<=", ">", ">="]);

/** Every status a condition compares against: `===`, `!==`, `<`, `>=` and so on. */
function statusesCompared(
  condition: AstNode,
  named: ReadonlyMap<string, number>,
): Set<number> {
  const statuses = new Set<number>();
  walk(condition, (node) => {
    if (
      node.type !== "BinaryExpression" ||
      !(
        EQUALITY.has(node.operator as string) ||
        ORDER.has(node.operator as string)
      )
    ) {
      return;
    }
    const status = statusIn(node.left, named) ?? statusIn(node.right, named);
    if (status !== null) statuses.add(status);
  });
  return statuses;
}

/**
 * A page's own copy of the refusal check, in any shape (L2 on #5655): every
 * test for a 403 whose condition tests no other status. The condition is the
 * whole `&&` / `||` / `!` chain around a `=== 403` or `!== 403` (turned round
 * too), a `switch` whose only status case is 403, or a list whose only status
 * is 403 (`[403].includes(status)`). So a typed or untyped declaration, an
 * arrow, a method and an inline branch are all found, and a check that means
 * something else (a 400 or a 404 too, any 4xx, a list of statuses) is not.
 * Comments and strings are not code, so a 403 in them is never a copy.
 */
function ownRefusalChecks(text: string, file = "copy.tsx"): string[] {
  const program = parseSource(text, file);
  const named = new Map<string, number>();
  walk(program, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      isAstNode(node.id) &&
      node.id.type === "Identifier"
    ) {
      const status = statusIn(node.init, new Map());
      if (status !== null) named.set(node.id.name as string, status);
    }
  });
  const found = new Set<string>();
  const check = (at: AstNode, statuses: ReadonlySet<number>) => {
    if (statuses.size === 1 && statuses.has(403)) {
      const code = text.slice(at.range[0], at.range[1]).split("\n")[0];
      found.add(`${file}:${at.loc.start.line}: ${code}`);
    }
  };
  walk(program, (node, above) => {
    if (
      node.type === "BinaryExpression" &&
      EQUALITY.has(node.operator as string) &&
      (statusIn(node.left, named) === 403 ||
        statusIn(node.right, named) === 403)
    ) {
      let condition = node;
      for (let i = above.length - 1; i >= 0; i -= 1) {
        const outer = above[i];
        const chained =
          outer.type === "LogicalExpression" ||
          outer.type === "ChainExpression" ||
          (outer.type === "UnaryExpression" && outer.operator === "!");
        if (!chained) break;
        condition = outer;
      }
      check(condition, statusesCompared(condition, named));
    } else if (node.type === "SwitchStatement") {
      const cases = (node.cases as AstNode[]).map((c) =>
        statusIn(c.test, named),
      );
      check(node, new Set(cases.filter((s): s is number => s !== null)));
    } else if (node.type === "ArrayExpression") {
      const items = (node.elements as unknown[]).map((e) => statusIn(e, named));
      check(node, new Set(items.filter((s): s is number => s !== null)));
    }
  });
  return [...found];
}

const KIT_NAMES = new Set(["isRefusal", "refusalWords"]);

/** The name a declaration, key or specifier gives, when it is a plain name. */
function nameOf(node: unknown): string | null {
  if (!isAstNode(node)) return null;
  if (node.type === "Identifier") return node.name as string;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return null;
}

/**
 * The kit's two names given to something else (L4 on #5655): a function,
 * const, method or property named `isRefusal` or `refusalWords`, or another
 * function imported or exported under one of them. Importing the kit's own
 * by its name is not a clash.
 */
function kitNamesElsewhere(text: string, file = "copy.ts"): string[] {
  const found: string[] = [];
  walk(parseSource(text, file), (node) => {
    let name: string | null = null;
    switch (node.type) {
      case "FunctionDeclaration":
      case "TSDeclareFunction":
      case "VariableDeclarator":
        name = nameOf(node.id);
        break;
      case "MethodDefinition":
      case "PropertyDefinition":
        name = nameOf(node.key);
        break;
      case "Property":
        // `{ isRefusal }` hands the kit's own check on; it names nothing new.
        name = node.shorthand === true ? null : nameOf(node.key);
        break;
      case "ImportSpecifier":
        name =
          nameOf(node.imported) === nameOf(node.local)
            ? null
            : nameOf(node.local);
        break;
      case "ExportSpecifier":
        name =
          nameOf(node.local) === nameOf(node.exported)
            ? null
            : nameOf(node.exported);
        break;
    }
    if (name !== null && KIT_NAMES.has(name)) {
      found.push(`${file}:${node.loc.start.line}: ${name}`);
    }
  });
  return found;
}

/** A copy of the 403 check in each shape a page could write it. */
const COPIES: Record<string, string> = {
  "a typed declaration": `export function readRefused(error: unknown): boolean {
  return (error as { status?: unknown }).status === 403;
}`,
  "an untyped declaration": `function readRefused(error) {
  return error.status === 403;
}`,
  "an arrow function": `const readRefused = (error: unknown): boolean =>
  (error as { status?: number }).status === 403;`,
  "an untyped arrow with a body": `export const readRefused = (error) => {
  const status = error?.response?.status ?? error?.status;
  return status === 403;
};`,
  "an object method": `const checks = {
  refused(error: { status?: number }) {
    return error.status === 403;
  },
};`,
  "a class method": `class Reads {
  refused(error: { status?: number }): boolean {
    return error.status === 403;
  }
}`,
  "an inline condition": `function reachOf(reason: { status?: number }) {
  if (reason.status === 404) return "waiting";
  return reason.status === 403 ? "refused" : "failed";
}`,
  "an inline JSX branch": `export function Line({ error }: { error?: { status?: number } }) {
  return error?.status === 403 ? <p>Refused</p> : <button>Try again</button>;
}`,
  "the comparison turned round": `const refused = 403 == (error as { status?: number }).status;`,
  "a negated comparison": `if ((error as { status?: number }).status !== 403) retry();`,
  "a 403 and words in one condition": `export function line(error: { status?: number; message?: string }) {
  return error.status === 403 && error.message ? error.message : "Try again.";
}`,
  "a named constant": `const FORBIDDEN = 403;
export const refused = (status: number) => status === FORBIDDEN;`,
  "axios's status enum": `import { HttpStatusCode } from "axios";
export const refused = (status: number) => status === HttpStatusCode.Forbidden;`,
  "a switch with one case": `function refused(status: number) {
  switch (status) {
    case 403:
      return true;
    default:
      return false;
  }
}`,
  "a one-status list": `export const refused = (status: number) => [403].includes(status);`,
};

/** Checks that mean something else: another status in the same test. */
const NOT_COPIES: Record<string, string> = {
  "a 400 too (bulk attach)": `function isRoleOrFileRefusal(error: unknown): boolean {
  const { status } = error as { status?: unknown };
  return status === 400 || status === 403;
}`,
  "a 404 too (customer inbox)": `export function isWithheld(error: unknown): boolean {
  const status = statusOf(error);
  return status === 403 || status === 404;
}`,
  "any 4xx": `export const refused = (status: number) => status >= 400 && status < 500;`,
  "a list of several statuses": `const PAY_NOW_REFUSED_TOO: readonly number[] = [401, 403, 404, 409, 429];`,
  "a switch over several statuses": `function words(status?: number): string {
  switch (status) {
    case 401:
      return "Sign in again.";
    case 403:
      return "No permission.";
    default:
      return "Try again.";
  }
}`,
  "a 403 only in a comment or a string": `// a 403 is a refusal
export const PATH = "/403";`,
};

describe("one refusal check for the redesign (#5363)", () => {
  it("no redesign page keeps its own copy of the 403 check, in any shape: each imports the kit's", () => {
    const copies = redesignSources()
      .filter(({ file, text }) => file !== KIT && MAY_TEST_403.test(text))
      .flatMap(({ file, text }) => ownRefusalChecks(text, file));
    expect(copies).toEqual([]);
  });

  // L2 on #5655: the scan read only `function x(...): boolean {`.
  it.each(Object.entries(COPIES))(
    "the scan finds a copy written as %s, so the pin above can fail",
    (_shape, source) => {
      expect(ownRefusalChecks(source)).toHaveLength(1);
    },
  );

  it.each(Object.entries(NOT_COPIES))(
    "a check that means something else is not a copy: %s",
    (_shape, source) => {
      expect(ownRefusalChecks(source, "other.ts")).toEqual([]);
    },
  );

  it("the kit's own check is found by the same scan", () => {
    const kit = redesignSources().find(({ file }) => file === KIT);
    expect(kit && ownRefusalChecks(kit.text, KIT)).toHaveLength(1);
  });
});

// L4 on #5655: three checks that mean something else were also named
// `isRefusal`, and the campaigns one had a `refusalWords` beside it.
describe("the kit's names belong to the kit (#5363)", () => {
  it("no redesign file but the kit declares, or imports under, `isRefusal` or `refusalWords`", () => {
    const clashes = redesignSources()
      .filter(({ file, text }) => file !== KIT && MAY_NAME_KIT.test(text))
      .flatMap(({ file, text }) => kitNamesElsewhere(text, file));
    expect(clashes).toEqual([]);
  });

  it.each([
    [
      "a declaration",
      "export function isRefusal(status: string): boolean { return status === 'x'; }",
    ],
    [
      "a const",
      "export const refusalWords = (error: unknown) => String(error);",
    ],
    [
      "a method",
      "const model = { isRefusal(error: unknown) { return !!error; } };",
    ],
    [
      "an alias",
      'import { isWriteRefused as isRefusal } from "./campaignsModel";',
    ],
    [
      "a re-export",
      'export { writeRefusalWords as refusalWords } from "./campaignsModel";',
    ],
  ])("the name scan finds %s, so the pin above can fail", (_shape, source) => {
    expect(kitNamesElsewhere(source)).toHaveLength(1);
  });

  it("importing the kit's own check, or handing it on, is not a clash", () => {
    expect(
      kitNamesElsewhere(
        [
          'import { isRefusal, refusalWords } from "../ui/refusal";',
          'export const x = isRefusal(null) ? refusalWords(null) : "";',
          "export const kit = { isRefusal, refusalWords };",
          'export { isRefusal } from "../ui/refusal";',
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});
