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
 * WHAT COUNTS AS A TOUCHABLE.
 *   - A Pressable of any kind, a Touchable*, a TextInput, a Switch, a Link or
 *     a core Button, read through aliases (`const Tap = Pressable`,
 *     `import { Pressable as Tap }`, `createAnimatedComponent(Pressable)`).
 *   - Any element with a press, click, touch, responder, href or value-change
 *     handler, or with a role a screen reader announces as something to
 *     activate (button, link, tab, switch and the like).
 *   - A kit part is skipped only when its own drawing holds a touchable the
 *     scan checks there (GuideButton inside GuideMoneyCard). GText draws no
 *     touchable, so `<GText onPress>` is checked where it is drawn.
 *   - React.createElement of a touchable fails: the scan reads JSX only.
 *
 * HOW A SIZE IS READ.
 *   - A stated height or width wins; minHeight and minWidth are floors and
 *     maxHeight and maxWidth are caps. A scale transform scales the result.
 *   - With no height stated, the box is at least as tall as its tallest child
 *     in the flow, with that child's margins, plus its own padding: an icon is
 *     as big as its `size`, text as tall as its line height (GText's comes from
 *     GUIDE_LINE), a box as its own style says. Content the kit cannot see (a
 *     `{children}` or a prop holding a node) counts as nothing.
 *   - A text field is at least one line of its own words tall. A Switch draws
 *     51 by 31.
 *   - A width is checked when the control states one in points, or when icons
 *     are all it shows on every branch (it is then as wide as its icons).
 *     Words, a text field or content the scan cannot see take the width their
 *     layout gives them, which the source cannot measure: a one-letter word
 *     button is not caught.
 *   - A height set by layout (a percentage) or a style the scan cannot read
 *     proves nothing, so it fails rather than passes. A spread or style entry
 *     the scan cannot read may replace every key before it; a conditional one
 *     is read branch by branch.
 *   - The slop is added on each side, as React Native does on phones. Text
 *     takes no hitSlop. The web ignores hitSlop on Pressable; there the drawn
 *     box is the target.
 *   - The control's own `style` prop is the caller's. Inside the kit, a call
 *     that passes a kit part a style setting a size (height, width, a minimum,
 *     a maximum or a transform) fails, because the part's 44pt floor is then
 *     not proven. App code outside the kit is not scanned.
 *
 * WHAT COUNTS AS A SPOKEN NAME. An accessibilityLabel (or aria-label) that is
 * never empty on any branch, or words drawn inside the control on every
 * branch. A label read from an optional prop with no default (`?`,
 * `| undefined`, Partial<...>) may be missing, through `??`, `||`, a constant
 * or a template too. Every touchable except a TextInput, a Switch or a core
 * Button also needs an accessibilityRole (or role) other than none. A control
 * hidden from screen readers (accessible={false}, aria-hidden,
 * accessibilityElementsHidden or importantForAccessibility, on itself or by a
 * parent) needs a stated reason.
 *
 * NOT MODELLED. A touchable nested inside another passes both checks, though
 * VoiceOver may not reach the inner one; GuideHeart inside GuideLogoTile is an
 * open point for a device check.
 */

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const ts = createRequire(path.join(repoRoot, "package.json"))(
  "typescript",
) as typeof TS;
if (typeof ts.createSourceFile !== "function") {
  throw new Error(
    "guideTouchTargets needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins",
  );
}

/** The floor for anything a finger touches (docs/UI_DESIGN_SYSTEM.md, section 1). */
const FLOOR = 44;
/** Controls by kind: a Pressable of any kind, a legacy Touchable or a text field, from wherever they come. */
const TOUCHABLE_TAG = /^(?:\w*Pressable|Touchable\w*|TextInput)$/;
/** Controls whose name is common, by the package that makes them a control (an icon called Link is not one). */
const TOUCHABLE_FROM: Readonly<Record<string, RegExp>> = {
  Button: /^react-native(?:-web)?$/,
  Link: /^expo-router(?:\/|$)/,
  Switch: /^react-native(?:-web)?$/,
};
/** GText, AnimatedGText, Text: words, as tall as their line height. */
const TEXT_TAG = /Text$/;
/** Props that make an element answer a finger. */
const HANDLER =
  /^(?:onPress|onLongPress|onPressIn|onPressOut|onClick|onValueChange|onTouch\w+|on\w*ShouldSetResponder\w*|onResponder\w+|href)$/;
/** Roles a screen reader announces as something to activate. */
const INTERACTIVE_ROLES = new Set([
  "adjustable",
  "button",
  "checkbox",
  "combobox",
  "imagebutton",
  "keyboardkey",
  "link",
  "menuitem",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "togglebutton",
]);
/** Kinds whose role comes with the kind. */
const IMPLICIT_ROLE = new Set(["TextInput", "Switch", "Button"]);
/** The size a kind draws with no style of its own. */
const INTRINSIC: Readonly<Record<string, { h: number; w: number }>> = {
  Switch: { h: 31, w: 51 },
};
/** A style passed to a kit part that sets one of these can shrink the part's touchable. */
const SIZE_KEYS = [
  "height",
  "maxHeight",
  "maxWidth",
  "minHeight",
  "minWidth",
  "transform",
  "width",
];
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

function branches(v: Val): readonly Val[] {
  return v.t === "alt" ? v.v : [v];
}

/** Every number this value can be, or undefined when any branch is not a number. */
function numbers(v: Val): number[] | undefined {
  const out: number[] = [];
  for (const o of branches(v)) {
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

/** Whether a value can be nothing a screen reader could say on some branch. */
function maybeEmpty(v: Val): boolean {
  return branches(v).some(
    (o) =>
      o.t === "nil" || o.t === "bool" || (o.t === "str" && o.v.trim() === ""),
  );
}

/** Only the branches that can be truthy (or falsy); the value itself when none can. */
function narrowTo(v: Val, want: boolean): Val {
  const kept = branches(v).filter((o) => truthy(o) !== !want);
  return kept.length === 0 ? v : alt(kept);
}

type FunctionNode =
  TS.FunctionDeclaration | TS.ArrowFunction | TS.FunctionExpression;

type Kit = {
  readonly files: ReadonlyMap<string, TS.SourceFile>;
  /** Kit components (a PascalCase function, arrow, memo or forwardRef), by their declaration. */
  readonly components: ReadonlyMap<TS.Node, FunctionNode>;
  /** The components whose own drawing holds a touchable the scan checks. */
  readonly drawing: ReadonlySet<TS.Node>;
  readonly lineHeights: Readonly<Record<number, number>>;
};

type Env = {
  /** Values pinned for this evaluation: a call's parameters, this world's branch choices, a narrowed condition. */
  readonly bound: ReadonlyMap<TS.Node, Val>;
  /** Initializers being evaluated, so a cycle reads as unknown instead of looping. */
  readonly active: ReadonlySet<TS.Node>;
  readonly depth: number;
};

const BASE_ENV: Env = { active: new Set(), bound: new Map(), depth: 0 };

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
  for (const ext of [".ts", ".tsx", ".jsx", ".js"]) {
    const file = kit.files.get(`${base}${ext}`);
    if (file) return file;
  }
  return undefined;
}

/** The top-level declaration called `name` in a kit file. */
function topLevelDeclaration(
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

/** What an import binds in the kit, if the kit declares it. */
function importedDeclaration(
  kit: Kit,
  decl: Decl & { kind: "import" },
  importer: string,
): TS.VariableDeclaration | TS.FunctionDeclaration | undefined {
  const file = kitFileFor(kit, importer, decl.from);
  return (
    file &&
    topLevelDeclaration(file, (decl.node.propertyName ?? decl.node.name).text)
  );
}

function deeper(env: Env, extra?: TS.Node): Env {
  return {
    active: extra ? new Set([...env.active, extra]) : env.active,
    bound: env.bound,
    depth: env.depth + 1,
  };
}

function pinned(env: Env, node: TS.Node, value: Val): Env {
  return { ...env, bound: new Map(env.bound).set(node, value) };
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

/** `memo(...)`, `forwardRef(...)`, `React.memo(...)`: wrappers around a component. */
function isWrapperCall(e: TS.Expression): e is TS.CallExpression {
  return (
    ts.isCallExpression(e) &&
    /(?:^|\.)(?:memo|forwardRef)$/.test(e.expression.getText())
  );
}

/** The function a component's initializer draws with, through memo and forwardRef. */
function componentFunction(init: TS.Expression): FunctionNode | undefined {
  const e = skipOuter(init);
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return e;
  if (isWrapperCall(e) && e.arguments[0])
    return componentFunction(e.arguments[0]);
  return undefined;
}

// ---------------------------------------------------------------- optional props

function allowsUndefined(type: TS.TypeNode): boolean {
  if (type.kind === ts.SyntaxKind.UndefinedKeyword) return true;
  if (ts.isLiteralTypeNode(type))
    return type.literal.kind === ts.SyntaxKind.NullKeyword;
  if (ts.isParenthesizedTypeNode(type)) return allowsUndefined(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.some(allowsUndefined);
  return false;
}

function signatureOptional(member: TS.TypeElement): boolean {
  return (
    ts.isPropertySignature(member) &&
    (member.questionToken !== undefined ||
      (member.type !== undefined && allowsUndefined(member.type)))
  );
}

/** Whether a prop is optional in a parameter's type: true, false, or undefined when the type does not say. */
function memberOptional(
  type: TS.TypeNode,
  key: string,
  file: TS.SourceFile,
  depth: number,
): boolean | undefined {
  if (depth > 8) return undefined;
  const members = (list: readonly TS.TypeElement[]) => {
    const member = list.find(
      (m) => ts.isPropertySignature(m) && m.name.getText() === key,
    );
    return member ? signatureOptional(member) : undefined;
  };
  if (ts.isTypeLiteralNode(type)) return members(type.members);
  if (ts.isParenthesizedTypeNode(type))
    return memberOptional(type.type, key, file, depth + 1);
  if (ts.isIntersectionTypeNode(type)) {
    const found = type.types.map((t) =>
      memberOptional(t, key, file, depth + 1),
    );
    return found.includes(false)
      ? false
      : found.includes(true)
        ? true
        : undefined;
  }
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const name = type.typeName.text;
    const inner = type.typeArguments?.[0];
    if (inner && (name === "Partial" || name === "Required")) {
      const found = memberOptional(inner, key, file, depth + 1);
      return found === undefined ? undefined : name === "Partial";
    }
    if (inner && (name === "Readonly" || name === "Pick" || name === "Omit"))
      return memberOptional(inner, key, file, depth + 1);
    for (const statement of file.statements) {
      if (ts.isTypeAliasDeclaration(statement) && statement.name.text === name)
        return memberOptional(statement.type, key, file, depth + 1);
      if (ts.isInterfaceDeclaration(statement) && statement.name.text === name)
        return members(statement.members);
    }
  }
  return undefined;
}

/** A destructured prop the caller may leave out, with no default to fall back on. */
function propOptional(binding: TS.BindingElement): boolean {
  if (binding.initializer) return false;
  const parameter = binding.parent.parent;
  if (!ts.isParameter(parameter) || !parameter.type) return false;
  const key = (binding.propertyName ?? binding.name).getText();
  return (
    memberOptional(parameter.type, key, binding.getSourceFile(), 0) === true
  );
}

// ---------------------------------------------------------------- values

function identifierValue(id: TS.Identifier, kit: Kit, env: Env): Val {
  if (id.text === "undefined") return NIL;
  const decl = declarationOf(id);
  if (!decl) return unknown(`${id.text} is not declared in the kit`);
  const pin = env.bound.get(decl.node);
  if (pin) return pin;
  switch (decl.kind) {
    case "var":
      if (!decl.isConst || !decl.node.initializer)
        return unknown(`${id.text} can change`);
      if (env.active.has(decl.node))
        return unknown(`${id.text} refers to itself`);
      return evaluate(decl.node.initializer, kit, deeper(env, decl.node));
    case "prop": {
      // The control's own style prop is the caller's drawing (see the header).
      if (decl.name === "style" || decl.name === "contentStyle") return CALLER;
      const given = unknown(`the ${decl.name} prop`);
      if (decl.node.initializer)
        return alt([given, evaluate(decl.node.initializer, kit, deeper(env))]);
      return propOptional(decl.node) ? alt([given, NIL]) : given;
    }
    case "param":
      return unknown(`the ${id.text} parameter`);
    case "destructured":
      return unknown(`${id.text} is taken out of another value`);
    case "function":
      return unknown(`${id.text} is a function`);
    case "import": {
      const target = importedDeclaration(kit, decl, fileOf(id));
      if (!target || !ts.isVariableDeclaration(target) || !target.initializer)
        return unknown(`${id.text} from ${decl.from}`);
      if (env.active.has(target)) return unknown(`${id.text} refers to itself`);
      return evaluate(target.initializer, kit, deeper(env, target));
    }
  }
}

/** The environment in which `expression` is known to be truthy (or falsy), when it names a value. */
function narrowed(
  expression: TS.Expression,
  want: boolean,
  kit: Kit,
  env: Env,
): Env {
  let e = skipOuter(expression);
  let wanted = want;
  if (
    ts.isPrefixUnaryExpression(e) &&
    e.operator === ts.SyntaxKind.ExclamationToken
  ) {
    e = skipOuter(e.operand);
    wanted = !want;
  }
  if (!ts.isIdentifier(e)) return env;
  const decl = declarationOf(e);
  if (!decl || decl.kind === "function" || decl.kind === "import") return env;
  return pinned(env, decl.node, narrowTo(identifierValue(e, kit, env), wanted));
}

function propertyName(name: TS.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  return undefined;
}

type Draft = { readonly props: Map<string, Val>; open: boolean };

/** Every key set so far may be replaced by something the scan cannot read. */
function clobber(draft: Draft, why: string): Draft {
  const props = new Map<string, Val>();
  for (const key of draft.props.keys())
    props.set(key, unknown(`${key} may be replaced by ${why}`));
  return { open: true, props };
}

/** One spread branch applied to an object being built. */
function spreadInto(draft: Draft, spread: Val): Draft {
  if (spread.t === "nil" || (spread.t === "bool" && !spread.v))
    return { open: draft.open, props: new Map(draft.props) };
  if (spread.t === "obj") {
    const base = spread.open
      ? clobber(draft, "a spread the scan cannot read")
      : { open: draft.open, props: new Map(draft.props) };
    for (const [k, v] of spread.v) base.props.set(k, v);
    return base;
  }
  return clobber(draft, "a spread the scan cannot read");
}

function objectValue(e: TS.ObjectLiteralExpression, kit: Kit, env: Env): Val {
  let drafts: Draft[] = [{ open: false, props: new Map() }];
  for (const property of e.properties) {
    if (ts.isPropertyAssignment(property)) {
      const key = propertyName(property.name);
      if (key === undefined) {
        drafts = drafts.map((d) => clobber(d, "a computed key"));
      } else {
        const value = evaluate(property.initializer, kit, env);
        for (const draft of drafts) draft.props.set(key, value);
      }
    } else if (ts.isShorthandPropertyAssignment(property)) {
      const value = identifierValue(property.name, kit, env);
      for (const draft of drafts) draft.props.set(property.name.text, value);
    } else if (ts.isSpreadAssignment(property)) {
      // A conditional spread is read branch by branch; anything else may replace every key before it.
      const spread = evaluate(property.expression, kit, env);
      drafts = drafts.flatMap((d) =>
        branches(spread).map((b) => spreadInto(d, b)),
      );
      if (drafts.length > MAX_BRANCHES)
        return unknown("too many branches in an object");
    }
  }
  return alt(drafts.map((d) => ({ open: d.open, t: "obj", v: d.props })));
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
  const S = ts.SyntaxKind;
  const left = evaluate(e.left, kit, env);
  if (op === S.AmpersandAmpersandToken) {
    const right = () =>
      evaluate(e.right, kit, narrowed(e.left, true, kit, env));
    return alt(
      branches(left).map((b) => {
        const c = truthy(b);
        return c === true ? right() : c === false ? b : alt([NIL, right()]);
      }),
    );
  }
  if (op === S.BarBarToken) {
    const right = () =>
      evaluate(e.right, kit, narrowed(e.left, false, kit, env));
    return alt(
      branches(left).map((b) => {
        const c = truthy(b);
        return c === true ? b : c === false ? right() : alt([b, right()]);
      }),
    );
  }
  if (op === S.QuestionQuestionToken) {
    const right = () => evaluate(e.right, kit, env);
    return alt(
      branches(left).map((b) =>
        b.t === "nil"
          ? right()
          : b.t === "unknown" || b.t === "caller"
            ? alt([b, right()])
            : b,
      ),
    );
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
  if (f) return numericOp(left, evaluate(e.right, kit, env), f);
  return unknown(`the operator ${e.operatorToken.getText()}`);
}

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
    const target = importedDeclaration(kit, decl, fileOf(callee));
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

/** A template prints every value it holds; one that may be undefined (or false) prints that word. */
function templateValue(e: TS.TemplateExpression, kit: Kit, env: Env): Val {
  let text = e.head.text;
  let known = true;
  for (const span of e.templateSpans) {
    const value = evaluate(span.expression, kit, env);
    if (branches(value).some((b) => b.t === "nil" || b.t === "bool"))
      return alt([unknown("a template"), NIL]);
    if (value.t === "str" || value.t === "num") text += String(value.v);
    else known = false;
    text += span.literal.text;
  }
  return known ? { t: "str", v: text } : unknown("a template");
}

function evaluate(expression: TS.Expression, kit: Kit, env: Env): Val {
  if (env.depth > 48) return unknown("nested too deep");
  const e = skipOuter(expression);
  const S = ts.SyntaxKind;
  if (ts.isNumericLiteral(e)) return num(Number(e.text));
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
    return { t: "str", v: e.text };
  if (ts.isTemplateExpression(e)) return templateValue(e, kit, env);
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
    const yes = () =>
      evaluate(e.whenTrue, kit, narrowed(e.condition, true, kit, env));
    const no = () =>
      evaluate(e.whenFalse, kit, narrowed(e.condition, false, kit, env));
    if (c === true) return yes();
    if (c === false) return no();
    return alt([yes(), no()]);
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
    case "caller":
      return [EMPTY_STYLE];
    case "bool":
    case "num":
    case "str":
      // React Native drops a falsy entry; a truthy number or word is no style.
      return [truthy(v) ? OPEN_STYLE : EMPTY_STYLE];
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

/** The first of these a style states, as React Native reads them; "unreadable" when it cannot tell. */
function firstStated(
  style: Style,
  keys: readonly string[],
): number | "unreadable" {
  for (const key of keys) {
    const v = sizeIn(style, key);
    if (typeof v === "number") return v;
    if (v === "unreadable") return "unreadable";
    if (v === "layout") return 0; // "auto" and percentages never shrink a box below its content
  }
  return 0;
}

type Dim = "height" | "width";

function sides(
  dim: Dim,
): readonly ["Top", "Bottom"] | readonly ["Left", "Right"] {
  return dim === "height"
    ? (["Top", "Bottom"] as const)
    : (["Left", "Right"] as const);
}

function padding(style: Style, dim: Dim): number {
  const axis = dim === "height" ? "paddingVertical" : "paddingHorizontal";
  return sides(dim).reduce((sum, side) => {
    const v = firstStated(style, [`padding${side}`, axis, "padding"]);
    return sum + (typeof v === "number" ? v : 0);
  }, 0);
}

/** A child's margins along one side, which may be negative; undefined when the scan cannot read them. */
function margins(style: Style, dim: Dim): number | undefined {
  const axis = dim === "height" ? "marginVertical" : "marginHorizontal";
  let sum = 0;
  for (const side of sides(dim)) {
    const v = firstStated(style, [`margin${side}`, axis, "margin"]);
    if (v === "unreadable") return undefined;
    sum += v;
  }
  return sum;
}

function maxKey(dim: Dim): string {
  return dim === "height" ? "maxHeight" : "maxWidth";
}

function minKey(dim: Dim): string {
  return dim === "height" ? "minHeight" : "minWidth";
}

/** The smallest a box can draw along one side, given what is inside it. */
function lowerBound(style: Style, dim: Dim, content: number): number {
  const exact = sizeIn(style, dim);
  const min = sizeIn(style, minKey(dim));
  const max = sizeIn(style, maxKey(dim));
  const floor = typeof min === "number" ? min : 0;
  let size: number;
  if (typeof exact === "number") size = exact;
  else if (exact !== "absent") return floor;
  else size = content + padding(style, dim);
  if (typeof max === "number") size = Math.min(size, max);
  else if (max !== "absent") size = floor;
  return Math.max(size, floor);
}

/** A scale transform's factors, or undefined when the transform cannot be read. */
function scaleOf(
  style: Style,
): { readonly x: number; readonly y: number } | undefined {
  const transform = style.props.get("transform");
  if (transform === undefined || transform.t === "nil") return { x: 1, y: 1 };
  if (transform.t !== "arr") return undefined;
  let x = 1;
  let y = 1;
  for (const step of transform.v) {
    if (step.t !== "obj" || step.open) return undefined;
    for (const [key, value] of step.v) {
      if (key !== "scale" && key !== "scaleX" && key !== "scaleY") continue;
      const ns = numbers(value);
      if (!ns) return undefined;
      const s = Math.min(...ns);
      if (key !== "scaleY") x *= s;
      if (key !== "scaleX") y *= s;
    }
  }
  return { x, y };
}

// ---------------------------------------------------------------- JSX

type Opening = TS.JsxOpeningElement | TS.JsxSelfClosingElement;
type Element = TS.JsxElement | TS.JsxSelfClosingElement;

function openingOf(element: Element): Opening {
  return ts.isJsxElement(element) ? element.openingElement : element;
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

/** A tag's kind: the name it was declared or imported under, and the package it came from. */
type Origin = { readonly name: string; readonly from?: string };

/** The kind behind a name: through `const Tap = Pressable`, `import { Pressable as Tap }` and createAnimatedComponent. */
function originOf(name: TS.Expression, depth = 0): Origin {
  const e = skipOuter(name);
  if (ts.isPropertyAccessExpression(e)) {
    // `Animated.View`, `RN.Pressable`: the package is the one the namespace came from.
    const base = depth > 8 ? undefined : originOf(e.expression, depth + 1);
    return { from: base?.from, name: e.name.text };
  }
  if (!ts.isIdentifier(e) || depth > 8) return { name: e.getText() };
  const decl = declarationOf(e);
  if (decl?.kind === "import")
    return {
      from: decl.from,
      name: (decl.node.propertyName ?? decl.node.name).text,
    };
  if (decl?.kind === "var" && decl.node.initializer) {
    const init = skipOuter(decl.node.initializer);
    if (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init))
      return originOf(init, depth + 1);
    if (
      ts.isCallExpression(init) &&
      /(?:^|\.)createAnimatedComponent$/.test(init.expression.getText()) &&
      init.arguments[0]
    )
      return originOf(init.arguments[0], depth + 1);
  }
  return { name: e.text };
}

/** Whether a kind is a control by itself. */
function touchableKind(origin: Origin): boolean {
  if (TOUCHABLE_TAG.test(origin.name)) return true;
  const from = TOUCHABLE_FROM[origin.name];
  return (
    from !== undefined && origin.from !== undefined && from.test(origin.from)
  );
}

/** The kit component a tag draws, if it is one: declared in this file or imported from another kit file. */
function partOf(name: TS.Expression, kit: Kit): TS.Node | undefined {
  const e = skipOuter(name);
  if (!ts.isIdentifier(e)) return undefined;
  const decl = declarationOf(e);
  if (!decl) return undefined;
  const node =
    decl.kind === "import"
      ? importedDeclaration(kit, decl, fileOf(e))
      : decl.kind === "function" || decl.kind === "var"
        ? decl.node
        : undefined;
  return node && kit.components.has(node) ? node : undefined;
}

type Tag = {
  readonly full: string;
  readonly origin: Origin;
  readonly part: TS.Node | undefined;
};

function tagOf(opening: Opening, kit: Kit): Tag {
  const name = opening.tagName as TS.Expression;
  return {
    full: name.getText(),
    origin: originOf(name),
    part: partOf(name, kit),
  };
}

/** Whether an element answers a finger: its kind, a handler, or an interactive role. */
function interactive(
  origin: Origin,
  attrs: ReadonlyMap<string, TS.JsxAttribute>,
  kit: Kit,
): boolean {
  if (touchableKind(origin)) return true;
  if ([...attrs.keys()].some((name) => HANDLER.test(name))) return true;
  const role = attributeValue(
    attrs.get("accessibilityRole") ?? attrs.get("role"),
    kit,
    BASE_ENV,
  );
  return (
    role !== undefined &&
    branches(role).some((b) => b.t === "str" && INTERACTIVE_ROLES.has(b.v))
  );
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

function holdsJsx(node: TS.Node): boolean {
  if (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node)
  )
    return true;
  return (
    ts.forEachChild(node, (child) => (holdsJsx(child) ? true : undefined)) ===
    true
  );
}

/** Whether a text's own words show on every branch: some child is words that cannot be empty. */
function textWords(
  children: readonly TS.JsxChild[],
  kit: Kit,
  env: Env,
): boolean {
  return children.some((child) => {
    if (ts.isJsxText(child)) return child.text.trim() !== "";
    if (!ts.isJsxExpression(child)) return childBox(child, kit, env).words;
    if (!child.expression) return false;
    if (holdsJsx(child.expression))
      return expressionBox(child.expression, kit, env).words;
    return !maybeEmpty(evaluate(child.expression, kit, env));
  });
}

function hasWords(children: readonly TS.JsxChild[]): boolean {
  return children.some((child) =>
    ts.isJsxText(child)
      ? child.text.trim() !== ""
      : !ts.isJsxExpression(child) || child.expression !== undefined,
  );
}

/** One line of a text's own words: GText's size gives it, else the style's line height or font size. */
function lineOf(
  style: Style,
  sizes: readonly number[] | undefined,
  kit: Kit,
): number {
  if (sizes) return Math.min(...sizes.map((s) => kit.lineHeights[s] ?? s));
  const lineHeight = sizeIn(style, "lineHeight");
  const fontSize = sizeIn(style, "fontSize");
  return typeof lineHeight === "number"
    ? lineHeight
    : typeof fontSize === "number"
      ? fontSize
      : 0;
}

function isText(origin: string): boolean {
  return TEXT_TAG.test(origin) && origin !== "TextInput";
}

function elementBox(element: Element, kit: Kit, env: Env): Box {
  const opening = openingOf(element);
  const name = opening.tagName as TS.Expression;
  const origin = originOf(name).name;
  const { attrs } = attributesOf(opening);
  const children = ts.isJsxElement(element) ? element.children : [];
  const styles = flattenStyle(
    attributeValue(attrs.get("style"), kit, env) ?? NIL,
  );
  const sizes = numbers(attributeValue(attrs.get("size"), kit, env) ?? NIL);
  let inner: Box;
  if (isText(origin)) {
    const words = textWords(children, kit, env);
    inner = { ...NOTHING, someWords: hasWords(children), words };
  } else if (sizes) {
    const side = Math.min(...sizes);
    return { ...NOTHING, h: side, icons: true, w: side };
  } else {
    inner = childrenBox(children, kit, env);
  }
  let h = Number.POSITIVE_INFINITY;
  let w = Number.POSITIVE_INFINITY;
  for (const style of styles) {
    const position = style.props.get("position");
    // Out of the flow (or maybe so): it adds nothing to its parent's size.
    const outOfFlow =
      position === undefined
        ? style.open
        : position.t !== "str" || position.v === "absolute";
    const contentH = isText(origin) ? lineOf(style, sizes, kit) : inner.h;
    const marginH = margins(style, "height");
    const marginW = margins(style, "width");
    h = Math.min(
      h,
      outOfFlow || marginH === undefined
        ? 0
        : Math.max(0, lowerBound(style, "height", contentH) + marginH),
    );
    w = Math.min(
      w,
      outOfFlow || marginW === undefined
        ? 0
        : Math.max(0, lowerBound(style, "width", inner.w) + marginW),
    );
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
      if (x === undefined) {
        // A side a spread the scan cannot read may set counts as none.
        if (v.open) readable = false;
        return 0;
      }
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
    return { readable, slops: [slop] };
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
        const value = evaluate(decl.node.initializer, kit, BASE_ENV);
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
    if (bound.length > MAX_BRANCHES) return [BASE_ENV];
  }
  return bound.map((b) => ({ active: new Set(), bound: b, depth: 0 }));
}

type Touch = {
  readonly opening: Opening;
  readonly children: readonly TS.JsxChild[];
  readonly attrs: ReadonlyMap<string, TS.JsxAttribute>;
  readonly spread: boolean;
  readonly tag: Tag;
};

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function floorProblems(touch: Touch, kit: Kit): string[] {
  const problems = new Set<string>();
  const { attrs, children, tag } = touch;
  const kind = touchableKind(tag.origin) ? tag.origin.name : undefined;
  const field = kind === "TextInput";
  const text = isText(tag.origin.name);
  const intrinsic = kind === undefined ? undefined : INTRINSIC[kind];
  const exprs = ["style", "hitSlop", "size"].flatMap((name) => {
    const init = attrs.get(name)?.initializer;
    return init && ts.isJsxExpression(init) && init.expression
      ? [init.expression]
      : [];
  });
  for (const env of worlds(exprs, kit)) {
    const ownSizes = numbers(
      attributeValue(attrs.get("size"), kit, env) ?? NIL,
    );
    // An icon given an onPress draws its own size; anything else draws its children.
    const inside: Box =
      !text && ownSizes
        ? {
            ...NOTHING,
            h: Math.min(...ownSizes),
            icons: true,
            w: Math.min(...ownSizes),
          }
        : text
          ? {
              ...NOTHING,
              someWords: hasWords(children),
              words: textWords(children, kit, env),
            }
          : childrenBox(children, kit, env);
    // As wide as its icons when icons are all it shows; words, a text field or
    // content the scan cannot see take the width their layout gives them.
    const iconOnly = inside.icons && !inside.someWords && !field;
    const styles = flattenStyle(
      attributeValue(attrs.get("style"), kit, env) ?? NIL,
    );
    const slopValue = attributeValue(attrs.get("hitSlop"), kit, env);
    const { readable, slops } = text
      ? { readable: true, slops: [NO_SLOP] }
      : slopsOf(slopValue);
    const note =
      text && slopValue
        ? " (Text takes no hitSlop)"
        : readable
          ? ""
          : " (a hitSlop the scan cannot read counts as 0)";
    for (const style of styles) {
      const scale = scaleOf(style);
      if (!scale) {
        problems.add("its transform cannot be read");
        continue;
      }
      const line =
        text || field ? lineOf(style, text ? ownSizes : undefined, kit) : 0;
      const contentH = Math.max(inside.h, line, intrinsic?.h ?? 0);
      const contentW = Math.max(inside.w, intrinsic?.w ?? 0);
      for (const slop of slops) {
        const exactH = sizeIn(style, "height");
        const minH = sizeIn(style, "minHeight");
        const maxH = sizeIn(style, "maxHeight");
        const minStated = typeof minH === "number" && minH > 0;
        if ((exactH === "layout" || exactH === "unreadable") && !minStated) {
          problems.add(
            `its height cannot be read (${exactH === "layout" ? "set by layout" : "a style the scan cannot read"})`,
          );
        } else if ((maxH === "layout" || maxH === "unreadable") && !minStated) {
          problems.add("its maxHeight cannot be read");
        } else {
          const h = lowerBound(style, "height", contentH);
          const reach = round((h + slop.top + slop.bottom) * scale.y);
          const scaled = scale.y === 1 ? "" : `, scaled by ${scale.y}`;
          if (reach < FLOOR)
            problems.add(
              `${h} tall + ${slop.top} above + ${slop.bottom} below${scaled} = ${reach}, under ${FLOOR}${note}`,
            );
        }
        const exactW = sizeIn(style, "width");
        const minW = sizeIn(style, "minWidth");
        const maxW = sizeIn(style, "maxWidth");
        const statesWidth =
          typeof exactW === "number" ||
          typeof maxW === "number" ||
          (typeof minW === "number" && minW > 0) ||
          intrinsic !== undefined;
        if (exactW === "layout" || (!statesWidth && !iconOnly)) continue;
        if (
          exactW === "unreadable" &&
          !(typeof minW === "number" && minW > 0)
        ) {
          problems.add(
            "its width cannot be read (a style the scan cannot read)",
          );
          continue;
        }
        const w = lowerBound(style, "width", contentW);
        const reach = round((w + slop.left + slop.right) * scale.x);
        const scaled = scale.x === 1 ? "" : `, scaled by ${scale.x}`;
        if (reach < FLOOR)
          problems.add(
            `${w} wide + ${slop.left} left + ${slop.right} right${scaled} = ${reach}, under ${FLOOR}${note}`,
          );
      }
    }
  }
  if (touch.spread) problems.add("spreads props the scan cannot read");
  return [...problems];
}

/** Why a value hides an element from screen readers, if it can. */
function hiddenBy(name: string, value: Val | undefined): string | undefined {
  if (!value) return undefined;
  const list = branches(value);
  if (name === "accessible")
    return list.some((b) => (b.t === "bool" && !b.v) || b.t === "unknown")
      ? "accessible={false}"
      : undefined;
  if (name === "importantForAccessibility")
    return list.some(
      (b) =>
        (b.t === "str" && (b.v === "no" || b.v === "no-hide-descendants")) ||
        b.t === "unknown",
    )
      ? name
      : undefined;
  return list.some(
    (b) =>
      (b.t === "bool" && b.v) ||
      (b.t === "str" && b.v === "true") ||
      b.t === "unknown",
  )
    ? name
    : undefined;
}

/** Hiding props a parent passes down to its children. */
function hidesChildren(
  name: string,
  value: Val | undefined,
): string | undefined {
  if (name === "importantForAccessibility")
    return value &&
      branches(value).some(
        (b) =>
          (b.t === "str" && b.v === "no-hide-descendants") || b.t === "unknown",
      )
      ? name
      : undefined;
  return name === "aria-hidden" || name === "accessibilityElementsHidden"
    ? hiddenBy(name, value)
    : undefined;
}

const HIDE_PROPS = [
  "accessible",
  "aria-hidden",
  "accessibilityElementsHidden",
  "importantForAccessibility",
];

function spokenProblems(touch: Touch, kit: Kit): string[] {
  const problems: string[] = [];
  const { attrs, children, tag } = touch;
  const env = BASE_ENV;
  for (const name of HIDE_PROPS) {
    const why = hiddenBy(name, attributeValue(attrs.get(name), kit, env));
    if (why) problems.push(`hidden from screen readers (${why})`);
  }
  for (
    let n: TS.Node | undefined = touch.opening.parent;
    n && !isFunctionLike(n);
    n = n.parent
  ) {
    if (!ts.isJsxElement(n) || n.openingElement === touch.opening) continue;
    const parent = attributesOf(n.openingElement).attrs;
    for (const name of HIDE_PROPS) {
      const why = hidesChildren(
        name,
        attributeValue(parent.get(name), kit, env),
      );
      if (why) problems.push(`hidden from screen readers by a parent (${why})`);
    }
  }
  const kind = touchableKind(tag.origin) ? tag.origin.name : undefined;
  const words =
    kind === "Button"
      ? !maybeEmpty(attributeValue(attrs.get("title"), kit, env) ?? NIL)
      : isText(tag.origin.name)
        ? textWords(children, kit, env)
        : childrenBox(children, kit, env).words;
  const label = attrs.get("accessibilityLabel") ?? attrs.get("aria-label");
  if (!label) {
    if (!words) problems.push("no words inside and no accessibilityLabel");
  } else if (!words) {
    const value = attributeValue(label, kit, env) ?? NIL;
    const init = label.initializer;
    const expression =
      init && ts.isJsxExpression(init) && init.expression
        ? skipOuter(init.expression)
        : undefined;
    const decl =
      expression && ts.isIdentifier(expression)
        ? declarationOf(expression)
        : undefined;
    if (value.t === "nil" || (value.t === "str" && value.v.trim() === ""))
      problems.push("its accessibilityLabel is empty");
    else if (maybeEmpty(value))
      problems.push(
        decl?.kind === "prop"
          ? `its accessibilityLabel comes from the optional ${decl.name} prop and may be missing`
          : "its accessibilityLabel may be empty or missing",
      );
  }
  if (kind === undefined || !IMPLICIT_ROLE.has(kind)) {
    const role = attrs.get("accessibilityRole") ?? attrs.get("role");
    const value = role ? (attributeValue(role, kit, env) ?? NIL) : NIL;
    const none = branches(value).find(
      (b) => b.t === "str" && (b.v === "none" || b.v === "presentation"),
    );
    if (!role || value.t === "nil") problems.push("no accessibilityRole");
    else if (none && none.t === "str")
      problems.push(`its accessibilityRole is ${none.v}`);
    else if (maybeEmpty(value))
      problems.push("its accessibilityRole may be missing");
  }
  return problems;
}

/** The nearest named function a node sits in: the component that draws it. */
function componentOf(node: TS.Node): string {
  for (let n: TS.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      let up: TS.Node = n.parent;
      while (ts.isCallExpression(up) && isWrapperCall(up)) up = up.parent;
      if (ts.isVariableDeclaration(up) && ts.isIdentifier(up.name))
        return up.name.text;
      if (up !== n.parent && ts.isFunctionExpression(n) && n.name)
        return n.name.text;
    }
  }
  return "(file)";
}

function isPart(name: string): boolean {
  return /^[A-Z]/.test(name) && !/^[A-Z0-9_]+$/.test(name);
}

function scriptKind(file: string): TS.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".ts")) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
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
        scriptKind(file),
      ),
    ]),
  );
}

function elementsIn(node: TS.Node): Element[] {
  const out: Element[] = [];
  const visit = (n: TS.Node): void => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

/** The kit, with its components and the ones whose drawing holds a checked touchable. */
function buildKit(
  sources: readonly KitSource[],
  lineHeights: Readonly<Record<number, number>>,
): Kit {
  const files = parse(sources);
  const components = new Map<TS.Node, FunctionNode>();
  for (const file of files.values()) {
    const visit = (node: TS.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name && isPart(node.name.text))
        components.set(node, node);
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        isPart(node.name.text) &&
        node.initializer
      ) {
        const fn = componentFunction(node.initializer);
        if (fn) components.set(node, fn);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  const drawing = new Set<TS.Node>();
  const kit: Kit = { components, drawing, files, lineHeights };
  const drawn = new Map(
    [...components].map(([decl, fn]) => [decl, elementsIn(fn)]),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const [decl, elements] of drawn) {
      if (drawing.has(decl)) continue;
      const draws = elements.some((el) => {
        const opening = openingOf(el);
        const tag = tagOf(opening, kit);
        return (
          (tag.part !== undefined && drawing.has(tag.part)) ||
          interactive(tag.origin, attributesOf(opening).attrs, kit)
        );
      });
      if (draws) {
        drawing.add(decl);
        grew = true;
      }
    }
  }
  return kit;
}

/** Every touchable the kit draws, with what keeps it from the 44pt floor or from a spoken name. */
export function scanKitTouchables(
  sources: readonly KitSource[],
  options: { readonly lineHeights: Readonly<Record<number, number>> },
): KitTouchable[] {
  const kit = buildKit(sources, options.lineHeights);
  const found: KitTouchable[] = [];
  const seenKeys = new Map<string, number>();
  const push = (
    node: TS.Node,
    file: TS.SourceFile,
    name: string,
    label: string,
    floor: readonly string[],
    spoken: readonly string[],
  ) => {
    const base = `${name} > ${componentOf(node)} > ${label}`;
    const count = (seenKeys.get(base) ?? 0) + 1;
    seenKeys.set(base, count);
    found.push({
      floor,
      key: count === 1 ? base : `${base} #${count}`,
      line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
      spoken,
    });
  };
  for (const [name, file] of kit.files) {
    const visit = (node: TS.Node): void => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = openingOf(node);
        const tag = tagOf(opening, kit);
        const { attrs, spread } = attributesOf(opening);
        const composite = tag.part !== undefined && kit.drawing.has(tag.part);
        if (!composite && interactive(tag.origin, attrs, kit)) {
          const touch: Touch = {
            attrs,
            children: ts.isJsxElement(node) ? node.children : [],
            opening,
            spread,
            tag,
          };
          push(
            opening,
            file,
            name,
            tag.full,
            floorProblems(touch, kit),
            spokenProblems(touch, kit),
          );
        } else if (composite && attrs.has("style")) {
          // A kit part's 44pt floor is checked where it is drawn, with its own style only.
          const styles = flattenStyle(
            attributeValue(attrs.get("style"), kit, BASE_ENV) ?? NIL,
          );
          const keys = SIZE_KEYS.filter((key) =>
            styles.some((s) => sizeIn(s, key) !== "absent"),
          );
          if (keys.length > 0)
            push(
              opening,
              file,
              name,
              `${tag.full} (style)`,
              [
                `passes a style that sets ${keys.join(", ")}, so the 44pt floor of ${tag.full} is not proven`,
              ],
              [],
            );
        }
      } else if (
        ts.isCallExpression(node) &&
        /(?:^|\.)createElement$/.test(node.expression.getText()) &&
        node.arguments[0]
      ) {
        const origin = ts.isStringLiteral(node.arguments[0])
          ? { name: node.arguments[0].text }
          : originOf(node.arguments[0]);
        if (touchableKind(origin))
          push(
            node,
            file,
            name,
            `createElement(${origin.name})`,
            [
              "drawn with createElement, which the scan cannot read: draw it as JSX",
            ],
            [],
          );
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/** The kit's exported parts that the props table must list: components (PascalCase) and hooks (use*). */
export function exportedKitParts(sources: readonly KitSource[]): string[] {
  const names = new Set<string>();
  for (const file of parse(sources).values()) {
    const declared = new Set<string>();
    for (const statement of file.statements) {
      const exported =
        ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const here: (string | undefined)[] =
        ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)
          ? [statement.name?.text]
          : ts.isVariableStatement(statement)
            ? statement.declarationList.declarations.map((d) =>
                ts.isIdentifier(d.name) &&
                d.initializer &&
                componentFunction(d.initializer)
                  ? d.name.text
                  : undefined,
              )
            : [];
      for (const name of here) {
        if (!name) continue;
        declared.add(name);
        if (exported) names.add(name);
      }
    }
    // `export { GuideLocal }`: a part declared above and exported by name.
    for (const statement of file.statements) {
      if (
        ts.isExportDeclaration(statement) &&
        !statement.moduleSpecifier &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      ) {
        for (const element of statement.exportClause.elements)
          if (declared.has((element.propertyName ?? element.name).text))
            names.add(element.name.text);
      }
    }
  }
  return [...names].filter((n) => isPart(n) || /^use[A-Z]/.test(n)).sort();
}
