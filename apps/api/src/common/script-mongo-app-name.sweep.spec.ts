import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * Every apps/api script or CLI that opens its own Mongo connection announces a
 * driver appName of its own, `gogocash-script-<file basename>` (#3015 G6 step
 * 2). The server logs the appName with each connection, so the G0-b auth
 * census (#3030) can tell one script's traffic from the API's and from every
 * other script's. Without it, a script run through `railway ssh` inherits the
 * API service's environment and reads as the API.
 *
 * The rule, checked on the raw source of apps/api/scripts and non-spec
 * apps/api/src: each `mongoose.connect(`, `mongoose.createConnection(`,
 * `new MongoClient(`, `MongoClient.connect(`, `MongooseModule.forRoot(` or
 * `MongooseModule.forRootAsync(` call passes, inside its own argument list,
 * `scriptMongoAppNameOption('<name>')` or the literal
 * `appName: 'gogocash-script-<name>'`, where `<name>` is the file's basename
 * without its extension, lowercased, with any character outside [a-z0-9-]
 * turned into `-` (`missing-orders.cli.ts` → `missing-orders-cli`). Tying the
 * name to the file catches a copy-pasted call that would announce another
 * script's name. The literal form is for files that cannot import the helper
 * (.cjs, .mjs). Specs and e2e tests are out of scope.
 *
 * The scripts that set an appName before this rule keep theirs, so their
 * census labels do not churn; they are on the allowlist below.
 *
 * The API and worker are not scripts: their one connection, the
 * MongooseModule.forRoot in src/app.module.ts, announces the service appName
 * from mongoAppNameOption (#3015 S1, #3089). It is on the service list below,
 * which checks it uses that helper instead. Any other forRoot is a script
 * context (a CLI that boots its own Nest module, such as the quest score
 * operator runtime) and follows the script rule.
 */
const API_ROOT = resolve(__dirname, '../..');
const SCAN_ROOTS = ['scripts', 'src'] as const;
const SELF = basename(__filename);
const PREFIX = 'gogocash-script-';
const SOURCE_FILE = /\.(?:ts|cjs|mjs|js)$/;
const TEST_FILE = /\.(?:spec|test|e2e-spec)\.(?:ts|cjs|mjs|js)$/;

type LegacyAppName = {
  reason: string;
  /** The appNames the file's connections announce, for the uniqueness check. */
  names: readonly string[];
};

/** `path from apps/api` → the appName it already sets and why it is kept. */
const LEGACY_APP_NAMES: Readonly<Record<string, LegacyAppName>> = {
  'scripts/audit-money-precision.ts': {
    reason:
      'set its own appName (its query comment) before #3015 step 2; the #3090 census already knows the label',
    names: ['audit-money-precision'],
  },
  'scripts/audit-referral-cap-overpayment.ts': {
    reason:
      'set its own appName before #3015 step 2; the census runbook lists the label as a known consumer',
    names: ['audit-referral-cap-overpayment'],
  },
  'scripts/export-mongo-index-baseline.ts': {
    reason:
      'set its own appName before #3015 step 2; the census runbook lists the label as a known consumer',
    names: ['export-mongo-index-baseline'],
  },
  'scripts/read-only-audit-cli.ts': {
    reason:
      'the shared read-only audit runner; each caller passes its own name, which becomes the appName',
    names: [
      'audit-cashback-disallowed-offers',
      'audit-max-cap-zero-backpay',
      'audit-member-rate-over-partner',
      'check-post-release-partner-syncs',
    ],
  },
};

/**
 * `path from apps/api` → why its connection announces the service appName.
 * Each site there must pass mongoAppNameOption(...) and set no appName key.
 */
const SERVICE_CONNECTIONS: Readonly<Record<string, string>> = {
  'src/app.module.ts':
    'the API and worker connection; RAILWAY_SERVICE_NAME names it gogocash-api or gogocash-worker (#3015 S1, #3089)',
};

const CONNECTION_CALL =
  /\bmongoose\s*\.\s*(?:connect|createConnection)\s*\(|\bnew\s+MongoClient\s*\(|\bMongoClient\s*\.\s*connect\s*\(|\bMongooseModule\s*\.\s*forRoot(?:Async)?\s*\(/g;
const APP_NAME_KEY = /\bappName\s*:/;
const APP_NAME_KEYS = new RegExp(APP_NAME_KEY.source, 'g');
const SERVICE_APP_NAME_HELPER = /\bmongoAppNameOption\s*\(/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The appName suffix a file must announce: its basename, made a safe token. */
function scriptNameFor(filePath: string): string {
  return basename(filePath)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-');
}

type ConnectionSite = { line: number; args: string };

/**
 * The text between a call's parentheses. Quoted strings are skipped so a
 * paren inside one does not end the list early; an unclosed list runs to the
 * end of the file, which still fails the check rather than passing it.
 */
function argumentList(source: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  return source.slice(open + 1);
}

function connectionSites(source: string): ConnectionSite[] {
  const sites: ConnectionSite[] = [];
  for (const match of source.matchAll(CONNECTION_CALL)) {
    const open = match.index + match[0].length - 1;
    sites.push({
      line: source.slice(0, match.index).split('\n').length,
      args: argumentList(source, open),
    });
  }
  return sites;
}

/** True when the argument list announces exactly `gogocash-script-<name>`. */
function namesScript(args: string, name: string): boolean {
  const appNameKeys = args.match(APP_NAME_KEYS)?.length ?? 0;
  const viaHelper = new RegExp(
    `\\bscriptMongoAppNameOption\\(\\s*(['"\`])${escapeRegExp(name)}\\1\\s*\\)`,
  );
  if (viaHelper.test(args)) return appNameKeys === 0;
  const literal = new RegExp(
    `\\bappName\\s*:\\s*(['"\`])${escapeRegExp(PREFIX + name)}\\1`,
  );
  return literal.test(args) && appNameKeys === 1;
}

/** True when the argument list announces the service appName, not a script's. */
function namesService(args: string): boolean {
  return (
    SERVICE_APP_NAME_HELPER.test(args) &&
    !args.includes('scriptMongoAppNameOption') &&
    !APP_NAME_KEY.test(args)
  );
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      out.push(...listSourceFiles(fullPath));
      continue;
    }
    if (!SOURCE_FILE.test(entry) || TEST_FILE.test(entry) || entry === SELF) {
      continue;
    }
    out.push(fullPath);
  }
  return out;
}

type ScannedFile = { rel: string; sites: ConnectionSite[] };

function scanConnectingFiles(): ScannedFile[] {
  const files: ScannedFile[] = [];
  for (const root of SCAN_ROOTS) {
    for (const filePath of listSourceFiles(join(API_ROOT, root))) {
      const sites = connectionSites(readFileSync(filePath, 'utf8'));
      if (sites.length > 0) {
        files.push({ rel: relative(API_ROOT, filePath), sites });
      }
    }
  }
  return files;
}

describe('script Mongo appName sweep pattern', () => {
  it('given a multi-line chained createConnection > then the helper call inside it is seen', () => {
    const source = [
      'connection = await mongoose',
      '  .createConnection(uri, {',
      "    readPreference: 'secondaryPreferred',",
      "    ...scriptMongoAppNameOption('demo-audit'),",
      '  })',
      '  .asPromise();',
    ].join('\n');
    const sites = connectionSites(source);
    expect(sites).toHaveLength(1);
    expect(sites[0].line).toBe(1);
    expect(namesScript(sites[0].args, 'demo-audit')).toBe(true);
  });

  it('given two sites in one file > then each is checked on its own', () => {
    const source = [
      "await mongoose.connect(mongoUri, scriptMongoAppNameOption('seed-demo'));",
      'await mongoose.disconnect();',
      'await mongoose.connect(mongoUri);',
    ].join('\n');
    const sites = connectionSites(source);
    expect(sites.map((site) => site.line)).toEqual([1, 3]);
    expect(sites.map((site) => namesScript(site.args, 'seed-demo'))).toEqual([
      true,
      false,
    ]);
  });

  it('given prose that names the call without parentheses > then it is not a site', () => {
    expect(
      connectionSites(
        '// opens one MongoClient and never calls mongoose.connect',
      ),
    ).toEqual([]);
  });

  it('given a MongoClient with the literal appName and a paren inside a string > then it names the script', () => {
    const [site] = connectionSites(
      "const client = new MongoClient(uri, { comment: 'a (b', appName: 'gogocash-script-demo' });",
    );
    expect(namesScript(site.args, 'demo')).toBe(true);
  });

  it("given a call copied from another script > then it does not name this file's script", () => {
    const [site] = connectionSites(
      "await mongoose.connect(uri, scriptMongoAppNameOption('other-script'));",
    );
    expect(namesScript(site.args, 'demo')).toBe(false);
  });

  it('given a second appName key after the helper > then the override is refused', () => {
    const [site] = connectionSites(
      "new MongoClient(uri, { ...scriptMongoAppNameOption('demo'), appName: 'x' })",
    );
    expect(namesScript(site.args, 'demo')).toBe(false);
  });

  it('given a connection with no appName or an unprefixed literal > then it does not name the script', () => {
    for (const source of [
      'new MongoClient(uri)',
      'MongoClient.connect(uri, { serverSelectionTimeoutMS: 15_000 })',
      "mongoose.connect(uri, { autoIndex: false, appName: 'demo' })",
    ]) {
      const [site] = connectionSites(source);
      expect(namesScript(site.args, 'demo')).toBe(false);
    }
  });

  it('given a MongooseModule.forRoot with no appName > then it is a site that does not name the script', () => {
    const source = [
      'imports: [',
      '  MongooseModule.forRoot(uri, {',
      '    autoCreate: false,',
      '    autoIndex: false,',
      '  }),',
      ']',
    ].join('\n');
    const sites = connectionSites(source);
    expect(sites.map((site) => site.line)).toEqual([2]);
    expect(namesScript(sites[0].args, 'demo-runtime')).toBe(false);
  });

  it('given a MongooseModule.forRoot or forRootAsync with the helper > then it names the script', () => {
    for (const source of [
      "MongooseModule.forRoot(uri, { autoIndex: false, ...scriptMongoAppNameOption('demo-runtime') })",
      "MongooseModule.forRootAsync({ useFactory: () => ({ uri, ...scriptMongoAppNameOption('demo-runtime') }) })",
    ]) {
      const [site] = connectionSites(source);
      expect(namesScript(site.args, 'demo-runtime')).toBe(true);
    }
  });

  it('given prose that names MongooseModule.forRoot without parentheses > then it is not a site', () => {
    expect(
      connectionSites(
        ' * the app-level MongooseModule.forRoot leaves autoIndex at its default',
      ),
    ).toEqual([]);
  });

  it('given the service forRoot > then only the service helper with no appName key passes', () => {
    const [service] = connectionSites(
      'MongooseModule.forRoot(process.env.MONGO_URI!, { lazyConnection: true, ...mongoAppNameOption(process.env.MONGO_URI) })',
    );
    expect(namesService(service.args)).toBe(true);
    for (const source of [
      'MongooseModule.forRoot(process.env.MONGO_URI!, { lazyConnection: true })',
      "MongooseModule.forRoot(uri, { ...mongoAppNameOption(uri), appName: 'x' })",
      "MongooseModule.forRoot(uri, { ...scriptMongoAppNameOption('demo') })",
    ]) {
      const [site] = connectionSites(source);
      expect(namesService(site.args)).toBe(false);
    }
  });

  it('given a file name > then the script name is its basename as a safe token', () => {
    expect(scriptNameFor('scripts/seed-local-admin.ts')).toBe(
      'seed-local-admin',
    );
    expect(
      scriptNameFor('src/admin/missing-orders/missing-orders.cli.ts'),
    ).toBe('missing-orders-cli');
    expect(scriptNameFor('scripts/Policy_QA.cjs')).toBe('policy-qa');
  });
});

describe('script Mongo appName sweep (apps/api scripts and CLIs)', () => {
  const files = scanConnectingFiles();

  it('finds the connecting scripts at all, so an empty scan cannot pass', () => {
    expect(files.length).toBeGreaterThan(90);
    expect(files.map((file) => file.rel)).toEqual(
      expect.arrayContaining([
        'src/admin/missing-orders/missing-orders.cli.ts',
        'src/admin/membership/membership-tier-assignment-migration.ts',
        'src/quest-provisional-score/quest-provisional-score.operator-runtime.ts',
        'scripts/seed-local-admin.ts',
      ]),
    );
  });

  it('every connection site > then announces gogocash-script-<its file basename>', () => {
    const offenders: string[] = [];
    for (const { rel, sites } of files) {
      if (SERVICE_CONNECTIONS[rel]) continue;
      const legacy = LEGACY_APP_NAMES[rel];
      const name = scriptNameFor(rel);
      for (const site of sites) {
        const ok = legacy
          ? APP_NAME_KEY.test(site.args)
          : namesScript(site.args, name);
        if (!ok) {
          offenders.push(
            `${rel}:${site.line}: pass scriptMongoAppNameOption('${name}') or appName: '${PREFIX}${name}'`,
          );
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('every announced name > then is a unique short [a-z0-9-] token', () => {
    const owners = new Map<string, string[]>();
    const claim = (name: string, rel: string) =>
      owners.set(name, [...(owners.get(name) ?? []), rel]);
    for (const { rel } of files) {
      if (SERVICE_CONNECTIONS[rel]) continue;
      const legacy = LEGACY_APP_NAMES[rel];
      if (legacy) legacy.names.forEach((name) => claim(name, rel));
      else claim(`${PREFIX}${scriptNameFor(rel)}`, rel);
    }

    const duplicates = [...owners].filter(([, rels]) => rels.length > 1);
    expect(duplicates).toEqual([]);
    const malformed = [...owners.keys()].filter(
      (name) =>
        !/^[a-z0-9][a-z0-9-]*$/.test(name) || Buffer.byteLength(name) > 128,
    );
    expect(malformed).toEqual([]);
    for (const service of [
      'gogocash-api',
      'gogocash-worker',
      'gogocash-api-local',
    ]) {
      expect(owners.has(service)).toBe(false);
    }
  });

  it('service list > given an entry > then every site announces the service appName', () => {
    const byRel = new Map(files.map((file) => [file.rel, file.sites]));
    const wrong: string[] = [];
    for (const rel of Object.keys(SERVICE_CONNECTIONS)) {
      const sites = byRel.get(rel) ?? [];
      if (sites.length === 0) wrong.push(`${rel}: no connection site`);
      for (const site of sites) {
        if (!namesService(site.args)) {
          wrong.push(
            `${rel}:${site.line}: pass mongoAppNameOption(uri) and no appName key`,
          );
        }
      }
    }

    expect(wrong).toEqual([]);
  });

  it('allowlist > given an entry > then the file still connects with its own appName and the names are real', () => {
    const byRel = new Map(files.map((file) => [file.rel, file.sites]));
    const scriptsText = listSourceFiles(join(API_ROOT, 'scripts'))
      .map((filePath) => readFileSync(filePath, 'utf8'))
      .join('\n');
    const stale: string[] = [];
    for (const [rel, { names }] of Object.entries(LEGACY_APP_NAMES)) {
      const sites = byRel.get(rel) ?? [];
      if (sites.length === 0) stale.push(`${rel}: no connection site`);
      for (const site of sites) {
        if (!APP_NAME_KEY.test(site.args)) {
          stale.push(`${rel}:${site.line}: no appName`);
        }
      }
      for (const name of names) {
        if (!scriptsText.includes(`'${name}'`)) {
          stale.push(`${rel}: '${name}' is not in apps/api/scripts`);
        }
      }
    }

    expect(stale).toEqual([]);
  });
});
