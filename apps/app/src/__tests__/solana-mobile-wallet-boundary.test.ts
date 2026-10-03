import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { base58Decode } from "@mobile/test-support/base58Reference";

/*
 * Import boundary for the Android-only Mobile Wallet Adapter (#2996, contract
 * v0 §10). The package calls TurboModuleRegistry.getEnforcing when evaluated,
 * so iOS and web must never resolve it, and only mobileWallet.android.ts may
 * load it, lazily.
 */

const PACKAGE = "@solana-mobile/mobile-wallet-adapter-protocol";
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const solanaDir = path.join(mobileRoot, "src/solana");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "test-support") {
        continue;
      }
      out.push(...listSourceFiles(full));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

const appSourceFiles = [
  ...listSourceFiles(path.join(mobileRoot, "src")),
  ...listSourceFiles(path.join(mobileRoot, "app")),
];

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const SPECIFIER =
  /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;

function specifiersOf(source: string): string[] {
  const out: string[] = [];
  for (const match of stripComments(source).matchAll(SPECIFIER)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (specifier) out.push(specifier);
  }
  return out;
}

/** Metro-style resolution: platform file first, then the plain file. */
function resolveLocal(
  fromFile: string,
  specifier: string,
  platform: "ios" | "web",
): string | null {
  let base: string;
  if (specifier.startsWith("@mobile/")) {
    base = path.join(mobileRoot, "src", specifier.slice("@mobile/".length));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }
  const platformExts =
    platform === "ios" ? [".ios", ".native", ""] : [".web", ""];
  for (const platformExt of platformExts) {
    for (const ext of [".ts", ".tsx", ".js"]) {
      const candidate = `${base}${platformExt}${ext}`;
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  for (const ext of [".ts", ".tsx"]) {
    const candidate = path.join(base, `index${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Every app file and bare package reachable from the entries on one platform. */
function moduleGraph(entries: readonly string[], platform: "ios" | "web") {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of specifiersOf(fs.readFileSync(file, "utf8"))) {
      const local = resolveLocal(file, specifier, platform);
      if (local) {
        queue.push(local);
      } else if (
        !specifier.startsWith(".") &&
        !specifier.startsWith("@mobile/")
      ) {
        packages.add(specifier);
      }
    }
  }
  return { files: [...files], packages: [...packages] };
}

const WEB_AND_IOS_ENTRIES = [
  "src/solana/mobileWallet.ts",
  "src/solana/mobileWallet.web.ts",
  "src/solana/mobileWallet.ios.ts",
  "src/solana/mobileWallet.tokenStore.ts",
];

/** The real entry set of the expo-router build: every route file in app/. */
const ROUTE_ENTRIES = listSourceFiles(path.join(mobileRoot, "app"));

/** `@scope/name/deep` -> `@scope/name`; `name/deep` -> `name`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * A third-party wrapper (a wallet-adapter package, say) pulls the MWA
 * package in without naming it in app code; its manifest still declares it.
 */
function declaresMwaDependency(name: string): boolean {
  for (const root of [
    path.join(mobileRoot, "node_modules"),
    path.join(mobileRoot, "../../node_modules"),
  ]) {
    const manifest = path.join(root, name, "package.json");
    if (!fs.existsSync(manifest)) continue;
    const pkg = JSON.parse(fs.readFileSync(manifest, "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
    return [
      pkg.dependencies,
      pkg.peerDependencies,
      pkg.optionalDependencies,
    ].some((deps) => deps !== undefined && PACKAGE in deps);
  }
  return false;
}

function assertGraphClean(
  entries: readonly string[],
  platform: "ios" | "web",
  label: string,
) {
  const graph = moduleGraph(entries, platform);
  expect(graph.files.length, label).toBeGreaterThan(0);
  expect(
    graph.packages.filter((name) => name.startsWith(PACKAGE)),
    `${label} on ${platform}`,
  ).toEqual([]);
  expect(
    graph.files
      .filter((file) => /\.android\.tsx?$/.test(file))
      .map((file) => path.relative(mobileRoot, file)),
    `${label} on ${platform}`,
  ).toEqual([]);
  expect(
    graph.files
      .filter((file) =>
        fs.readFileSync(file, "utf8").includes("SolanaMobileWalletAdapter"),
      )
      .map((file) => path.relative(mobileRoot, file)),
    `${label} on ${platform}`,
  ).toEqual([]);
  expect(
    [...new Set(graph.packages.map(packageNameOf))].filter(
      declaresMwaDependency,
    ),
    `${label} on ${platform}: packages that depend on ${PACKAGE}`,
  ).toEqual([]);
}

function assertStaticGraphClean(platform: "ios" | "web") {
  for (const entry of WEB_AND_IOS_ENTRIES) {
    assertGraphClean([path.join(mobileRoot, entry)], platform, entry);
  }
}

describe("MWA dependency pin and native linking", () => {
  it("pins the package at exactly 2.3.0 (contract §10)", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.[PACKAGE]).toBe("2.3.0");
    const lock = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "../../package-lock.json"), "utf8"),
    ) as { packages: Record<string, { version?: string }> };
    expect(lock.packages[`node_modules/${PACKAGE}`]?.version).toBe("2.3.0");
  });

  it("keeps the package off iOS autolinking", () => {
    const pkg = JSON.parse(read("package.json")) as {
      expo?: { autolinking?: { ios?: { exclude?: string[] } } };
    };
    expect(pkg.expo?.autolinking?.ios?.exclude).toContain(PACKAGE);
  });

  it("aliases the package (root and /encoding) to a throwing stub in both vitest configs", () => {
    for (const config of ["vitest.config.ts", "vitest.render.config.ts"]) {
      const source = read(config);
      expect(source, config).toContain(
        "/^@solana-mobile\\/mobile-wallet-adapter-protocol(\\/.*)?$/",
      );
      expect(source, config).toContain("solanaMobileWalletAdapterStub.ts");
    }
    expect(read("src/test-support/solanaMobileWalletAdapterStub.ts")).toMatch(
      /^throw new Error\(/m,
    );
  });

  it("serves the identity icon the wallet resolves against identity.uri (§10.1)", () => {
    expect(
      fs.existsSync(path.join(mobileRoot, "public/android-chrome-192x192.png")),
    ).toBe(true);
  });
});

describe("MWA import boundary: iOS and web never resolve the package", () => {
  it("only mobileWallet.android.ts references the package, and only by dynamic import()", () => {
    const referencing = appSourceFiles.filter((file) =>
      stripComments(fs.readFileSync(file, "utf8")).includes(PACKAGE),
    );
    expect(referencing.map((file) => path.relative(mobileRoot, file))).toEqual([
      "src/solana/mobileWallet.android.ts",
    ]);
    const android = stripComments(read("src/solana/mobileWallet.android.ts"));
    expect(android).not.toMatch(
      /from\s*["']@solana-mobile\/mobile-wallet-adapter-protocol/,
    );
    expect(android).not.toMatch(
      /require\(\s*["']@solana-mobile\/mobile-wallet-adapter-protocol/,
    );
    expect(android).toMatch(
      /import\(\s*["']@solana-mobile\/mobile-wallet-adapter-protocol["']\s*\)/,
    );
    expect(android).toMatch(
      /import\(\s*["']@solana-mobile\/mobile-wallet-adapter-protocol\/encoding["']\s*\)/,
    );
  });

  it("no file imports the Android client by its platform path", () => {
    const offenders = appSourceFiles.filter((file) =>
      specifiersOf(fs.readFileSync(file, "utf8")).some((specifier) =>
        /mobileWallet\.android(\.ts)?$/.test(specifier),
      ),
    );
    expect(offenders.map((file) => path.relative(mobileRoot, file))).toEqual(
      [],
    );
  });

  it("the facade TypeScript resolves is the web client", () => {
    const facade = stripComments(read("src/solana/mobileWallet.ts"));
    expect(facade).toContain('"./mobileWallet.web"');
  });

  it.each(["ios", "web"] as const)(
    "the %s module graph of the wallet family has no MWA package or Android file",
    (platform) => {
      assertStaticGraphClean(platform);
    },
  );

  it.each(["ios", "web"] as const)(
    "the %s module graph of every app route has no MWA package, Android file, or package that depends on it",
    (platform) => {
      assertGraphClean(ROUTE_ENTRIES, platform, "app/ routes");
      // The walk really covers the Solana withdraw lane it guards.
      expect(
        moduleGraph(ROUTE_ENTRIES, platform).files.map((file) =>
          path.relative(mobileRoot, file),
        ),
      ).toEqual(
        expect.arrayContaining([
          "src/screens/CustomerMoneyActionScreen.tsx",
          "src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx",
          `src/solana/mobileWallet.${platform}.ts`,
        ]),
      );
    },
  );

  // A dist/ left by an earlier export proves nothing about this tree, so the
  // built bundle is read only when WEB_EXPORT_DIR names a fresh one, and a
  // missing bundle then fails. `test:full` exports first, then re-runs this
  // file with WEB_EXPORT_DIR set; the route-graph walk above covers every run.
  it.runIf(Boolean(process.env.WEB_EXPORT_DIR))(
    "the export:web bundle in WEB_EXPORT_DIR has no SolanaMobileWalletAdapter",
    () => {
      const bundleDir = path.join(
        process.env.WEB_EXPORT_DIR as string,
        "_expo/static/js/web",
      );
      const bundles = fs.existsSync(bundleDir)
        ? fs
            .readdirSync(bundleDir)
            .filter((name) => name.endsWith(".js"))
            .map((name) => path.join(bundleDir, name))
        : [];
      expect(
        bundles.length,
        `no export:web bundle in ${bundleDir}; run export:web first`,
      ).toBeGreaterThan(0);
      for (const bundle of bundles) {
        const source = fs.readFileSync(bundle, "utf8");
        expect(source, bundle).not.toContain("SolanaMobileWalletAdapter");
        expect(source, bundle).not.toContain("mobile-wallet-adapter-protocol");
      }
    },
  );
});

describe("§10.7 lint: the wallet object is never kept, logged or serialized", () => {
  const moduleFiles = fs
    .readdirSync(solanaDir)
    .filter(
      (name) => /^mobileWallet.*\.ts$/.test(name) && !name.includes(".test."),
    );

  it("covers the whole module family", () => {
    expect(moduleFiles.sort()).toEqual([
      "mobileWallet.android.ts",
      "mobileWallet.errors.ts",
      "mobileWallet.handBack.ts",
      "mobileWallet.ios.ts",
      "mobileWallet.nativeFactory.ts",
      "mobileWallet.tokenStore.ts",
      "mobileWallet.ts",
      "mobileWallet.types.ts",
      "mobileWallet.unsupported.ts",
      "mobileWallet.web.ts",
    ]);
  });

  it.each(
    fs
      .readdirSync(solanaDir)
      .filter(
        (name) => /^mobileWallet.*\.ts$/.test(name) && !name.includes(".test."),
      ),
  )("%s has no logging, React state or wallet retention", (name) => {
    const source = stripComments(
      fs.readFileSync(path.join(solanaDir, name), "utf8"),
    );
    expect(source).not.toMatch(/\bconsole\./);
    expect(source).not.toMatch(
      /\b(useState|useRef|useContext|createContext)\b/,
    );
    expect(source).not.toMatch(/\b(let|var|const)\s+wallet\b/);
    expect(source).not.toMatch(/\bwallet\s*=[^=>]/);
    expect(source).not.toMatch(/\.\.\.\s*wallet\b/);
    expect(source).not.toMatch(/\breturn\s+wallet\b/);
    expect(source).not.toMatch(/JSON\.stringify\(\s*wallet\b/);
  });

  it("the session code never serializes anything", () => {
    const factory = stripComments(
      read("src/solana/mobileWallet.nativeFactory.ts"),
    );
    expect(factory).not.toContain("JSON.stringify");
    expect(factory).not.toMatch(/captureHandledException|posthog/i);
  });
});

describe("MWA /encoding helpers reproduce the contract §4.6 strings", () => {
  // Node's own loader, so the vitest stub alias does not apply here.
  const encoding = createRequire(import.meta.url)(`${PACKAGE}/encoding`) as {
    base64ToBase58(value: string): string;
    base58FromUint8Array(bytes: Uint8Array): string;
    base64ToUint8Array(value: string): Uint8Array;
    base64FromUint8Array(bytes: Uint8Array): string;
  };
  const signerB58 = "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4";
  const signature = Buffer.from(
    "d3956b1a12bf7219756157f7e32aea85bd2af06eeb825488bee7e3fed442872ec05bc374d28a46cbea4728a9884e39677e82bd7151159e8af16b116313ee430c",
    "hex",
  );

  it("base64ToBase58 turns the wallet address into the signer base58", () => {
    const addressB64 = Buffer.from(base58Decode(signerB58)).toString("base64");
    expect(encoding.base64ToBase58(addressB64)).toBe(signerB58);
  });

  it("base58FromUint8Array encodes the 64-byte signature as the contract base58", () => {
    expect(encoding.base58FromUint8Array(new Uint8Array(signature))).toBe(
      "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru",
    );
  });

  it("base64 helpers are standard padded base64, byte for byte", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253]);
    const b64 = Buffer.from(bytes).toString("base64");
    expect(encoding.base64FromUint8Array(bytes)).toBe(b64);
    expect([...encoding.base64ToUint8Array(b64)]).toEqual([...bytes]);
  });
});
