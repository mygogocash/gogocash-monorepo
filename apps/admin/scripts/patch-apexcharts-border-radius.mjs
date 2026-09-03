/**
 * ApexCharts exposes `borderRadiusWhenStacked: "all"`, but its published
 * runtime bundles still render middle stack segments square. Patch every
 * browser/server entry point after install so the configured behavior is
 * consistent. The transformation is intentionally version-sensitive and
 * fails the install when a future bundle shape is no longer recognized.
 *
 * Supports ApexCharts 6.9.x minified/readable layouts (variable names drift
 * between minors — keep markers version-aware).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.join(__dirname, "..");
const repoRoot = path.resolve(adminRoot, "..", "..");
const apexRoot = [
  path.join(adminRoot, "node_modules", "apexcharts"),
  path.join(repoRoot, "node_modules", "apexcharts"),
].find((candidate) => fs.existsSync(candidate));

if (!apexRoot) {
  console.warn("[patch-apexcharts] apexcharts not installed, skip");
  process.exit(0);
}

const apexPkgPath = path.join(apexRoot, "package.json");
if (fs.existsSync(apexPkgPath)) {
  try {
    const apexPkg = JSON.parse(fs.readFileSync(apexPkgPath, "utf8"));
    const major = parseInt(apexPkg.version, 10);
    if (major >= 7) {
      console.log(
        `[patch-apexcharts] ApexCharts v${apexPkg.version} handles stacked border radius natively; skip patch`,
      );
      process.exit(0);
    }
  } catch {
    // If package.json cannot be read, fall through to layout detection
  }
}

const READABLE_MARKER =
  'const radiusWhenStackedAll = w.config.plotOptions.bar.borderRadiusWhenStacked === "all";';
const READABLE_MARKER_W2 =
  'const radiusWhenStackedAll = w2.config.plotOptions.bar.borderRadiusWhenStacked === "all";';
const MINIFIED_MARKER_S =
  'B="all"===s.config.plotOptions.bar.borderRadiusWhenStacked,C=B?"both":"none"';
const MINIFIED_MARKER_I =
  'B="all"===i.config.plotOptions.bar.borderRadiusWhenStacked,C=B?"both":"none"';

function replaceFunction(source, startNeedle, endNeedle, transform) {
  const start = source.indexOf(startNeedle);
  if (start < 0) return null;

  const end = source.indexOf(endNeedle, start);
  if (end < 0) return null;

  const functionEnd = end + endNeedle.length;
  const before = source.slice(0, start);
  const body = source.slice(start, functionEnd);
  const after = source.slice(functionEnd);
  return `${before}${transform(body)}${after}`;
}

function patchReadableBundle(relativePath) {
  const bundlePath = path.join(apexRoot, relativePath);
  if (!fs.existsSync(bundlePath)) return;

  const source = fs.readFileSync(bundlePath, "utf8");
  if (source.includes(READABLE_MARKER) || source.includes(READABLE_MARKER_W2)) {
    return;
  }

  // 6.9+ uses `w2`; older readable builds used `w`.
  const usesW2 = source.includes("const w2 = this.w;");
  const wBind = usesW2 ? "w2" : "w";
  const marker = usesW2 ? READABLE_MARKER_W2 : READABLE_MARKER;

  const patched = replaceFunction(
    source,
    "createBorderRadiusArr(series) {",
    "barBackground(",
    (body) => {
      let next = body.replace(
        `const ${wBind} = this.w;`,
        `const ${wBind} = this.w;\n      ${marker}\n      const midStackRadius = radiusWhenStackedAll ? "both" : "none";`,
      );
      next = next.replace(
        /output\[([^\]]+)\]\[([^\]]+)\] = "none";/g,
        "output[$1][$2] = midStackRadius;",
      );
      return next;
    },
  );

  if (
    !patched ||
    !patched.includes(marker) ||
    !patched.includes("= midStackRadius;")
  ) {
    throw new Error(
      `[patch-apexcharts] ${relativePath}: unsupported readable bundle layout`,
    );
  }

  fs.writeFileSync(bundlePath, patched);
  console.log(`[patch-apexcharts] patched ${relativePath}`);
}

function patchMinifiedBundle(relativePath) {
  const bundlePath = path.join(apexRoot, relativePath);
  if (!fs.existsSync(bundlePath)) return;

  const source = fs.readFileSync(bundlePath, "utf8");
  if (
    source.includes(MINIFIED_MARKER_S) ||
    source.includes(MINIFIED_MARKER_I)
  ) {
    return;
  }

  // 6.8: const s=this.w,i=...
  // 6.9: var e;const i=this.w,s=...
  const is69 = source.includes(
    "createBorderRadiusArr(t){var e;const i=this.w,",
  );

  const patched = is69
    ? replaceFunction(
        source,
        "createBorderRadiusArr(t){",
        "}barBackground({",
        (body) => {
          let next = body.replace(
            "var e;const i=this.w,",
            `var e;const i=this.w,${MINIFIED_MARKER_I},`,
          );
          const initializationEnd = next.indexOf("if(s)return n;");
          if (initializationEnd < 0) return next;

          const prefix = next.slice(0, initializationEnd);
          const assignments = next
            .slice(initializationEnd)
            .replaceAll(':"none"', ":C");
          return `${prefix}${assignments}`;
        },
      )
    : replaceFunction(
        source,
        "createBorderRadiusArr(t){",
        "return r}",
        (body) => {
          let next = body.replace(
            "const s=this.w,i=",
            `const s=this.w,${MINIFIED_MARKER_S},i=`,
          );
          const initializationEnd = next.indexOf("if(i)return r;");
          if (initializationEnd < 0) return next;

          const prefix = next.slice(0, initializationEnd);
          const assignments = next
            .slice(initializationEnd)
            .replaceAll(':"none"', ":C");
          return `${prefix}${assignments}`;
        },
      );

  const expectedMarker = is69 ? MINIFIED_MARKER_I : MINIFIED_MARKER_S;
  if (
    !patched ||
    !patched.includes(expectedMarker) ||
    !patched.includes(":C")
  ) {
    throw new Error(
      `[patch-apexcharts] ${relativePath}: unsupported minified bundle layout`,
    );
  }

  fs.writeFileSync(bundlePath, patched);
  console.log(`[patch-apexcharts] patched ${relativePath}`);
}

patchMinifiedBundle(path.join("dist", "apexcharts.common.js"));
patchReadableBundle(path.join("dist", "apexcharts.esm.js"));
patchMinifiedBundle(path.join("dist", "apexcharts.min.js"));
patchReadableBundle(path.join("dist", "apexcharts.js"));
