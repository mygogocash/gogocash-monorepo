// Deploy readiness & Wrangler bundle dry-run verification (#6448, W.3).
//
// Checked-in `wrangler.jsonc` intentionally ships placeholder `.invalid` proxy
// hosts, `workers_dev: false`, `preview_urls: false`, and zero routes/secrets
// so W.2 parity tests pass without touching Cloudflare. Before any staging or
// preview deploy, W.3 verifies two invariants:
// 1. Checked-in `wrangler.jsonc` keeps all baseline safety guards intact.
// 2. Concrete deploy target hosts (`FIREBASE_HELPER_HOST` / `SHARE_API_HOST`,
//    or `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` / `EXPO_PUBLIC_API_URL`) are valid
//    non-placeholder hostnames, and `wrangler deploy --dry-run` bundles
//    `dist/worker.js` cleanly (using a temporary fixture assets directory if
//    `apps/app/dist` is not built yet).

import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MAX_WORKER_BUNDLE_BYTES = 131_072;

export interface WranglerAssetsConfig {
  directory: string;
  binding: string;
  run_worker_first: boolean;
  not_found_handling: string;
}

export interface WranglerVarsConfig {
  FIREBASE_HELPER_HOST: string;
  SHARE_API_HOST: string;
}

export interface WranglerConfig {
  name: string;
  main: string;
  compatibility_date: string;
  workers_dev: boolean;
  preview_urls: boolean;
  assets: WranglerAssetsConfig;
  vars: WranglerVarsConfig;
  [key: string]: unknown;
}

export interface DeployProxyVars {
  FIREBASE_HELPER_HOST: string;
  SHARE_API_HOST: string;
}

export interface WranglerExecInput {
  wranglerBin: string;
  configPath: string;
  outDir: string;
  cwd: string;
}

export interface WranglerExecOutput {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface DeployCheckOptions {
  packageDir?: string;
  wranglerConfigPath?: string;
  mainPath?: string;
  env?: Record<string, string | undefined>;
  bundleOnly?: boolean;
  useExistingAssets?: boolean;
  wranglerBin?: string;
  execWrangler?: (input: WranglerExecInput) => WranglerExecOutput;
}

export interface DeployCheckResult {
  packageDir: string;
  wranglerConfigPath: string;
  mainPath: string;
  usedFixtureAssets: boolean;
  bundleOnly: boolean;
  proxyVars: DeployProxyVars;
  bundledBytes: number;
  wranglerOutput: string;
}

const FORBIDDEN_WRANGLER_KEYS = new Set([
  "route",
  "routes",
  "account_id",
  "zone_id",
  "secret",
  "secrets",
  "custom_domain",
  "custom_domains",
]);

const PLACEHOLDER_TLDS = [
  ".invalid",
  ".example",
  ".test",
  ".localhost",
  ".local",
  ".internal",
];

const PLACEHOLDER_DOMAINS = ["example.com", "example.net", "example.org"];

const BUNDLE_ONLY_FIXTURE_VARS: DeployProxyVars = {
  FIREBASE_HELPER_HOST: "auth-helper.dry-run.gogocash.co",
  SHARE_API_HOST: "api-dry-run.gogocash.co",
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strips `//` comments, block comments, and trailing commas outside JSON strings. */
export function stripJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === ",") {
      let lookahead = i + 1;
      while (lookahead < raw.length) {
        const la = raw[lookahead]!;
        if (la === " " || la === "\t" || la === "\r" || la === "\n") {
          lookahead += 1;
          continue;
        }
        if (la === "/" && raw[lookahead + 1] === "/") {
          lookahead += 2;
          while (lookahead < raw.length && raw[lookahead] !== "\n") {
            lookahead += 1;
          }
          continue;
        }
        if (la === "/" && raw[lookahead + 1] === "*") {
          lookahead += 2;
          while (
            lookahead < raw.length &&
            !(raw[lookahead] === "*" && raw[lookahead + 1] === "/")
          ) {
            lookahead += 1;
          }
          lookahead += 2;
          continue;
        }
        break;
      }
      const nextToken = raw[lookahead];
      if (nextToken === "}" || nextToken === "]") {
        i += 1;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function parseWranglerConfig(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stripJsonc(raw));
  if (!isPlainRecord(parsed)) {
    throw new Error("wrangler.jsonc must parse to a JSON object");
  }
  return parsed;
}

function collectForbiddenKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, idx) =>
      collectForbiddenKeys(item, `${path}[${idx}]`),
    );
  }
  if (!isPlainRecord(value)) return [];
  const hits: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    const keyPath = path ? `${path}.${key}` : key;
    if (FORBIDDEN_WRANGLER_KEYS.has(key)) hits.push(keyPath);
    hits.push(...collectForbiddenKeys(child, keyPath));
  }
  return hits;
}

export function validateBaselineWranglerConfig(
  config: unknown,
): WranglerConfig {
  if (!isPlainRecord(config)) {
    throw new Error("wrangler config must be an object");
  }

  const forbidden = collectForbiddenKeys(config);
  if (forbidden.length > 0) {
    throw new Error(
      `wrangler config contains forbidden deploy/route/secret key(s): ${forbidden.join(", ")}`,
    );
  }

  if (config.name !== "gogocash-customer-web") {
    throw new Error(
      `wrangler config name must be "gogocash-customer-web", got ${JSON.stringify(config.name)}`,
    );
  }
  if (config.main !== "dist/worker.js") {
    throw new Error(
      `wrangler config main must be "dist/worker.js", got ${JSON.stringify(config.main)}`,
    );
  }
  if (
    typeof config.compatibility_date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date)
  ) {
    throw new Error(
      `wrangler config compatibility_date must be YYYY-MM-DD, got ${JSON.stringify(config.compatibility_date)}`,
    );
  }
  if (config.workers_dev !== false) {
    throw new Error("wrangler config must keep workers_dev: false");
  }
  if (config.preview_urls !== false) {
    throw new Error("wrangler config must keep preview_urls: false");
  }

  if (!isPlainRecord(config.assets)) {
    throw new Error("wrangler config requires an assets object");
  }
  const { assets } = config;
  if (typeof assets.directory !== "string" || assets.directory.trim() === "") {
    throw new Error(
      "wrangler config assets.directory must be a non-empty path",
    );
  }
  if (assets.binding !== "ASSETS") {
    throw new Error(
      `wrangler config assets.binding must be "ASSETS", got ${JSON.stringify(assets.binding)}`,
    );
  }
  if (assets.run_worker_first !== true) {
    throw new Error("wrangler config assets.run_worker_first must be true");
  }
  if (assets.not_found_handling !== "single-page-application") {
    throw new Error(
      `wrangler config assets.not_found_handling must be "single-page-application", got ${JSON.stringify(assets.not_found_handling)}`,
    );
  }

  if (!isPlainRecord(config.vars)) {
    throw new Error("wrangler config requires a vars object");
  }
  const { vars } = config;
  if (
    typeof vars.FIREBASE_HELPER_HOST !== "string" ||
    typeof vars.SHARE_API_HOST !== "string"
  ) {
    throw new Error(
      "wrangler config vars must define string FIREBASE_HELPER_HOST and SHARE_API_HOST",
    );
  }

  return config as WranglerConfig;
}

export function validateProxyHost(name: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error(`${name} must be a non-empty hostname`);
  }
  if (raw !== raw.trim()) {
    throw new Error(`${name} must not contain leading or trailing whitespace`);
  }
  if (raw.length > 253 || !/^[A-Za-z0-9.-]+$/.test(raw)) {
    throw new Error(
      `${name} must be a bare hostname matching [A-Za-z0-9.-] (got ${JSON.stringify(raw)})`,
    );
  }
  if (!raw.includes(".") || raw.startsWith(".") || raw.endsWith(".")) {
    throw new Error(
      `${name} must be a fully-qualified domain name (got ${JSON.stringify(raw)})`,
    );
  }
  if (raw.includes("..")) {
    throw new Error(`${name} must not contain empty domain labels`);
  }

  const labels = raw.split(".");
  for (const label of labels) {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)) {
      throw new Error(
        `${name} contains invalid DNS label ${JSON.stringify(label)}`,
      );
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1]!)) {
    throw new Error(`${name} must be a hostname, not an IP address`);
  }

  const lower = raw.toLowerCase();
  if (
    lower === "localhost" ||
    PLACEHOLDER_TLDS.some((tld) => lower.endsWith(tld)) ||
    PLACEHOLDER_DOMAINS.some(
      (domain) => lower === domain || lower.endsWith(`.${domain}`),
    )
  ) {
    throw new Error(
      `${name} must not use a placeholder or reserved hostname (got ${JSON.stringify(raw)})`,
    );
  }

  return raw;
}

export function parseShareApiHostFromUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    throw new Error("EXPO_PUBLIC_API_URL must be a non-empty https:// URL");
  }
  if (rawUrl !== rawUrl.trim()) {
    throw new Error(
      "EXPO_PUBLIC_API_URL must not contain leading or trailing whitespace",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `EXPO_PUBLIC_API_URL must be a valid URL (got ${JSON.stringify(rawUrl)})`,
    );
  }
  if (parsed.protocol !== "https:") {
    throw new Error(
      `EXPO_PUBLIC_API_URL must use https:// (got ${JSON.stringify(parsed.protocol)})`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("EXPO_PUBLIC_API_URL must not contain credentials");
  }
  if (parsed.port !== "") {
    throw new Error("EXPO_PUBLIC_API_URL must not specify a non-default port");
  }
  if (
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    throw new Error(
      "EXPO_PUBLIC_API_URL must be an origin without path, query, or fragment",
    );
  }
  return validateProxyHost("SHARE_API_HOST", parsed.hostname);
}

export function resolveDeployProxyVars(
  env: Record<string, string | undefined>,
): DeployProxyVars {
  const rawFirebaseHost =
    env.FIREBASE_HELPER_HOST !== undefined
      ? env.FIREBASE_HELPER_HOST
      : env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN;

  if (rawFirebaseHost === undefined) {
    throw new Error(
      "Missing FIREBASE_HELPER_HOST (or EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN) for deploy readiness check",
    );
  }
  const FIREBASE_HELPER_HOST = validateProxyHost(
    "FIREBASE_HELPER_HOST",
    rawFirebaseHost,
  );

  let SHARE_API_HOST: string;
  if (env.SHARE_API_HOST !== undefined) {
    SHARE_API_HOST = validateProxyHost("SHARE_API_HOST", env.SHARE_API_HOST);
  } else if (env.EXPO_PUBLIC_API_URL !== undefined) {
    SHARE_API_HOST = parseShareApiHostFromUrl(env.EXPO_PUBLIC_API_URL);
  } else {
    throw new Error(
      "Missing SHARE_API_HOST (or EXPO_PUBLIC_API_URL) for deploy readiness check",
    );
  }

  return { FIREBASE_HELPER_HOST, SHARE_API_HOST };
}

export function buildDeployDryRunConfig(
  baseConfig: WranglerConfig,
  options: {
    mainPath: string;
    assetsDirectory: string;
    proxyVars: DeployProxyVars;
  },
): WranglerConfig {
  const validatedBase = validateBaselineWranglerConfig(baseConfig);
  const proxyVars: DeployProxyVars = {
    FIREBASE_HELPER_HOST: validateProxyHost(
      "FIREBASE_HELPER_HOST",
      options.proxyVars.FIREBASE_HELPER_HOST,
    ),
    SHARE_API_HOST: validateProxyHost(
      "SHARE_API_HOST",
      options.proxyVars.SHARE_API_HOST,
    ),
  };

  if (options.mainPath.trim() === "") {
    throw new Error("mainPath must be a non-empty path");
  }
  if (options.assetsDirectory.trim() === "") {
    throw new Error("assetsDirectory must be a non-empty path");
  }

  const derived: WranglerConfig = {
    name: validatedBase.name,
    main: options.mainPath,
    compatibility_date: validatedBase.compatibility_date,
    workers_dev: false,
    preview_urls: false,
    assets: {
      directory: options.assetsDirectory,
      binding: validatedBase.assets.binding,
      run_worker_first: validatedBase.assets.run_worker_first,
      not_found_handling: validatedBase.assets.not_found_handling,
    },
    vars: proxyVars,
  };

  const forbidden = collectForbiddenKeys(derived);
  if (forbidden.length > 0) {
    throw new Error(
      `derived deploy config contains forbidden key(s): ${forbidden.join(", ")}`,
    );
  }

  return derived;
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveWranglerCommand(
  startDir = dirname(fileURLToPath(import.meta.url)),
  pathEnv = process.env.PATH ?? "",
): string | null {
  let cursor = resolve(startDir);
  while (true) {
    const localBin = join(cursor, "node_modules", ".bin", "wrangler");
    if (isExecutableFile(localBin)) return localBin;
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  for (const dir of pathEnv.split(":").filter(Boolean)) {
    const candidate = join(dir, "wrangler");
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

function defaultExecWrangler(input: WranglerExecInput): WranglerExecOutput {
  const result = spawnSync(
    input.wranglerBin,
    [
      "deploy",
      "--dry-run",
      "--config",
      input.configPath,
      "--outdir",
      input.outDir,
    ],
    {
      cwd: input.cwd,
      encoding: "utf8",
    },
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

export function runDeployReadinessCheck(
  options: DeployCheckOptions = {},
): DeployCheckResult {
  const packageDir = resolve(
    options.packageDir ?? join(dirname(fileURLToPath(import.meta.url)), ".."),
  );
  const wranglerConfigPath = resolve(
    options.wranglerConfigPath ?? join(packageDir, "wrangler.jsonc"),
  );
  const rawConfig = readFileSync(wranglerConfigPath, "utf8");
  const baseConfig = validateBaselineWranglerConfig(
    parseWranglerConfig(rawConfig),
  );

  const bundleOnly = options.bundleOnly === true;
  let proxyVars: DeployProxyVars;
  if (bundleOnly) {
    // Ensure checked-in placeholders still fail normal deploy validation.
    let baselineRejected = false;
    try {
      resolveDeployProxyVars({ ...baseConfig.vars });
    } catch {
      baselineRejected = true;
    }
    if (!baselineRejected) {
      throw new Error(
        "Expected checked-in wrangler.jsonc placeholder vars to fail deploy host validation",
      );
    }
    proxyVars = BUNDLE_ONLY_FIXTURE_VARS;
  } else {
    proxyVars = resolveDeployProxyVars(options.env ?? process.env);
  }

  const mainPath = resolve(
    options.mainPath ?? join(packageDir, baseConfig.main),
  );
  if (!existsSync(mainPath) || !statSync(mainPath).isFile()) {
    throw new Error(
      `Built worker entrypoint not found at ${mainPath}. Run npm run build --workspace=@gogocash/customer-web-worker first.`,
    );
  }

  const wranglerBin = options.wranglerBin ?? resolveWranglerCommand(packageDir);
  if (!wranglerBin) {
    throw new Error(
      "wrangler CLI not found in node_modules/.bin or PATH; cannot run dry-run bundle check",
    );
  }

  const configuredAssetsDir = resolve(packageDir, baseConfig.assets.directory);
  const hasRealAssets =
    options.useExistingAssets === true &&
    existsSync(join(configuredAssetsDir, "index.html"));

  const scratchRoot = mkdtempSync(
    join(tmpdir(), "gogocash-customer-web-worker-dry-run-"),
  );
  try {
    const assetsDirectory = hasRealAssets
      ? configuredAssetsDir
      : join(scratchRoot, "assets");
    if (!hasRealAssets) {
      mkdirSync(assetsDirectory, { recursive: true });
      writeFileSync(
        join(assetsDirectory, "index.html"),
        "<!doctype html><html><body>fixture</body></html>\n",
        "utf8",
      );
    }

    const tempConfig = buildDeployDryRunConfig(baseConfig, {
      mainPath,
      assetsDirectory,
      proxyVars,
    });
    const configPath = join(scratchRoot, "wrangler.json");
    const outDir = join(scratchRoot, "out");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      configPath,
      `${JSON.stringify(tempConfig, null, 2)}\n`,
      "utf8",
    );

    const exec = options.execWrangler ?? defaultExecWrangler;
    const output = exec({
      wranglerBin,
      configPath,
      outDir,
      cwd: packageDir,
    });

    if (output.error) {
      throw new Error(
        `Failed to execute wrangler (${wranglerBin}): ${output.error.message}`,
      );
    }
    if (output.status !== 0) {
      throw new Error(
        `wrangler deploy --dry-run failed with exit code ${String(output.status)}\n${output.stderr || output.stdout}`,
      );
    }

    const emittedWorkerPath = join(outDir, "worker.js");
    if (!existsSync(emittedWorkerPath)) {
      throw new Error(
        `wrangler deploy --dry-run succeeded without emitting ${emittedWorkerPath}`,
      );
    }
    const bundledCode = readFileSync(emittedWorkerPath, "utf8");
    if (bundledCode.length === 0) {
      throw new Error("wrangler deploy --dry-run emitted an empty worker.js");
    }
    const bundledBytes = Buffer.byteLength(bundledCode, "utf8");
    if (bundledBytes > MAX_WORKER_BUNDLE_BYTES) {
      throw new Error(
        `Worker bundle size ${bundledBytes} bytes exceeds ${MAX_WORKER_BUNDLE_BYTES} byte W.4 budget`,
      );
    }
    if (bundledCode.includes(".example.invalid")) {
      throw new Error(
        "Dry-run bundle still contains placeholder .example.invalid host string",
      );
    }

    return {
      packageDir,
      wranglerConfigPath,
      mainPath,
      usedFixtureAssets: !hasRealAssets,
      bundleOnly,
      proxyVars,
      bundledBytes,
      wranglerOutput: `${output.stdout}${output.stderr}`.trim(),
    };
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}

interface ParsedCliArgs {
  bundleOnly: boolean;
  useExistingAssets: boolean;
  firebaseHelperHost?: string;
  shareApiHost?: string;
  help: boolean;
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    bundleOnly: false,
    useExistingAssets: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--bundle-only") {
      parsed.bundleOnly = true;
    } else if (arg === "--use-existing-assets") {
      parsed.useExistingAssets = true;
    } else if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--firebase-helper-host") {
      const value = argv[i + 1];
      if (!value) throw new Error("--firebase-helper-host requires a value");
      parsed.firebaseHelperHost = value;
      i += 1;
    } else if (arg === "--share-api-host") {
      const value = argv[i + 1];
      if (!value) throw new Error("--share-api-host requires a value");
      parsed.shareApiHost = value;
      i += 1;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return parsed;
}

function isDirectCliInvocation(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isDirectCliInvocation()) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    if (cli.help) {
      process.stdout.write(
        [
          "Usage: node dist/deploy-readiness.js [options]",
          "",
          "Options:",
          "  --bundle-only                   Verify wrangler.jsonc baseline and run wrangler dry-run with ephemeral bundle-check hosts",
          "  --use-existing-assets           Use apps/app/dist if index.html exists instead of a fixture index.html",
          "  --firebase-helper-host <host>   Override FIREBASE_HELPER_HOST",
          "  --share-api-host <host>         Override SHARE_API_HOST",
          "",
        ].join("\n"),
      );
    } else {
      const envOverride: Record<string, string | undefined> = {
        ...process.env,
      };
      if (cli.firebaseHelperHost !== undefined) {
        envOverride.FIREBASE_HELPER_HOST = cli.firebaseHelperHost;
      }
      if (cli.shareApiHost !== undefined) {
        envOverride.SHARE_API_HOST = cli.shareApiHost;
      }
      const result = runDeployReadinessCheck({
        bundleOnly: cli.bundleOnly,
        useExistingAssets: cli.useExistingAssets,
        env: envOverride,
      });
      process.stdout.write(
        [
          `deploy-readiness: ok (${result.bundleOnly ? "bundle-only" : "deploy-target"})`,
          `  FIREBASE_HELPER_HOST=${result.proxyVars.FIREBASE_HELPER_HOST}`,
          `  SHARE_API_HOST=${result.proxyVars.SHARE_API_HOST}`,
          `  assets=${result.usedFixtureAssets ? "temp-fixture" : "apps/app/dist"}`,
          `  bundledBytes=${String(result.bundledBytes)}`,
          "",
        ].join("\n"),
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`deploy-readiness: FAIL: ${message}\n`);
    process.exitCode = 1;
  }
}
