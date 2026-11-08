import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { parseForESLint } from "@typescript-eslint/parser";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Only the kit draws at the body (#5210). A page pop-up puts its form inside
 * the kit Dialog (`redesign/ui/Dialog.tsx`) and never writes its own portal,
 * Tab trap or Escape listener again: six pages did, and each copy drifted
 * (focus dropped to the page while saving, Cmd/Ctrl+K left the pop-up). This
 * is the card's gate, `rg -l createPortal apps/admin/src/redesign`, as a test.
 *
 * It also refuses the other ways round the kit, which the createPortal check
 * cannot see (#5457): a native dialog or the legacy Modal, under
 * `src/redesign` or in any file a redesign page imports from the rest of
 * `src`; and, in a page or kit file under `src/redesign`, the browser's own
 * confirm(), alert() or prompt(), or a modal written by hand. It lives outside
 * `src/redesign` so the gate does not list it.
 */
const SRC = resolve(__dirname, "..");
const REDESIGN = join(SRC, "redesign");

/** Each file under `src/redesign` that may draw at the body, and why. */
const DRAWS_AT_THE_BODY: Readonly<Record<string, string>> = {
  "ui/Dialog.tsx": "the kit's one modal shell",
  "ui/DetailPanelDock.tsx":
    "the kit's dock for the side panel, beside the page column",
  "ui/Toast.tsx": "the kit's message, with its live region",
  "ui/ToastStack.tsx":
    "the error kit's stack of background messages (#5710), with its alert and status regions",
  "ui/ReportProblem.tsx":
    "not at the body: inside a toast or a wait line it says its outcome in the slot its live-region parent (ToastStack, ErrorLine) keeps outside that region, so no status nests in an alert (#5710 E3 review round 1, L1)",
  "markets/MarketSwitches.tsx":
    "its waiting line is no dialog: a polite live region with Cancel at the foot of the window while a question's read is out, with focus left on the switch. Toast is a short message that closes on its own after 6 seconds and holds no action, so it cannot carry the line",
};

/**
 * The admin layout, which mounts some redesign parts beside the frame's root,
 * so at the body too (Create brand's carried toast).
 */
const ADMIN_LAYOUT = join(SRC, "app/(admin)/layout.tsx");

/** The `z-*` layers of the class strings that hold `fixed`, any variant. */
function fixedLayers(source: string): number[] {
  return [...source.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)]
    .map((match) => match[2].split(/\s+/))
    .filter((names) => names.some((name) => /^(?:[a-z-]+:)*fixed$/.test(name)))
    .flatMap((names) =>
      names.map((name) => /^(?:[a-z-]+:)*z-(\d+)$/.exec(name)?.[1]),
    )
    .filter((z): z is string => z !== undefined)
    .map(Number);
}

/**
 * Each page or kit file under `src/redesign` that writes `aria-modal` itself,
 * and why. Any other modal is the kit Dialog, or ConfirmDialog in it.
 */
const OWN_MODAL: Readonly<Record<string, string>> = {
  "ui/Dialog.tsx": "the kit's modal shell itself",
  // The frame's phone and tablet section sheets are the kit Dialog's sheet
  // placement; the old menu drawer that wrote its own is gone (#5707).
  "ui/DetailPanelSheet.tsx":
    "the kit side panel's full-screen sheet below 768px (#5707 S10): the same DetailPanel turns modal in place, with the page around it inert, and lets go from 768px, which the kit Dialog, mounted only while open, cannot do",
};

/**
 * The legacy Modal (#5457): a native `<dialog>` opened with `showModal()`,
 * which makes the page inert and draws the dialog over everything, so a kit
 * Dialog or Toast opened from inside it sits under it, and none of the kit's
 * focus rules apply. The member Referrals receipt was the last page pop-up
 * drawn in it.
 */
const LEGACY_MODAL = join(SRC, "components/ui/modal/index.tsx");

/** The browser's own pop-ups, and the names a page reaches them through. */
const BROWSER_QUESTIONS = new Set(["confirm", "alert", "prompt"]);
const BROWSER_GLOBALS = new Set(["window", "globalThis", "self"]);

type Node = { type: string; [key: string]: unknown };

/** A way round the kit, found in the syntax tree, so never in a comment or a string. */
type PopUp = {
  /**
   * `native`: a native dialog or the legacy Modal. `asks`: the browser's
   * confirm(), alert() or prompt(). `modal`: `aria-modal` written by hand.
   */
  kind: "native" | "asks" | "modal";
  line: number;
  what: string;
};

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Node).type === "string"
  );
}

/** A string the code spells out: 'x', "x", or `x` with nothing put in it. */
function spelled(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (
    node.type === "TemplateLiteral" &&
    (node.expressions as unknown[]).length === 0
  ) {
    const [quasi] = node.quasis as { value: { cooked: string | null } }[];
    return quasi?.value.cooked ?? null;
  }
  return null;
}

/** The name a member read takes: `a.b` and `a["b"]` both read "b". */
function memberName(node: Node): string | null {
  if (!node.computed && isNode(node.property)) {
    return node.property.type === "Identifier"
      ? (node.property.name as string)
      : null;
  }
  return node.computed ? spelled(node.property) : null;
}

/** `aria-modal="false"` or `aria-modal={false}`: not a modal. */
/** The expression under a type wrapper: `(window as Window)`, `window!` (#5478). */
function unwrapped(node: Node): Node {
  let current = node;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSNonNullExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSTypeAssertion"
  ) {
    current = current.expression as Node;
  }
  return current;
}

/** The browser global an expression names, through type wrappers, or null. */
function browserGlobal(
  node: unknown,
  aliases: ReadonlySet<string>,
): string | null {
  if (!isNode(node)) return null;
  const bare = unwrapped(node);
  if (bare.type !== "Identifier") return null;
  const name = bare.name as string;
  return BROWSER_GLOBALS.has(name) || aliases.has(name) ? name : null;
}

function saysFalse(value: unknown): boolean {
  if (!isNode(value)) return false;
  const said =
    value.type === "JSXExpressionContainer" ? value.expression : value;
  return (
    isNode(said) &&
    said.type === "Literal" &&
    (said.value === false || said.value === "false")
  );
}

/** The source file a module path names under `src`; null for a package or an asset. */
function sourceOf(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (
      /\.tsx?$/.test(candidate) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * The ways round the kit in one file, and the source files it imports. A mock
 * of the legacy Modal counts as the import it stands for.
 */
function scan(
  source: string,
  file: string,
): { popUps: PopUp[]; imports: string[] } {
  const { ast, scopeManager, visitorKeys } = parseForESLint(source, {
    ecmaFeatures: { jsx: file.endsWith(".tsx") },
    sourceType: "module",
  });
  // A bare confirm() is the browser's only when nothing in the file names it.
  const browserNames = new Set<unknown>(
    (scopeManager.globalScope?.through ?? []).map((ref) => ref.identifier),
  );
  const popUps: PopUp[] = [];
  const imports: string[] = [];
  const questions: { node: Node; name: string }[] = [];
  const declarators: { id: string; init: Node }[] = [];
  const patterns: { pattern: Node; init: Node }[] = [];
  const found = (kind: PopUp["kind"], node: Node, what: string) => {
    const { start } = node.loc as { start: { line: number } };
    popUps.push({ kind, line: start.line, what });
  };
  const names = (node: Node, spec: string | null, follow: boolean) => {
    const target = spec === null ? null : sourceOf(file, spec);
    if (target === LEGACY_MODAL) found("native", node, "the legacy Modal");
    if (target !== null && follow) imports.push(target);
  };

  const stack: Node[] = [ast as unknown as Node];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ExportNamedDeclaration" ||
      node.type === "ImportExpression"
    ) {
      names(node, spelled(node.source), true);
    } else if (node.type === "JSXOpeningElement") {
      const tag = node.name as Node;
      if (tag.type === "JSXIdentifier" && tag.name === "dialog") {
        found("native", node, "<dialog>");
      }
    } else if (node.type === "JSXAttribute") {
      const attribute = node.name as Node;
      if (
        attribute.type === "JSXIdentifier" &&
        attribute.name === "aria-modal" &&
        !saysFalse(node.value)
      ) {
        found("modal", node, "aria-modal");
      }
    } else if (node.type === "MemberExpression") {
      // Judged after the walk, once every alias of a browser global is known.
      const name = memberName(node);
      if (name !== null && BROWSER_QUESTIONS.has(name)) {
        questions.push({ node, name });
      }
    } else if (node.type === "VariableDeclarator") {
      const id = node.id as Node;
      if (id.type === "Identifier" && isNode(node.init)) {
        // `const w = window;` makes `w.confirm()` the browser's (#5478).
        declarators.push({ id: id.name as string, init: node.init });
      } else if (id.type === "ObjectPattern" && isNode(node.init)) {
        // `const { confirm } = window;` takes the browser's question out.
        patterns.push({ pattern: id, init: node.init });
      }
    } else if (node.type === "Identifier") {
      if (
        BROWSER_QUESTIONS.has(node.name as string) &&
        browserNames.has(node)
      ) {
        found("asks", node, `${node.name as string}()`);
      }
    } else if (node.type === "CallExpression") {
      const callee = node.callee as Node;
      const [first, second] = node.arguments as unknown[];
      const name =
        callee.type === "Identifier"
          ? (callee.name as string)
          : callee.type === "MemberExpression"
            ? memberName(callee)
            : null;
      // showModal counts only as a call: `props.showModal` is a React boolean.
      if (name === "showModal") found("native", node, "showModal()");
      if (
        name === "createElement" &&
        spelled(first)?.toLowerCase() === "dialog"
      ) {
        found("native", node, 'createElement("dialog")');
      }
      // `aria-modal` written by script counts as one written in JSX (#5707 S10).
      if (
        name === "setAttribute" &&
        spelled(first) === "aria-modal" &&
        spelled(second) !== "false"
      ) {
        found("modal", node, 'setAttribute("aria-modal")');
      }
      if (name === "require") names(node, spelled(first), true);
      if (name === "mock" || name === "doMock") {
        names(node, spelled(first), false);
      }
    }
    for (const key of visitorKeys[node.type] ?? []) {
      const child = node[key];
      for (const each of Array.isArray(child) ? child : [child]) {
        if (isNode(each)) stack.push(each);
      }
    }
  }
  // Aliases of a browser global, followed through chains (`const a = window;
  // const b = a;`), then the questions asked of them.
  const aliases = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const { id, init } of declarators) {
      if (!aliases.has(id) && browserGlobal(init, aliases) !== null) {
        aliases.add(id);
        grew = true;
      }
    }
  }
  for (const { node, name } of questions) {
    const global = browserGlobal(node.object, aliases);
    if (global !== null) found("asks", node, `${global}.${name}()`);
  }
  for (const { pattern, init } of patterns) {
    const global = browserGlobal(init, aliases);
    if (global === null) continue;
    for (const property of pattern.properties as Node[]) {
      if (property.type !== "Property") continue;
      const key = property.key as Node;
      const name =
        key.type === "Identifier" ? (key.name as string) : spelled(key);
      if (name !== null && BROWSER_QUESTIONS.has(name)) {
        found("asks", property, `const { ${name} } = ${global}`);
      }
    }
  }
  return { popUps: popUps.sort((a, b) => a.line - b.line), imports };
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const isTest = (file: string) => /\.test\.tsx?$/.test(file);
const shown = (from: string, file: string) =>
  relative(from, file).split(sep).join("/");

function redesignFiles(where: (source: string) => boolean): string[] {
  return sourceFiles(REDESIGN)
    .filter((file) => where(readFileSync(file, "utf8")))
    .map((file) => shown(REDESIGN, file))
    .sort();
}

describe("only the kit draws at the body (#5210)", () => {
  it("given every file under src/redesign > then only the listed ones call createPortal", () => {
    const drawing = redesignFiles((source) => source.includes("createPortal"));
    expect(drawing).toEqual(Object.keys(DRAWS_AT_THE_BODY).sort());
  });

  it("given the list > then each entry says why it draws at the body", () => {
    for (const reason of Object.values(DRAWS_AT_THE_BODY)) {
      expect(reason.split(" ").length).toBeGreaterThanOrEqual(3);
    }
  });

  it("given each part drawn at the body, listed here or mounted beside the frame by the admin layout > then it draws over the side panel's phone sheet, which leaves it live: under the sheet it would take Tab while hidden (#5707 review round 2 L3)", () => {
    const layersIn = (file: string) =>
      fixedLayers(readFileSync(join(REDESIGN, file), "utf8"));
    const [sheet] = layersIn("ui/DetailPanelDock.tsx");
    expect(sheet).toBe(45);
    // Static `from` or `import()` — AdminFrame / CarriedToast load on demand
    // so the classic first-load graph stays clear of the redesign frame.
    const besideFrame = [
      ...readFileSync(ADMIN_LAYOUT, "utf8").matchAll(
        /(?:from\s+|import\()\s*"@\/redesign\/([^"]+)"/g,
      ),
    ]
      .map((match) => `${match[1]}.tsx`)
      .filter((file) => file !== "frame/AdminFrame.tsx");
    expect(besideFrame).toContain("create-brand/CarriedToast.tsx");
    // Listed for its createPortal, but it portals into the live-region slot
    // its parent keeps, never at the body, and draws no fixed layer: nothing
    // in it can sit under the sheet or take Tab (#5710 E3).
    const notAtTheBody = ["ui/ReportProblem.tsx"];
    for (const file of notAtTheBody) {
      expect(DRAWS_AT_THE_BODY[file]).toMatch(/^not at the body/);
      const source = readFileSync(join(REDESIGN, file), "utf8");
      expect(source).not.toContain("document.body");
      expect(source).not.toMatch(/["'`\s](?:[a-z-]+:)*fixed["'`\s]/);
    }
    const parts = [
      // The dock holds the sheet itself.
      ...Object.keys(DRAWS_AT_THE_BODY).filter(
        (file) =>
          file !== "ui/DetailPanelDock.tsx" && !notAtTheBody.includes(file),
      ),
      ...besideFrame,
    ];

    const under = parts.flatMap((file) => {
      const layers = layersIn(file);
      // A fixed part with no z-index stacks under the sheet as well.
      if (layers.length === 0) return [`${file}: no z-index`];
      return layers.filter((z) => z <= sheet).map((z) => `${file}: z-${z}`);
    });

    expect(under).toEqual([]);
  });

  it("given the layer scan > then it reads the z-index of fixed class strings only, with or without a variant", () => {
    expect(
      fixedLayers(
        'const a = "max-md:fixed max-md:z-45"; const b = `fixed inset-0 z-50 ${x}`; const c = "sticky z-30"; const d = "relative z-10";',
      ),
    ).toEqual([45, 50]);
  });
});

type Found = { file: string; popUp: PopUp };

describe("no pop-up round the kit (#5457)", () => {
  /** Ways round the kit in every file under `src/redesign`, tests too. */
  const inRedesign: Found[] = [];
  /** Ways round the kit in the files a redesign page imports from the rest of `src`. */
  const inImported: Found[] = [];
  const imported = new Set<string>();

  beforeAll(() => {
    const queue = sourceFiles(REDESIGN);
    const seen = new Set<string>();
    for (let file = queue.shift(); file; file = queue.shift()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const inside = file.startsWith(REDESIGN + sep);
      if (!inside) imported.add(file);
      const { popUps, imports } = scan(readFileSync(file, "utf8"), file);
      for (const popUp of popUps) {
        (inside ? inRedesign : inImported).push({ file, popUp });
      }
      // A test draws nothing for an admin: follow what the pages import.
      if (!isTest(file)) queue.push(...imports);
    }
  }, 120_000);

  const at = ({ file, popUp }: Found) =>
    `${shown(SRC, file)}:${popUp.line} ${popUp.what}`;

  it("given every file under src/redesign > then none draws a native dialog or the legacy Modal", () => {
    expect(
      inRedesign.filter(({ popUp }) => popUp.kind === "native").map(at),
    ).toEqual([]);
  });

  it("given every file a redesign page imports from the rest of src > then none draws a native dialog or the legacy Modal", () => {
    // The walk follows `@/` and relative paths into classic code.
    expect(imported).toContain(join(SRC, "lib/getApiErrorMessage.ts"));
    expect(
      inImported.filter(({ popUp }) => popUp.kind === "native").map(at),
    ).toEqual([]);
  });

  it("given every page and kit file under src/redesign > then none asks with the browser's confirm(), alert() or prompt()", () => {
    expect(
      inRedesign
        .filter(({ file, popUp }) => popUp.kind === "asks" && !isTest(file))
        .map(at),
    ).toEqual([]);
  });

  it("given every page and kit file under src/redesign > then only the listed ones write aria-modal", () => {
    const own = inRedesign
      .filter(({ file, popUp }) => popUp.kind === "modal" && !isTest(file))
      .map(({ file }) => shown(REDESIGN, file));
    expect([...new Set(own)].sort()).toEqual(Object.keys(OWN_MODAL).sort());
  });

  it("given the list > then each entry says why it writes its own modal", () => {
    for (const reason of Object.values(OWN_MODAL)) {
      expect(reason.split(" ").length).toBeGreaterThanOrEqual(3);
    }
  });

  /** What the gate finds in a page written at `src/redesign/probe/Page.tsx`. */
  const kinds = (source: string) =>
    scan(source, join(REDESIGN, "probe/Page.tsx")).popUps.map(
      ({ kind }) => kind,
    );

  it("given each way a page draws a pop-up round the kit > then the gate sees it", () => {
    const seen: Record<string, PopUp["kind"]> = {
      "export const A = () => <dialog ref={ref} closedby='any' />;": "native",
      "ref.current?.showModal();": "native",
      'ref.current?.["showModal"]();': "native",
      'React.createElement("dialog", { ref });': "native",
      "document.createElement(`DIALOG`);": "native",
      'import { Modal } from "@/components/ui/modal";': "native",
      "import { Modal } from '../../components/ui/modal/index';": "native",
      'export { Modal } from "@/components/ui/modal/index.tsx";': "native",
      "const { Modal } = await import(`@/components/ui/modal`);": "native",
      'const Modal = dynamic(() => import("@/components/ui/modal"));': "native",
      'vi.mock("@/components/ui/modal", () => ({ Modal: () => null }));':
        "native",
      'if (window.confirm("Cancel membership?")) cancel();': "asks",
      'if (confirm("Cancel subscription?")) cancel();': "asks",
      'globalThis.alert("Saved");': "asks",
      'const why = window.prompt("Why?");': "asks",
      'window["confirm"]("Sure?");': "asks",
      "const ask = self.confirm;": "asks",
      // #5478: a type wrapper, a destructured question, or an alias of the
      // browser global still asks round the kit.
      '(window as Window).confirm("Sure?");': "asks",
      'window!.alert("Saved");': "asks",
      '(window satisfies Window).prompt("Why?");': "asks",
      'const { confirm } = window;\nconfirm("Sure?");': "asks",
      "const { confirm: ask } = globalThis;": "asks",
      'const w = window;\nw.confirm("Sure?");': "asks",
      'export const A = () => <div role="dialog" aria-modal="true" />;':
        "modal",
      "export const A = () => <div role='dialog' aria-modal />;": "modal",
      "export const A = (open: boolean) => <div aria-modal={open} />;": "modal",
      'export const A = (el: HTMLElement) => el.setAttribute("aria-modal", "true");':
        "modal",
    };
    for (const [source, kind] of Object.entries(seen)) {
      expect(kinds(source), source).toEqual([kind]);
    }
  });

  it("given look-alikes > then the gate leaves them alone: comments, strings, the kit's own parts, a name the page declares", () => {
    for (const source of [
      "// never a native <dialog>, showModal() or window.confirm() here\nexport {};",
      "/* <dialog> */ export const A = () => <Dialog title='Receipt' onClose={close} />;",
      'it("asks in the kit, not a native <dialog> or window.confirm()", () => {});',
      'export const A = () => <p>Press confirm() to go on, not "showModal"</p>;',
      'import Dialog from "../ui/Dialog";',
      'import ConfirmDialog from "../ui/ConfirmDialog";',
      'import { modalTitle } from "@/components/ui/modalTitle";',
      'export const A = () => <div role="dialog" aria-labelledby="t" />;',
      'export const A = () => <div role="dialog" aria-modal="false" />;',
      "export const A = () => <div aria-modal={false} />;",
      'export const A = (el: HTMLElement) => el.setAttribute("aria-modal", "false");',
      'export const A = (el: HTMLElement) => el.setAttribute("aria-label", "true");',
      'function confirm(reason: string) { return reason; }\nconfirm("x");',
      'const alert = (words: string) => words;\nalert("Saved");',
      "export function B(prompt: () => void) { prompt(); }",
      "user.confirm(); panel.alert();",
      'document.createElement("div");',
      // #5478: showModal counts only as a call; a React boolean of that name is not one.
      "export const A = (props: { showModal: boolean }) => (props.showModal ? <p /> : null);",
      "const open = state.showModal;",
      "const { showModal } = props;",
    ]) {
      expect(kinds(source), source).toEqual([]);
    }
  });
});
