import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type * as TS from "@typescript/old";

/*
 * The design guide kit's touch scan (#3352): every control a finger touches
 * reaches 44pt by its size or its hitSlop, and every control a screen reader
 * lands on has a spoken name and a role.
 *
 * WHY A SOURCE SCAN. happy-dom has no layout, so a render test cannot measure
 * a box, and react-native-web drops hitSlop on Pressable, so a rendered tree
 * does not even carry the slop. What the kit promises is written in its
 * source: a style's height and width, a hitSlop, and the icons and words
 * inside a control. This reads them with the TypeScript compiler and works
 * the numbers out the way the code does, one branch at a time: GuideButton's
 * slop is computed from its own height, so 40 tall gets 2 above and below and
 * 52 tall gets none, and each pair is checked together.
 *
 * WHICH TYPESCRIPT. apps/app pins TypeScript 7, the native compiler, which
 * has no JS API. The repo root keeps TypeScript 6 for the tools that need one
 * (the `typescript` alias pinned by scripts/dependency-hygiene.test.mjs), the
 * same copy scripts/design-tokens/audit.mjs parses app sources with. It is
 * loaded from the root on purpose, and typed from `@typescript/old`, the
 * package that alias re-exports.
 *
 * WHAT COUNTS AS A TOUCHABLE. A Pressable of any kind (MotionPressable,
 * SpringPressable, Pressable), a Touchable*, a TextInput, or any element with
 * an onPress that the kit did not define itself. A kit part used inside
 * another (GuideButton in GuideMoneyCard) is checked once, where it is drawn.
 *
 * HOW A SIZE IS READ.
 *   - A stated height or width wins; a minHeight or minWidth is a floor.
 *   - With no height stated, the box is at least as tall as its tallest child
 *     in the flow plus its padding: an icon is as big as its `size`, GText is
 *     as tall as its line height (GUIDE_LINE), a box as its own style says.
 *     Content the kit cannot see (a `{children}` or a prop holding a node)
 *     counts as nothing.
 *   - A text field is at least one line of its own words tall.
 *   - A width is checked when the control states one in points, or when icons
 *     are all it shows on every branch (it is then as wide as its icons).
 *     Words, a text field or content the scan cannot see take the width their
 *     layout gives them, which the source cannot measure.
 *   - A height set by layout (a percentage) or a style the scan cannot read
 *     proves nothing, so it fails rather than passes.
 *   - The caller's own `style` prop is not the kit's drawing: it is checked
 *     where the caller draws it.
 *   - The slop is added on each side, as React Native does on phones. The web
 *     ignores hitSlop on Pressable; there the drawn box is the target.
 *
 * WHAT COUNTS AS A SPOKEN NAME. An accessibilityLabel (or aria-label), or
 * words drawn inside the control on every branch. A label taken from an
 * optional prop with no default may be missing, so an icon-only control
 * cannot rely on one. Every touchable except a TextInput also needs an
 * accessibilityRole (or role), and accessible={false} hides it from screen
 * readers, which needs a stated reason.
 */

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const ts = createRequire(path.join(repoRoot, "package.json"))(
  "typescript",
) as typeof TS;

/** The floor for anything a finger touches (docs/UI_DESIGN_SYSTEM.md, section 1). */
const FLOOR = 44;
/** A Pressable of any kind, a legacy Touchable or a text field. */
const TOUCHABLE_TAG = /^(?:\w*Pressable|Touchable\w*|TextInput)$/;
/** GText, AnimatedGText, Text: words, as tall as their line height. */
const TEXT_TAG = /Text$/;
const PRESS_HANDLERS = ["onPress", "onLongPress", "onPressIn", "onPressOut"];
/** More branches than this in one value is treated as unreadable. */
const MAX_BRANCHES = 64;

export type KitSource = { readonly file: string; readonly text: string };

export type KitTouchable = {
  /** `file > component > tag`, with ` #2` and up for a second one of the same tag. */
  readonly key: string;
  readonly line: number;
  /** Why the 44pt floor is not proven; empty when it is. */
  readonly floor: readonly string[];
  /** Why the spoken name or role is missing; empty when both are there. */
  readonly spoken: readonly string[];
};

type Val =
  | { readonly t: "num"; readonly v: number }
  | { readonly t: "str"; readonly v: string }
  | { readonly t: "bool"; readonly v: boolean }
  | { readonly t: "nil" }
  | {
      readonly t: "obj";
      readonly v: ReadonlyMap<string, Val>;
      readonly open: boolean;
    }
  | { readonly t: "arr"; readonly v: readonly Val[] }
  | { readonly t: "alt"; readonly v: readonly Val[] }
  | { readonly t: "caller" }
  | { readonly t: "unknown"; readonly why: string };

const NIL: Val = { t: "nil" };
const CALLER: Val = { t: "caller" };
const num = (v: number): Val => ({ t: "num", v });
const unknown = (why: string): Val => ({ t: "unknown", why });

function valKey(v: Val): string {
  switch (v.t) {
    case "num":
    case "str":
    case "bool":
      return `${v.t}:${String(v.v)}`;
    case "obj":
      return `obj${v.open ? "+" : ""}{${[...v.v]
        .map(([k, x]) => `${k}=${valKey(x)}`)
        .sort()
        .join(",")}}`;
    case "arr":
      return `[${v.v.map(valKey).join(",")}]`;
    case "alt":
      return `alt(${v.v.map(valKey).join("|")})`;
    case "unknown":
      return `?${v.why}`;
    default:
      return v.t;
  }
}

/** One of these at runtime; nested branches flatten, repeats collapse. */
function alt(options: readonly Val[]): Val {
  const flat = options.flatMap((o) => (o.t === "alt" ? o.v : [o]));
  const unique = [...new Map(flat.map((o) => [valKey(o), o])).values()];
  if (unique.length === 1) return unique[0];
  if (unique.length > MAX_BRANCHES) return unknown("too many branches");
  return { t: "alt", v: unique };
}

/** Every number this value can be, or undefined when any branch is not a number. */
function numbers(v: Val): number[] | undefined {
  if (v.t === "num") return [v.v];
  if (v.t !== "alt") return undefined;
  const out: number[] = [];
  for (const o of v.v) {
    if (o.t !== "num") return undefined;
    out.push(o.v);
  }
  return out;
}

function truthy(v: Val): boolean | undefined {
  switch (v.t) {
    case "num":
      return v.v !== 0 && !Number.isNaN(v.v);
    case "str":
      return v.v !== "";
    case "bool":
      return v.v;
    case "nil":
      return false;
    case "obj":
    case "arr":
      return true;
    case "alt": {
      const all = v.v.map(truthy);
      return all.every((x) => x === all[0]) ? all[0] : undefined;
    }
    default:
      return undefined;
  }
}

type Kit = {
  readonly files: ReadonlyMap<string, TS.SourceFile>;
  /** Every PascalCase function or constant a kit file declares: kit parts, not touchables. */
  readonly parts: ReadonlySet<string>;
  readonly lineHeights: Readonly<Record<number, number>>;
};

type Env = {
  /** Values pinned for this evaluation: a call's parameters and this world's branch choices. */
  readonly bound: ReadonlyMap<TS.Node, Val>;
  /** Initializers being evaluated, so a cycle reads as unknown instead of looping. */
  readonly active: ReadonlySet<TS.Node>;
  readonly depth: number;
};

type Decl =
  | {
      readonly kind: "var";
      readonly node: TS.VariableDeclaration;
      readonly isConst: boolean;
    }
  | { readonly kind: "param"; readonly node: TS.ParameterDeclaration }
  | {
      readonly kind: "prop";
      readonly node: TS.BindingElement;
      readonly name: string;
    }
  | { readonly kind: "destructured"; readonly node: TS.BindingElement }
  | { readonly kind: "function"; readonly node: TS.FunctionDeclaration }
  | {
      readonly kind: "import";
      readonly node: TS.ImportSpecifier;
      readonly from: string;
    };

function isFunctionLike(node: TS.Node): node is TS.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

/** The binding element (or identifier) declaring `name` inside a binding name. */
function bindingIn(
  name: TS.BindingName,
  wanted: string,
): TS.Identifier | TS.BindingElement | undefined {
  if (ts.isIdentifier(name)) return name.text === wanted ? name : undefined;
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    if (ts.isIdentifier(element.name)) {
      if (element.name.text === wanted) return element;
    } else {
      const inner = bindingIn(element.name, wanted);
      if (inner) return inner;
    }
  }
  return undefined;
}

/** Where an identifier is declared, by walking out through its scopes. */
function declarationOf(id: TS.Identifier): Decl | undefined {
  const wanted = id.text;
  for (let node: TS.Node | undefined = id.parent; node; node = node.parent) {
    if (isFunctionLike(node)) {
      for (const parameter of node.parameters) {
        const found = bindingIn(parameter.name, wanted);
        if (!found) continue;
        if (ts.isIdentifier(found)) return { kind: "param", node: parameter };
        return { kind: "prop", name: wanted, node: found };
      }
    }
    if (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node)) {
      for (const statement of node.statements) {
        if (ts.isVariableStatement(statement)) {
          const isConst =
            (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
          for (const declaration of statement.declarationList.declarations) {
            const found = bindingIn(declaration.name, wanted);
            if (!found) continue;
            if (ts.isIdentifier(found))
              return { isConst, kind: "var", node: declaration };
            return { kind: "destructured", node: found };
          }
        } else if (
          ts.isFunctionDeclaration(statement) &&
          statement.name?.text === wanted
        ) {
          return { kind: "function", node: statement };
        } else if (
          ts.isImportDeclaration(statement) &&
          ts.isStringLiteral(statement.moduleSpecifier)
        ) {
          const bindings = statement.importClause?.namedBindings;
          if (bindings && ts.isNamedImports(bindings)) {
            for (const specifier of bindings.elements) {
              if (specifier.name.text === wanted)
                return {
                  from: statement.moduleSpecifier.text,
                  kind: "import",
                  node: specifier,
                };
            }
          }
        }
      }
    }
  }
  return undefined;
}

function fileOf(node: TS.Node): string {
  return node.getSourceFile().fileName;
}

/** The kit file an import names, if it is one: "./guideTokens" or "@mobile/design/guide/guideTokens". */
function kitFileFor(
  kit: Kit,
  importer: string,
  specifier: string,
): TS.SourceFile | undefined {
  let base: string;
  if (specifier.startsWith("./") || specifier.startsWith("../"))
    base = path.posix.join(path.posix.dirname(importer), specifier);
  else if (specifier.startsWith("@mobile/design/guide/"))
    base = specifier.slice("@mobile/design/guide/".length);
  else return undefined;
  return kit.files.get(`${base}.ts`) ?? kit.files.get(`${base}.tsx`);
}

/** The exported top-level declaration called `name` in a kit file. */
function exportedDeclaration(
  file: TS.SourceFile,
  name: string,
): TS.VariableDeclaration | TS.FunctionDeclaration | undefined {
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      return statement;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
          return declaration;
      }
    }
  }
  return undefined;
}

function deeper(env: Env, extra?: TS.Node): Env {
  return {
    active: extra ? new Set([...env.active, extra]) : env.active,
    bound: env.bound,
    depth: env.depth + 1,
  };
}

function skipOuter(expression: TS.Expression): TS.Expression {
  let e = expression;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

function identifierValue(id: TS.Identifier, kit: Kit, env: Env): Val {
  if (id.text === "undefined") return NIL;
  const decl = declarationOf(id);
  if (!decl) return unknown(`${id.text} is not declared in the kit`);
  const pinned = env.bound.get(decl.node);
  if (pinned) return pinned;
  switch (decl.kind) {
    case "var":
      if (!decl.isConst || !decl.node.initializer)
        return unknown(`${id.text} can change`);
      if (env.active.has(decl.node))
        return unknown(`${id.text} refers to itself`);
      return evaluate(decl.node.initializer, kit, deeper(env, decl.node));
    case "prop":
      // The caller's own style is the caller's drawing, checked where the caller draws it.
      return decl.name === "style" || decl.name === "contentStyle"
        ? CALLER
        : unknown(`the ${decl.name} prop`);
    case "param":
      return unknown(`the ${id.text} parameter`);
    case "destructured":
      return unknown(`${id.text} is taken out of another value`);
    case "function":
      return unknown(`${id.text} is a function`);
    case "import": {
      const file = kitFileFor(kit, fileOf(id), decl.from);
      const target =
        file &&
        exportedDeclaration(
          file,
          (decl.node.propertyName ?? decl.node.name).text,
        );
      if (!target || !ts.isVariableDeclaration(target) || !target.initializer)
        return unknown(`${id.text} from ${decl.from}`);
      if (env.active.has(target)) return unknown(`${id.text} refers to itself`);
      return evaluate(target.initializer, kit, deeper(env, target));
    }
  }
}

function propertyName(name: TS.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  return undefined;
}

function objectValue(e: TS.ObjectLiteralExpression, kit: Kit, env: Env): Val {
  const props = new Map<string, Val>();
  let open = false;
  for (const property of e.properties) {
    if (ts.isPropertyAssignment(property)) {
      const key = propertyName(property.name);
      if (key === undefined) open = true;
      else props.set(key, evaluate(property.initializer, kit, env));
    } else if (ts.isShorthandPropertyAssignment(property)) {
      props.set(property.name.text, identifierValue(property.name, kit, env));
    } else if (ts.isSpreadAssignment(property)) {
      const spread = evaluate(property.expression, kit, env);
      if (spread.t === "obj") {
        for (const [k, v] of spread.v) props.set(k, v);
        open ||= spread.open;
      } else if (spread.t !== "nil") {
        open = true;
      }
    }
  }
  return { open, t: "obj", v: props };
}

function getProperty(base: Val, key: string): Val {
  if (base.t === "obj")
    return base.v.get(key) ?? (base.open ? unknown(`.${key}`) : NIL);
  if (base.t === "alt") return alt(base.v.map((o) => getProperty(o, key)));
  return unknown(`.${key}`);
}

function numericOp(a: Val, b: Val, op: (x: number, y: number) => number): Val {
  const xs = numbers(a);
  const ys = numbers(b);
  if (!xs || !ys) return unknown("arithmetic on a value that is not a number");
  return alt(xs.flatMap((x) => ys.map((y) => num(op(x, y)))));
}

function binaryValue(e: TS.BinaryExpression, kit: Kit, env: Env): Val {
  const op = e.operatorToken.kind;
  const left = evaluate(e.left, kit, env);
  const right = () => evaluate(e.right, kit, env);
  const S = ts.SyntaxKind;
  if (op === S.AmpersandAmpersandToken) {
    const c = truthy(left);
    return c === true ? right() : c === false ? NIL : alt([NIL, right()]);
  }
  if (op === S.BarBarToken) {
    const c = truthy(left);
    return c === true ? left : c === false ? right() : alt([left, right()]);
  }
  if (op === S.QuestionQuestionToken) {
    if (left.t === "nil") return right();
    if (
      left.t === "num" ||
      left.t === "str" ||
      left.t === "bool" ||
      left.t === "obj" ||
      left.t === "arr"
    )
      return left;
    return alt([left, right()]);
  }
  const arithmetic: Partial<
    Record<TS.SyntaxKind, (x: number, y: number) => number>
  > = {
    [S.PlusToken]: (x, y) => x + y,
    [S.MinusToken]: (x, y) => x - y,
    [S.AsteriskToken]: (x, y) => x * y,
    [S.SlashToken]: (x, y) => x / y,
  };
  const f = arithmetic[op];
  if (f) return numericOp(left, right(), f);
  return unknown(`the operator ${e.operatorToken.getText()}`);
}

type FunctionNode =
  TS.FunctionDeclaration | TS.ArrowFunction | TS.FunctionExpression;

/** The function an identifier calls, when the kit declares it. */
function calledFunction(
  callee: TS.Identifier,
  kit: Kit,
): FunctionNode | undefined {
  const decl = declarationOf(callee);
  if (!decl) return undefined;
  if (decl.kind === "function") return decl.node;
  if (decl.kind === "var" && decl.isConst && decl.node.initializer) {
    const init = skipOuter(decl.node.initializer);
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
  }
  if (decl.kind === "import") {
    const file = kitFileFor(kit, fileOf(callee), decl.from);
    const target =
      file &&
      exportedDeclaration(
        file,
        (decl.node.propertyName ?? decl.node.name).text,
      );
    if (target && ts.isFunctionDeclaration(target)) return target;
  }
  return undefined;
}

/** Runs a kit function the way it is written: parameters, constants, one return. */
function applyFunction(
  fn: FunctionNode,
  args: readonly Val[],
  kit: Kit,
  env: Env,
): Val {
  if (env.depth > 24) return unknown("calls nested too deep");
  const bound = new Map(env.bound);
  fn.parameters.forEach((parameter, index) => {
    if (!ts.isIdentifier(parameter.name)) return;
    const given = args[index];
    bound.set(
      parameter,
      given ??
        (parameter.initializer
          ? evaluate(parameter.initializer, kit, env)
          : NIL),
    );
  });
  const inner: Env = { active: env.active, bound, depth: env.depth + 1 };
  if (!fn.body) return unknown("a function with no body");
  if (!ts.isBlock(fn.body)) return evaluate(fn.body, kit, inner);
  for (const statement of fn.body.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer)
          bound.set(declaration, evaluate(declaration.initializer, kit, inner));
      }
      continue;
    }
    if (ts.isReturnStatement(statement))
      return statement.expression
        ? evaluate(statement.expression, kit, inner)
        : NIL;
    return unknown(`a ${ts.SyntaxKind[statement.kind]} inside a function`);
  }
  return NIL;
}

function callValue(e: TS.CallExpression, kit: Kit, env: Env): Val {
  const callee = skipOuter(e.expression);
  const name = callee.getText();
  if (name === "Math.max" || name === "Math.min") {
    const lists = e.arguments.map((a) => numbers(evaluate(a, kit, env)));
    if (lists.length === 0 || lists.some((l) => !l))
      return unknown(`${name} of a value that is not a number`);
    let combos: number[][] = [[]];
    for (const list of lists as number[][])
      combos = combos.flatMap((c) => list.map((x) => [...c, x]));
    return alt(
      combos.map((c) =>
        num(name === "Math.max" ? Math.max(...c) : Math.min(...c)),
      ),
    );
  }
  if (name === "StyleSheet.create" && e.arguments[0])
    return evaluate(e.arguments[0], kit, env);
  if (ts.isIdentifier(callee)) {
    const fn = calledFunction(callee, kit);
    if (fn)
      return applyFunction(
        fn,
        e.arguments.map((a) => evaluate(a, kit, env)),
        kit,
        env,
      );
  }
  return unknown(`what ${name}() returns`);
}

function evaluate(expression: TS.Expression, kit: Kit, env: Env): Val {
  if (env.depth > 48) return unknown("nested too deep");
  const e = skipOuter(expression);
  const S = ts.SyntaxKind;
  if (ts.isNumericLiteral(e)) return num(Number(e.text));
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
    return { t: "str", v: e.text };
  if (e.kind === S.TrueKeyword || e.kind === S.FalseKeyword)
    return { t: "bool", v: e.kind === S.TrueKeyword };
  if (e.kind === S.NullKeyword) return NIL;
  if (ts.isPrefixUnaryExpression(e)) {
    const operand = evaluate(e.operand, kit, env);
    if (e.operator === S.MinusToken)
      return numericOp(num(0), operand, (x, y) => x - y);
    if (e.operator === S.ExclamationToken) {
      const c = truthy(operand);
      return c === undefined ? unknown("a negation") : { t: "bool", v: !c };
    }
    return unknown("a prefix operator");
  }
  if (ts.isIdentifier(e)) return identifierValue(e, kit, env);
  if (ts.isObjectLiteralExpression(e)) return objectValue(e, kit, env);
  if (ts.isArrayLiteralExpression(e)) {
    return {
      t: "arr",
      v: e.elements.map((el) =>
        ts.isSpreadElement(el) ? unknown("a spread") : evaluate(el, kit, env),
      ),
    };
  }
  if (ts.isConditionalExpression(e)) {
    const c = truthy(evaluate(e.condition, kit, env));
    if (c === true) return evaluate(e.whenTrue, kit, env);
    if (c === false) return evaluate(e.whenFalse, kit, env);
    return alt([
      evaluate(e.whenTrue, kit, env),
      evaluate(e.whenFalse, kit, env),
    ]);
  }
  if (ts.isBinaryExpression(e)) return binaryValue(e, kit, env);
  if (ts.isCallExpression(e)) return callValue(e, kit, env);
  if (ts.isPropertyAccessExpression(e)) {
    if (e.getText() === "StyleSheet.absoluteFill") {
      return {
        open: false,
        t: "obj",
        v: new Map([["position", { t: "str", v: "absolute" } as Val]]),
      };
    }
    return getProperty(evaluate(e.expression, kit, env), e.name.text);
  }
  if (ts.isElementAccessExpression(e)) {
    const key = evaluate(e.argumentExpression, kit, env);
    if (key.t === "num" || key.t === "str")
      return getProperty(evaluate(e.expression, kit, env), String(key.v));
    return unknown("an index the scan cannot read");
  }
  return unknown(`a ${S[e.kind]}`);
}

// ---------------------------------------------------------------- styles

type Style = {
  readonly props: ReadonlyMap<string, Val>;
  readonly open: boolean;
};

const EMPTY_STYLE: Style = { open: false, props: new Map() };
const OPEN_STYLE: Style = { open: true, props: new Map() };

function styleKey(s: Style): string {
  return `${s.open ? "+" : ""}${[...s.props]
    .map(([k, v]) => `${k}=${valKey(v)}`)
    .sort()
    .join(",")}`;
}

function uniqueStyles(styles: readonly Style[]): Style[] {
  return [...new Map(styles.map((s) => [styleKey(s), s])).values()];
}

/** A later entry wins; one the scan cannot read may replace anything before it. */
function mergeStyles(a: Style, b: Style): Style {
  const props = new Map<string, Val>();
  for (const [k, v] of a.props)
    props.set(
      k,
      b.open
        ? unknown(`${k} may be replaced by a style the scan cannot read`)
        : v,
    );
  for (const [k, v] of b.props) props.set(k, v);
  return { open: a.open || b.open, props };
}

/** Every flat style a `style` value can resolve to. */
function flattenStyle(v: Val): Style[] {
  switch (v.t) {
    case "nil":
    case "bool":
    case "caller":
      return [EMPTY_STYLE];
    case "obj":
      return [{ open: v.open, props: v.v }];
    case "alt":
      return uniqueStyles(v.v.flatMap(flattenStyle));
    case "arr": {
      let acc: Style[] = [EMPTY_STYLE];
      for (const entry of v.v) {
        if (entry.t === "caller") continue;
        const next = flattenStyle(entry);
        acc = uniqueStyles(
          acc.flatMap((a) => next.map((n) => mergeStyles(a, n))),
        );
        if (acc.length > 256) return [OPEN_STYLE];
      }
      return acc;
    }
    default:
      return [OPEN_STYLE];
  }
}

type Size = number | "absent" | "layout" | "unreadable";

function sizeIn(style: Style, key: string): Size {
  const v = style.props.get(key);
  if (v === undefined) return style.open ? "unreadable" : "absent";
  if (v.t === "nil") return "absent";
  const ns = numbers(v);
  if (ns) return Math.min(...ns);
  return v.t === "str" ? "layout" : "unreadable";
}

function paddingIn(
  style: Style,
  side: "Top" | "Bottom" | "Left" | "Right",
): number {
  const axis =
    side === "Top" || side === "Bottom"
      ? "paddingVertical"
      : "paddingHorizontal";
  for (const key of [`padding${side}`, axis, "padding"]) {
    const v = sizeIn(style, key);
    if (typeof v === "number") return v;
    if (v !== "absent") return 0;
  }
  return 0;
}

type Dim = "height" | "width";

function padding(style: Style, dim: Dim): number {
  return dim === "height"
    ? paddingIn(style, "Top") + paddingIn(style, "Bottom")
    : paddingIn(style, "Left") + paddingIn(style, "Right");
}

/** The smallest a box can draw along one side, given what is inside it. */
function lowerBound(style: Style, dim: Dim, content: number): number {
  const exact = sizeIn(style, dim);
  const min = sizeIn(style, dim === "height" ? "minHeight" : "minWidth");
  const floor = typeof min === "number" ? min : 0;
  if (typeof exact === "number") return Math.max(exact, floor);
  if (exact !== "absent") return floor;
  return Math.max(floor, content + padding(style, dim));
}

// ---------------------------------------------------------------- JSX

type Opening = TS.JsxOpeningElement | TS.JsxSelfClosingElement;
type Element = TS.JsxElement | TS.JsxSelfClosingElement;

function openingOf(element: Element): Opening {
  return ts.isJsxElement(element) ? element.openingElement : element;
}

function tagOf(opening: Opening): {
  readonly full: string;
  readonly simple: string;
} {
  const full = opening.tagName.getText();
  return { full, simple: full.slice(full.lastIndexOf(".") + 1) };
}

function attributesOf(opening: Opening): {
  readonly attrs: ReadonlyMap<string, TS.JsxAttribute>;
  readonly spread: boolean;
} {
  const attrs = new Map<string, TS.JsxAttribute>();
  let spread = false;
  for (const property of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(property)) spread = true;
    else attrs.set(property.name.getText(), property);
  }
  return { attrs, spread };
}

function attributeValue(
  attr: TS.JsxAttribute | undefined,
  kit: Kit,
  env: Env,
): Val | undefined {
  if (!attr) return undefined;
  const init = attr.initializer;
  if (!init) return { t: "bool", v: true };
  if (ts.isStringLiteral(init)) return { t: "str", v: init.text };
  if (ts.isJsxExpression(init))
    return init.expression ? evaluate(init.expression, kit, env) : NIL;
  return unknown("an element given as a prop");
}

/**
 * What a control's content guarantees: the smallest it can draw, whether words
 * show on every branch (`words`) or on some (`someWords`), and whether an icon
 * shows on some branch.
 */
type Box = {
  readonly h: number;
  readonly w: number;
  readonly words: boolean;
  readonly someWords: boolean;
  readonly icons: boolean;
};

const NOTHING: Box = {
  h: 0,
  icons: false,
  someWords: false,
  w: 0,
  words: false,
};
const WORDS: Box = { h: 0, icons: false, someWords: true, w: 0, words: true };

function childrenBox(
  children: readonly TS.JsxChild[],
  kit: Kit,
  env: Env,
): Box {
  let box = NOTHING;
  for (const child of children) {
    const next = childBox(child, kit, env);
    box = {
      h: Math.max(box.h, next.h),
      icons: box.icons || next.icons,
      someWords: box.someWords || next.someWords,
      w: Math.max(box.w, next.w),
      words: box.words || next.words,
    };
  }
  return box;
}

function childBox(child: TS.JsxChild, kit: Kit, env: Env): Box {
  if (ts.isJsxText(child)) return child.text.trim() === "" ? NOTHING : WORDS;
  if (ts.isJsxExpression(child))
    return child.expression
      ? expressionBox(child.expression, kit, env)
      : NOTHING;
  if (ts.isJsxFragment(child)) return childrenBox(child.children, kit, env);
  return elementBox(child, kit, env);
}

/** One branch or the other: only what both draw is guaranteed. */
function either(a: Box, b: Box): Box {
  return {
    h: Math.min(a.h, b.h),
    icons: a.icons || b.icons,
    someWords: a.someWords || b.someWords,
    w: Math.min(a.w, b.w),
    words: a.words && b.words,
  };
}

/** What a `{...}` child draws: both sides of a choice must draw it; `a && b` may draw nothing. */
function expressionBox(expression: TS.Expression, kit: Kit, env: Env): Box {
  const e = skipOuter(expression);
  if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e))
    return elementBox(e, kit, env);
  if (ts.isJsxFragment(e)) return childrenBox(e.children, kit, env);
  if (
    ts.isStringLiteral(e) ||
    ts.isNoSubstitutionTemplateLiteral(e) ||
    ts.isTemplateExpression(e)
  )
    return WORDS;
  if (ts.isConditionalExpression(e))
    return either(
      expressionBox(e.whenTrue, kit, env),
      expressionBox(e.whenFalse, kit, env),
    );
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken
    ) {
      return either(
        expressionBox(e.left, kit, env),
        expressionBox(e.right, kit, env),
      );
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken)
      return either(NOTHING, expressionBox(e.right, kit, env));
  }
  // `{children}`, a prop holding a node, a list: nothing the scan can count on.
  return NOTHING;
}

function hasWords(children: readonly TS.JsxChild[]): boolean {
  return children.some((child) =>
    ts.isJsxText(child)
      ? child.text.trim() !== ""
      : !ts.isJsxExpression(child) || child.expression !== undefined,
  );
}

function elementBox(element: Element, kit: Kit, env: Env): Box {
  const opening = openingOf(element);
  const { simple } = tagOf(opening);
  const { attrs } = attributesOf(opening);
  const children = ts.isJsxElement(element) ? element.children : [];
  const styles = flattenStyle(
    attributeValue(attrs.get("style"), kit, env) ?? NIL,
  );
  if (TEXT_TAG.test(simple)) {
    const sizes = numbers(attributeValue(attrs.get("size"), kit, env) ?? NIL);
    const h = sizes
      ? Math.min(...sizes.map((s) => kit.lineHeights[s] ?? s))
      : Math.min(
          ...styles.map((s) => {
            const lineHeight = sizeIn(s, "lineHeight");
            const fontSize = sizeIn(s, "fontSize");
            return typeof lineHeight === "number"
              ? lineHeight
              : typeof fontSize === "number"
                ? fontSize
                : 0;
          }),
        );
    return hasWords(children) ? { ...WORDS, h } : { ...NOTHING, h };
  }
  const iconSizes = numbers(attributeValue(attrs.get("size"), kit, env) ?? NIL);
  if (iconSizes) {
    const side = Math.min(...iconSizes);
    return { ...NOTHING, h: side, icons: true, w: side };
  }
  const inner = childrenBox(children, kit, env);
  let h = Number.POSITIVE_INFINITY;
  let w = Number.POSITIVE_INFINITY;
  for (const style of styles) {
    const position = style.props.get("position");
    // Out of the flow (or maybe so): it adds nothing to its parent's size.
    const outOfFlow =
      position === undefined
        ? style.open
        : position.t !== "str" || position.v === "absolute";
    h = Math.min(h, outOfFlow ? 0 : lowerBound(style, "height", inner.h));
    w = Math.min(w, outOfFlow ? 0 : lowerBound(style, "width", inner.w));
  }
  return { ...inner, h, w };
}

// ---------------------------------------------------------------- checks

type Slop = {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
};

const NO_SLOP: Slop = { bottom: 0, left: 0, right: 0, top: 0 };

function slopsOf(v: Val | undefined): {
  readonly slops: Slop[];
  readonly readable: boolean;
} {
  if (!v || v.t === "nil") return { readable: true, slops: [NO_SLOP] };
  if (v.t === "num")
    return {
      readable: true,
      slops: [{ bottom: v.v, left: v.v, right: v.v, top: v.v }],
    };
  if (v.t === "obj") {
    let readable = true;
    const side = (key: string) => {
      const x = v.v.get(key);
      if (x === undefined) return 0;
      const ns = numbers(x);
      if (!ns) readable = false;
      return ns ? Math.min(...ns) : 0;
    };
    const slop = {
      bottom: side("bottom"),
      left: side("left"),
      right: side("right"),
      top: side("top"),
    };
    return { readable: readable && !v.open, slops: [slop] };
  }
  if (v.t === "alt") {
    const parts = v.v.map((o) => slopsOf(o));
    return {
      readable: parts.every((p) => p.readable),
      slops: parts.flatMap((p) => p.slops),
    };
  }
  return { readable: false, slops: [NO_SLOP] };
}

/** Numeric constants with a few branches that the style or slop reads: each branch is checked on its own. */
function worlds(expressions: readonly TS.Expression[], kit: Kit): Env[] {
  const base: Env = { active: new Set(), bound: new Map(), depth: 0 };
  const choices: {
    readonly decl: TS.VariableDeclaration;
    readonly options: readonly Val[];
  }[] = [];
  const seen = new Set<TS.Node>();
  const visit = (node: TS.Node): void => {
    const parent = node.parent;
    const isName =
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      ts.isJsxAttribute(parent);
    if (ts.isIdentifier(node) && !isName) {
      const decl = declarationOf(node);
      if (
        decl?.kind === "var" &&
        decl.isConst &&
        decl.node.initializer &&
        !seen.has(decl.node)
      ) {
        seen.add(decl.node);
        const value = evaluate(decl.node.initializer, kit, base);
        if (
          value.t === "alt" &&
          value.v.length <= 4 &&
          value.v.every((o) => o.t === "num")
        )
          choices.push({ decl: decl.node, options: value.v });
        visit(decl.node.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };
  expressions.forEach(visit);
  let bound: Map<TS.Node, Val>[] = [new Map()];
  for (const choice of choices) {
    bound = bound.flatMap((b) =>
      choice.options.map((o) => new Map(b).set(choice.decl, o)),
    );
    if (bound.length > MAX_BRANCHES) return [base];
  }
  return bound.map((b) => ({ active: new Set(), bound: b, depth: 0 }));
}

/** One line of a text's own words: its line height, else its font size. */
function lineOf(style: Style): number {
  const lineHeight = sizeIn(style, "lineHeight");
  const fontSize = sizeIn(style, "fontSize");
  return typeof lineHeight === "number"
    ? lineHeight
    : typeof fontSize === "number"
      ? fontSize
      : 0;
}

function floorProblems(
  opening: Opening,
  children: readonly TS.JsxChild[],
  attrs: ReadonlyMap<string, TS.JsxAttribute>,
  kit: Kit,
): string[] {
  const problems = new Set<string>();
  const { simple } = tagOf(opening);
  const field = simple === "TextInput";
  const exprs = ["style", "hitSlop"].flatMap((name) => {
    const init = attrs.get(name)?.initializer;
    return init && ts.isJsxExpression(init) && init.expression
      ? [init.expression]
      : [];
  });
  for (const env of worlds(exprs, kit)) {
    const inside = childrenBox(children, kit, env);
    // As wide as its icons when icons are all it shows; words, a text field or
    // content the scan cannot see take the width their layout gives them.
    const iconOnly = inside.icons && !inside.someWords && !field;
    const styles = flattenStyle(
      attributeValue(attrs.get("style"), kit, env) ?? NIL,
    );
    const { readable, slops } = slopsOf(
      attributeValue(attrs.get("hitSlop"), kit, env),
    );
    const note = readable
      ? ""
      : " (a hitSlop the scan cannot read counts as 0)";
    for (const style of styles) {
      // A text field draws one line of its own words.
      const content = field ? Math.max(inside.h, lineOf(style)) : inside.h;
      for (const slop of slops) {
        const exactH = sizeIn(style, "height");
        const minH = sizeIn(style, "minHeight");
        if (
          (exactH === "layout" || exactH === "unreadable") &&
          !(typeof minH === "number" && minH > 0)
        ) {
          problems.add(
            `its height cannot be read (${exactH === "layout" ? "set by layout" : "a style the scan cannot read"})`,
          );
        } else {
          const h = lowerBound(style, "height", content);
          const reach = h + slop.top + slop.bottom;
          if (reach < FLOOR)
            problems.add(
              `${h} tall + ${slop.top} above + ${slop.bottom} below = ${reach}, under ${FLOOR}${note}`,
            );
        }
        const exactW = sizeIn(style, "width");
        const minW = sizeIn(style, "minWidth");
        const statesWidth =
          typeof exactW === "number" || (typeof minW === "number" && minW > 0);
        if (exactW === "layout" || (!statesWidth && !iconOnly)) continue;
        if (exactW === "unreadable" && !statesWidth) {
          problems.add(
            "its width cannot be read (a style the scan cannot read)",
          );
          continue;
        }
        const w = lowerBound(style, "width", inside.w);
        const reach = w + slop.left + slop.right;
        if (reach < FLOOR)
          problems.add(
            `${w} wide + ${slop.left} left + ${slop.right} right = ${reach}, under ${FLOOR}${note}`,
          );
      }
    }
  }
  if (attributesOf(opening).spread)
    problems.add("spreads props the scan cannot read");
  return [...problems];
}

/** Whether a destructured prop is optional with no default, so a label read from it may be missing. */
function optionalProp(binding: TS.BindingElement): boolean {
  if (binding.initializer) return false;
  const parameter = binding.parent.parent;
  if (!ts.isParameter(parameter) || !parameter.type) return false;
  const key = (binding.propertyName ?? binding.name).getText();
  const membersOf = (type: TS.TypeNode): readonly TS.TypeElement[] => {
    if (ts.isTypeLiteralNode(type)) return type.members;
    if (ts.isIntersectionTypeNode(type)) return type.types.flatMap(membersOf);
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      const name = type.typeName.text;
      for (const statement of binding.getSourceFile().statements) {
        if (
          ts.isTypeAliasDeclaration(statement) &&
          statement.name.text === name
        )
          return membersOf(statement.type);
        if (
          ts.isInterfaceDeclaration(statement) &&
          statement.name.text === name
        )
          return statement.members;
      }
    }
    return [];
  };
  return membersOf(parameter.type).some(
    (m) =>
      ts.isPropertySignature(m) &&
      m.name.getText() === key &&
      m.questionToken !== undefined,
  );
}

function spokenProblems(
  simple: string,
  attrs: ReadonlyMap<string, TS.JsxAttribute>,
  words: boolean,
  kit: Kit,
): string[] {
  const problems: string[] = [];
  const env: Env = { active: new Set(), bound: new Map(), depth: 0 };
  const accessible = attributeValue(attrs.get("accessible"), kit, env);
  if (accessible?.t === "bool" && !accessible.v)
    problems.push("hidden from screen readers (accessible={false})");
  const label = attrs.get("accessibilityLabel") ?? attrs.get("aria-label");
  if (!label) {
    if (!words) problems.push("no words inside and no accessibilityLabel");
  } else if (!words) {
    const value = attributeValue(label, kit, env);
    const init = label.initializer;
    const expression =
      init && ts.isJsxExpression(init) && init.expression
        ? skipOuter(init.expression)
        : undefined;
    const decl =
      expression && ts.isIdentifier(expression)
        ? declarationOf(expression)
        : undefined;
    if (value?.t === "str" && value.v.trim() === "")
      problems.push("an empty accessibilityLabel");
    else if (decl?.kind === "prop" && optionalProp(decl.node))
      problems.push(
        `its accessibilityLabel comes from the optional ${decl.name} prop and may be missing`,
      );
  }
  if (
    simple !== "TextInput" &&
    !attrs.has("accessibilityRole") &&
    !attrs.has("role")
  )
    problems.push("no accessibilityRole");
  return problems;
}

/** The nearest named function a node sits in: the component that draws it. */
function componentOf(node: TS.Node): string {
  for (let n: TS.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      ts.isVariableDeclaration(n.parent) &&
      ts.isIdentifier(n.parent.name)
    )
      return n.parent.name.text;
  }
  return "(file)";
}

function isPart(name: string): boolean {
  return /^[A-Z]/.test(name) && !/^[A-Z0-9_]+$/.test(name);
}

function parse(sources: readonly KitSource[]): Map<string, TS.SourceFile> {
  return new Map(
    sources.map(({ file, text }) => [
      file,
      ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      ),
    ]),
  );
}

/** Every touchable the kit draws, with what keeps it from the 44pt floor or from a spoken name. */
export function scanKitTouchables(
  sources: readonly KitSource[],
  options: { readonly lineHeights: Readonly<Record<number, number>> },
): KitTouchable[] {
  const files = parse(sources);
  const parts = new Set<string>();
  for (const file of files.values()) {
    const visit = (node: TS.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name && isPart(node.name.text))
        parts.add(node.name.text);
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        isPart(node.name.text)
      )
        parts.add(node.name.text);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  const kit: Kit = { files, lineHeights: options.lineHeights, parts };
  const found: KitTouchable[] = [];
  const seenKeys = new Map<string, number>();
  for (const [name, file] of files) {
    const visit = (node: TS.Node): void => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = openingOf(node);
        const { full, simple } = tagOf(opening);
        const { attrs } = attributesOf(opening);
        const pressable =
          TOUCHABLE_TAG.test(simple) ||
          PRESS_HANDLERS.some((handler) => attrs.has(handler));
        if (pressable && !kit.parts.has(full)) {
          const children = ts.isJsxElement(node) ? node.children : [];
          const base = `${name} > ${componentOf(node)} > ${full}`;
          const count = (seenKeys.get(base) ?? 0) + 1;
          seenKeys.set(base, count);
          const env: Env = { active: new Set(), bound: new Map(), depth: 0 };
          found.push({
            floor: floorProblems(opening, children, attrs, kit),
            key: count === 1 ? base : `${base} #${count}`,
            line:
              file.getLineAndCharacterOfPosition(opening.getStart(file)).line +
              1,
            spoken: spokenProblems(
              simple,
              attrs,
              childrenBox(children, kit, env).words,
              kit,
            ),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/** The kit's exported parts that the props table must list: components (PascalCase) and hooks (use*). */
export function exportedKitParts(sources: readonly KitSource[]): string[] {
  const names: string[] = [];
  for (const file of parse(sources).values()) {
    for (const statement of file.statements) {
      const exported =
        ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      const declared = ts.isFunctionDeclaration(statement)
        ? [statement.name?.text]
        : ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.map((d) =>
              ts.isIdentifier(d.name) &&
              d.initializer &&
              (ts.isArrowFunction(skipOuter(d.initializer)) ||
                ts.isFunctionExpression(skipOuter(d.initializer)))
                ? d.name.text
                : undefined,
            )
          : [];
      for (const name of declared)
        if (name && (isPart(name) || /^use[A-Z]/.test(name))) names.push(name);
    }
  }
  return names.sort();
}
