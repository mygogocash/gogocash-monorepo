import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The Firebase JS SDK must not be statically reachable from any expo-router
// route on web. Routes are not split on web, so every route file lands in the
// single entry chunk that /login downloads; one static import edge from any of
// them pulls the whole SDK in. Every Firebase auth call loads its module with
// `import()` instead, which Metro splits into a separate chunk.
//
// This walks the static (non-type) import graph the way Metro resolves it for
// web: `@mobile/*` -> src/*, `.web.*` files before the generic ones.

const appRoot = path.resolve(__dirname, "../..");
const srcRoot = path.join(appRoot, "src");
const routesRoot = path.join(appRoot, "app");

const EXTENSIONS = [".web.tsx", ".web.ts", ".tsx", ".ts", ".web.js", ".js"];

// Modules that import the Firebase JS SDK directly.
const FIREBASE_SDK_MODULES = [
  "src/auth/firebaseClient.ts",
  "src/auth/firebasePhoneAuth.ts",
  "src/auth/emailPasswordAuth.ts",
  "src/auth/firebaseSocialAuth.ts",
  "src/auth/firebaseSocialLinkAuth.ts",
].map((relative) => path.join(appRoot, relative));

function listRouteFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      listRouteFiles(fullPath, files);
    } else if (/\.(tsx?|jsx?)$/.test(entry)) {
      files.push(fullPath);
    }
  }
  return files;
}

function resolveFile(base: string): string | null {
  if (existsSync(base) && statSync(base).isFile()) {
    return base;
  }
  for (const extension of EXTENSIONS) {
    if (existsSync(base + extension)) {
      return base + extension;
    }
  }
  for (const extension of EXTENSIONS) {
    const index = path.join(base, `index${extension}`);
    if (existsSync(index)) {
      return index;
    }
  }
  return null;
}

function resolveSpecifier(specifier: string, importer: string): string | null {
  if (specifier.startsWith("@mobile/")) {
    return resolveFile(path.join(srcRoot, specifier.slice("@mobile/".length)));
  }
  if (specifier.startsWith(".")) {
    return resolveFile(path.resolve(path.dirname(importer), specifier));
  }
  return null;
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Static value imports, re-exports and `require()` calls (Metro bundles all three). */
function staticSpecifiers(code: string): string[] {
  const source = stripComments(code);
  const specifiers: string[] = [];
  const importFrom =
    /^\s*(import|export)\s+(?!type\s)([^'";]*?)\s*from\s+["']([^"']+)["']/gm;
  for (const match of source.matchAll(importFrom)) {
    specifiers.push(match[3]);
  }
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) {
    specifiers.push(match[1]);
  }
  for (const match of source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function findStaticFirebaseEdges(): {
  chains: string[][];
  visited: number;
  packageImports: string[];
} {
  const parents = new Map<string, string | null>();
  const queue: string[] = [];
  for (const route of listRouteFiles(routesRoot)) {
    parents.set(route, null);
    queue.push(route);
  }
  const packageImports: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (!/\.(tsx?|jsx?)$/.test(file)) {
      continue;
    }
    for (const specifier of staticSpecifiers(readFileSync(file, "utf8"))) {
      if (specifier === "firebase" || specifier.startsWith("firebase/")) {
        packageImports.push(`${path.relative(appRoot, file)} -> ${specifier}`);
        continue;
      }
      const resolved = resolveSpecifier(specifier, file);
      if (resolved && !parents.has(resolved)) {
        parents.set(resolved, file);
        queue.push(resolved);
      }
    }
  }

  const chains = FIREBASE_SDK_MODULES.filter((module) => parents.has(module)).map(
    (module) => {
      const chain: string[] = [];
      let cursor: string | null | undefined = module;
      while (cursor) {
        chain.unshift(path.relative(appRoot, cursor));
        cursor = parents.get(cursor);
      }
      return chain;
    },
  );
  return { chains, packageImports, visited: parents.size };
}

describe("web entry keeps the Firebase JS SDK lazy", () => {
  const { chains, packageImports, visited } = findStaticFirebaseEdges();

  it("walks the route graph (guards the walker itself)", () => {
    expect(visited).toBeGreaterThan(500);
    expect(
      staticSpecifiers(
        'import {\n  a,\n  b,\n} from "@mobile/x";\nimport type { T } from "@mobile/y";\nexport { c } from "./z";\nconst m = require("./w");\n',
      ),
    ).toEqual(["@mobile/x", "./z", "./w"]);
  });

  it("has no static route path to a module that imports the Firebase SDK", () => {
    expect(chains.map((chain) => chain.join(" -> "))).toEqual([]);
  });

  it("has no static import of the firebase package on that path", () => {
    expect(packageImports).toEqual([]);
  });
});

// Expo's web serializer moves any module shared by two async chunks into
// `__common.js`, which index.html loads eagerly with the entry. So the SDK must
// sit behind exactly one `import()` target: firebaseAuthModules, reached only
// through loadFirebaseAuth.ts.
describe("Firebase SDK modules load through one async boundary", () => {
  const sdkModuleNames = FIREBASE_SDK_MODULES.map((file) => path.basename(file, ".ts"));
  const directImport = new RegExp(
    // `typeof import("…")` is a type, not a chunk boundary.
    String.raw`(?<!typeof\s)import\(\s*["'](?:@mobile/auth/|\./)(${sdkModuleNames.join("|")})["']`,
  );

  function listSourceFiles(dir: string, files: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      const fullPath = path.join(dir, entry);
      if (statSync(fullPath).isDirectory()) {
        if (entry !== "__tests__" && entry !== "test-support") listSourceFiles(fullPath, files);
      } else if (/\.(tsx?)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
        files.push(fullPath);
      }
    }
    return files;
  }

  it("has no direct import() of an SDK module outside the shared loader", () => {
    const offenders = [...listSourceFiles(srcRoot), ...listRouteFiles(routesRoot)]
      .filter((file) => directImport.test(stripComments(readFileSync(file, "utf8"))))
      .map((file) => path.relative(appRoot, file));
    expect(offenders).toEqual([]);
  });

  it("loads the shared module from one place", () => {
    const loader = readFileSync(path.join(srcRoot, "auth/loadFirebaseAuth.ts"), "utf8");
    expect(loader).toContain('import("@mobile/auth/firebaseAuthModules")');
    const hub = readFileSync(path.join(srcRoot, "auth/firebaseAuthModules.ts"), "utf8");
    for (const name of sdkModuleNames) {
      expect(hub).toContain(`from "@mobile/auth/${name}"`);
    }
  });

  it("keeps nativePhoneAuth (its own async chunk) off the SDK modules", () => {
    const native = readFileSync(path.join(srcRoot, "auth/nativePhoneAuth.ts"), "utf8");
    const specifiers = staticSpecifiers(native);
    for (const name of sdkModuleNames) {
      expect(specifiers).not.toContain(`@mobile/auth/${name}`);
    }
  });
});
