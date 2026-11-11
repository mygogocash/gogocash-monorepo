import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type * as TS from "@typescript/old";

/**
 * RN-web overlap tap guard (#5923 / #5928, #5938).
 *
 * react-native-web renders every View as `position: relative; z-index: 0`.
 * When a child hangs into a later sibling with a negative margin, that later
 * sibling paints over the hang and steals taps unless:
 *   - the covering sibling has `pointerEvents: "none"`, or
 *   - the hanging control's own row sits at `zIndex` ≥ 1.
 *
 * happy-dom has no real stacking, so this is a TypeScript source scan — the
 * same class of tripwire as the admin address-bar and API secret-compare
 * sweeps. It fails on the pre-#5928 spacer and the pre-#5938 eye-row shapes.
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
    "rnWebOverlapTapGuard needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins",
  );
}

const PRESSABLE_TAG = /^(?:\w*Pressable|Touchable\w*)$/;

export type OverlapTapHit = {
  readonly line: number;
  readonly kind: "spacer-cover" | "pressable-hang";
  readonly detail: string;
};

type StyleNums = {
  readonly margin?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
  readonly marginVertical?: number;
  readonly height?: number;
  readonly zIndex?: number;
  readonly pointerEvents?: string;
  readonly position?: string;
};

type JsxEl = {
  readonly open: TS.JsxOpeningLikeElement;
  readonly tag: string;
  readonly style: StyleNums;
  readonly line: number;
  readonly children: JsxEl[];
};

function lineOf(node: TS.Node, sourceFile: TS.SourceFile): number {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}

function tagName(node: TS.JsxTagNameExpression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  return null;
}

function numericFrom(expr: TS.Expression): number | undefined {
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (
    ts.isPrefixUnaryExpression(expr) &&
    expr.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expr.operand)
  ) {
    return -Number(expr.operand.text);
  }
  if (
    ts.isParenthesizedExpression(expr) &&
    ts.isPrefixUnaryExpression(expr.expression) &&
    expr.expression.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expr.expression.operand)
  ) {
    return -Number(expr.expression.operand.text);
  }
  return undefined;
}

function stringFrom(expr: TS.Expression): string | undefined {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return undefined;
}

function readStyleObject(obj: TS.ObjectLiteralExpression): StyleNums {
  const out: {
    margin?: number;
    marginTop?: number;
    marginBottom?: number;
    marginVertical?: number;
    height?: number;
    zIndex?: number;
    pointerEvents?: string;
    position?: string;
  } = {};
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = ts.isIdentifier(prop.name)
      ? prop.name.text
      : ts.isStringLiteral(prop.name)
        ? prop.name.text
        : null;
    if (!key) continue;
    if (
      key === "margin" ||
      key === "marginTop" ||
      key === "marginBottom" ||
      key === "marginVertical" ||
      key === "height" ||
      key === "zIndex"
    ) {
      const n = numericFrom(prop.initializer);
      if (n !== undefined) out[key] = n;
      continue;
    }
    if (key === "pointerEvents" || key === "position") {
      const s = stringFrom(prop.initializer);
      if (s !== undefined) out[key] = s;
    }
  }
  return out;
}

function mergeStyles(...parts: StyleNums[]): StyleNums {
  return Object.assign({}, ...parts) as StyleNums;
}

/** StyleSheet.create({ name: { … } }) → name → nums. Same-file only. */
function collectStyleSheet(sourceFile: TS.SourceFile): Map<string, StyleNums> {
  const map = new Map<string, StyleNums>();
  const visit = (node: TS.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "StyleSheet" &&
      node.expression.name.text === "create" &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      for (const prop of node.arguments[0].properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          ts.isObjectLiteralExpression(prop.initializer)
        ) {
          map.set(prop.name.text, readStyleObject(prop.initializer));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return map;
}

function styleFromExpr(
  expr: TS.Expression,
  sheets: Map<string, StyleNums>,
): StyleNums {
  if (ts.isObjectLiteralExpression(expr)) return readStyleObject(expr);
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    /^(?:styles|s)$/.test(expr.expression.text) &&
    ts.isIdentifier(expr.name)
  ) {
    return sheets.get(expr.name.text) ?? {};
  }
  if (ts.isArrayLiteralExpression(expr)) {
    return mergeStyles(
      ...expr.elements
        .filter(ts.isExpression)
        .map((el) => styleFromExpr(el, sheets)),
    );
  }
  if (ts.isParenthesizedExpression(expr)) {
    return styleFromExpr(expr.expression, sheets);
  }
  return {};
}

function styleOfJsx(
  el: TS.JsxOpeningLikeElement,
  sheets: Map<string, StyleNums>,
): StyleNums {
  const parts: StyleNums[] = [];
  for (const attr of el.attributes.properties) {
    if (!ts.isJsxAttribute(attr) || !attr.initializer) continue;
    const name = ts.isIdentifier(attr.name) ? attr.name.text : null;
    if (
      name === "style" &&
      ts.isJsxExpression(attr.initializer) &&
      attr.initializer.expression
    ) {
      parts.push(styleFromExpr(attr.initializer.expression, sheets));
    }
    if (name === "pointerEvents") {
      if (ts.isStringLiteral(attr.initializer)) {
        parts.push({ pointerEvents: attr.initializer.text });
      } else if (
        ts.isJsxExpression(attr.initializer) &&
        attr.initializer.expression
      ) {
        const raw = stringFrom(attr.initializer.expression);
        if (raw) parts.push({ pointerEvents: raw });
      }
    }
  }
  return mergeStyles(...parts);
}

function hangBottom(style: StyleNums): number {
  const fromMargin =
    style.margin !== undefined && style.margin < 0 ? -style.margin : 0;
  const fromVertical =
    style.marginVertical !== undefined && style.marginVertical < 0
      ? -style.marginVertical
      : 0;
  const fromBottom =
    style.marginBottom !== undefined && style.marginBottom < 0
      ? -style.marginBottom
      : 0;
  return Math.max(fromMargin, fromVertical, fromBottom);
}

function zIndexOf(style: StyleNums): number {
  return style.zIndex ?? 0;
}

function letsTapsThrough(style: StyleNums): boolean {
  return style.pointerEvents === "none";
}

function isOutOfFlow(style: StyleNums): boolean {
  return style.position === "absolute" || style.position === "fixed";
}

function toJsxEl(
  node: TS.JsxElement | TS.JsxSelfClosingElement,
  sheets: Map<string, StyleNums>,
  sourceFile: TS.SourceFile,
): JsxEl {
  const open = ts.isJsxElement(node) ? node.openingElement : node;
  const tag = tagName(open.tagName) ?? "?";
  const children: JsxEl[] = [];
  if (ts.isJsxElement(node)) {
    for (const child of node.children) {
      if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
        children.push(toJsxEl(child, sheets, sourceFile));
      }
    }
  }
  return {
    open,
    tag,
    style: styleOfJsx(open, sheets),
    line: lineOf(open, sourceFile),
    children,
  };
}

/**
 * Top-level JSX trees under returns / expressions. Nested JSX is walked via
 * `children` so sibling order (and later-sibling cover) stays intact.
 */
function collectJsxTrees(
  sourceFile: TS.SourceFile,
  sheets: Map<string, StyleNums>,
): JsxEl[] {
  const roots: JsxEl[] = [];
  const visit = (node: TS.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const parent = node.parent;
      const nestedInJsx =
        !!parent &&
        (ts.isJsxElement(parent) ||
          ts.isJsxFragment(parent) ||
          (ts.isJsxExpression(parent) &&
            !!parent.parent &&
            (ts.isJsxElement(parent.parent) ||
              ts.isJsxFragment(parent.parent))));
      if (!nestedInJsx) {
        roots.push(toJsxEl(node, sheets, sourceFile));
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return roots;
}

/** Named function / const that returns one hanging pressable (GuideMoneyEye). */
function hangPressableComponents(
  sourceFile: TS.SourceFile,
  sheets: Map<string, StyleNums>,
): Map<string, { hang: number; selfZ: number }> {
  const out = new Map<string, { hang: number; selfZ: number }>();

  const consider = (name: string, body: TS.ConciseBody | TS.Block) => {
    const pressables: { hang: number; selfZ: number }[] = [];
    const visit = (node: TS.Node) => {
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const tag = tagName(node.tagName);
        if (tag && PRESSABLE_TAG.test(tag)) {
          const style = styleOfJsx(node, sheets);
          const hang = hangBottom(style);
          if (hang > 0) {
            pressables.push({ hang, selfZ: zIndexOf(style) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    if (pressables.length === 1) out.set(name, pressables[0]);
  };

  const visit = (node: TS.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      consider(node.name.text, node.body);
    }
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.length === 1
    ) {
      const decl = node.declarationList.declarations[0];
      if (
        ts.isIdentifier(decl.name) &&
        decl.initializer &&
        (ts.isArrowFunction(decl.initializer) ||
          ts.isFunctionExpression(decl.initializer))
      ) {
        consider(decl.name.text, decl.initializer.body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out;
}

function laterInFlowSiblings(siblings: JsxEl[], index: number): JsxEl[] {
  return siblings.slice(index + 1).filter((s) => !isOutOfFlow(s.style));
}

function spacerCoversHang(hang: number, sibling: JsxEl): boolean {
  if (letsTapsThrough(sibling.style)) return false;
  if (isOutOfFlow(sibling.style)) return false;
  const h = sibling.style.height;
  // Room-reserving spacer whose height matches the hang — the GuideTintTop
  // 96 spacer. A taller content row below is the pressable-hang rule's job,
  // not this one (height >= hang was flooding false positives).
  return h !== undefined && h === hang;
}

/**
 * Find RN-web overlap tap risks in one source string.
 * Exported so pre-#5928 / pre-#5938 mutants stay pinned in the suite.
 */
export function findRnWebOverlapTapRisks(
  source: string,
  fileName = "fixture.tsx",
): OverlapTapHit[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const sheets = collectStyleSheet(sourceFile);
  const hits: OverlapTapHit[] = [];
  const seen = new Set<string>();
  const push = (hit: OverlapTapHit) => {
    const key = `${hit.kind}:${hit.line}:${hit.detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };

  const trees = collectJsxTrees(sourceFile, sheets);
  const hangComponents = hangPressableComponents(sourceFile, sheets);

  const visit = (
    el: JsxEl,
    ancestors: { el: JsxEl; index: number; siblings: JsxEl[] }[],
  ) => {
    const frame = ancestors[ancestors.length - 1];
    // Roots from different returns/functions are not siblings — only a shared
    // JSX parent makes later-sibling cover real (file-level trees must not pair).
    const selfIndex = frame ? frame.index : 0;
    const selfSiblings = frame ? frame.siblings : [el];
    const hang = hangBottom(el.style);

    if (hang > 0) {
      for (const sib of laterInFlowSiblings(selfSiblings, selfIndex)) {
        if (spacerCoversHang(hang, sib)) {
          push({
            line: el.line,
            kind: "spacer-cover",
            detail: `hang ${hang} covered by later sibling height ${sib.style.height} without pointerEvents none`,
          });
        }
      }
      // Hang overflows the parent; parent's later sibling is the spacer
      // (GuideTintTop: hang inside the tint band, spacer after the band).
      if (frame) {
        const grand = ancestors[ancestors.length - 2];
        // A root parent has no JSX siblings — do not pair unrelated file trees.
        const parentSiblings = grand ? grand.siblings : [frame.el];
        const parentIndex = grand ? parentSiblings.indexOf(frame.el) : 0;
        if (parentIndex >= 0) {
          for (const sib of laterInFlowSiblings(parentSiblings, parentIndex)) {
            if (spacerCoversHang(hang, sib)) {
              push({
                line: el.line,
                kind: "spacer-cover",
                detail: `hang ${hang} overflows parent into later sibling height ${sib.style.height} without pointerEvents none`,
              });
            }
          }
        }
      }
    }

    const fromTag = PRESSABLE_TAG.test(el.tag) ? hangBottom(el.style) : 0;
    const fromComp = hangComponents.get(el.tag);
    const pressableHang =
      fromTag > 0 ? fromTag : fromComp && fromComp.selfZ < 1 ? fromComp.hang : 0;
    const selfZ = PRESSABLE_TAG.test(el.tag)
      ? zIndexOf(el.style)
      : Math.max(zIndexOf(el.style), fromComp?.selfZ ?? 0);

    if (pressableHang > 0 && selfZ < 1) {
      // Same parent: a later in-flow sibling can paint over a horizontal hang
      // (checkbox -11 into the consent copy).
      const sameParentCover = laterInFlowSiblings(selfSiblings, selfIndex).some(
        (s) => !letsTapsThrough(s.style),
      );
      // Parent row: a later sibling of the row paints over a vertical hang
      // (eye -6 into the amount row) unless the row is lifted with zIndex ≥ 1.
      let rowCover = false;
      if (frame && zIndexOf(frame.el.style) < 1) {
        const grand = ancestors[ancestors.length - 2];
        const rowSiblings = grand ? grand.siblings : [frame.el];
        const rowIndex = grand ? rowSiblings.indexOf(frame.el) : 0;
        if (rowIndex >= 0) {
          rowCover = laterInFlowSiblings(rowSiblings, rowIndex).some(
            (s) => !letsTapsThrough(s.style),
          );
        }
      }
      if (sameParentCover || rowCover) {
        push({
          line: el.line,
          kind: "pressable-hang",
          detail: `pressable hang ${pressableHang} into later sibling without row zIndex≥1 or pointerEvents none`,
        });
      }
    }

    el.children.forEach((child, i) => {
      visit(child, [...ancestors, { el, index: i, siblings: el.children }]);
    });
  };

  for (const root of trees) {
    visit(root, []);
  }

  return hits.sort((a, b) => a.line - b.line || a.kind.localeCompare(b.kind));
}
