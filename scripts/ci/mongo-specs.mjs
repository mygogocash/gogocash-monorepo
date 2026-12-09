#!/usr/bin/env node
/**
 * mongo-specs: the plan, the shard reports and the summary of
 * .depot/workflows/mongo-specs.yml, which runs the apps/api real-MongoDB
 * specs on Depot runners in shards (#6768 item 1, step a).
 *
 *   node scripts/ci/mongo-specs.mjs plan --mode affected|full --shards <n> [--base <ref>]
 *   node scripts/ci/mongo-specs.mjs shard-report --reports <dir> --shard <i> --total <n>
 *     --files "<spec> ..." --outcome <step outcome> --started-at <epoch s> --out <file>
 *   node scripts/ci/mongo-specs.mjs summary --dir <dir> --shards <n> --started-at <epoch s>
 *     --plan-result <result> [--plan-finished-at <epoch s>] [--summary-started-at <epoch s>]
 *     [--out <file>]
 *
 * Node built-ins and the runner's own spec finder only, so the plan and summary
 * jobs run with no install. Paths are relative to apps/api, as the runner
 * takes them.
 *
 * WHICH SPECS. `affected` never leaves out a spec that a change can affect:
 * when a change cannot be traced to particular specs, it takes the full list
 * and says why.
 *   full      what `npm run test:mongo -w gogocash-api` takes with no paths
 *             (findMongoSpecs in scripts/mongo-test-replset.mjs): the
 *             `*.mongo.spec.ts` and `*.mongo.integration.spec.ts` files under
 *             src and the `*.e2e-spec.ts` files under test that read
 *             MONGO_TEST_URI, QA_LOCAL_MONGO_URI or MONGO_URI.
 *   affected  of those, the ones the checkout can change. The changed files
 *             are the ones that differ between the working tree and its merge
 *             base with the base ref (origin/main), plus untracked files: on
 *             a dispatch the checkout is the branch head, and in a
 *             `depot ci run` it is the merge base with the local patch
 *             applied.
 *
 *             It takes the full list, and prints each file and why
 *             (fullListTriggers), when a changed file is one that specs can
 *             depend on without importing it:
 *               - a file under apps/api outside src and test: package.json
 *                 (the unit jest config, the scripts, the dependencies),
 *                 .swcrc, tsconfig*.json, nest-cli.json and the rest;
 *               - a file a jest config loads (jestLoadedFiles): every string
 *                 in the `jest` block of apps/api/package.json and in
 *                 apps/api/test/jest-e2e.json that names an existing file once
 *                 <rootDir> and relative paths are resolved, as it is or with
 *                 one of the config's moduleFileExtensions. That covers
 *                 setupFiles, setupFilesAfterEnv, globalSetup, globalTeardown,
 *                 testEnvironment and the moduleNameMapper and transform
 *                 targets; today it is src/test-support/neutralize-dotenv.ts.
 *                 A file of apps/api that such a file imports counts too;
 *               - the runner (scripts/mongo-test-replset.mjs), this planner,
 *                 the workflow (.depot/workflows/mongo-specs.yml) and the
 *                 local actions the workflow uses (today
 *                 .depot/actions/setup-node-monorepo);
 *               - the root package.json, package-lock.json or .npmrc;
 *               - a file of a workspace package that apps/api depends on,
 *                 directly or through another workspace package (today
 *                 @gogocash/analytics-schema, @gogocash/contracts and
 *                 @gogocash/tsconfig).
 *
 *             Otherwise, a changed file selects
 *               - every spec in the same module folder (moduleFolderOf), for
 *                 a file under apps/api;
 *               - every spec that depends on it, directly or through other
 *                 files. A file depends on what it imports at runtime
 *                 (relative and `src/` imports, `require`, `jest.mock`;
 *                 `import type` and `export type` are erased and do not
 *                 count), on each recordings folder it names (below), and on
 *                 each path it names (namedPaths): a string that climbs out
 *                 of its folder (resolved against the file's folder; a bare
 *                 string no import names and no path call holds also
 *                 against the working folder, apps/api, if the path is
 *                 there), or a `join(`/`resolve(` call (through any object
 *                 or a local alias) from `__dirname` or the working folder
 *                 with string segments, a computed segment making the path
 *                 before it a folder; a path call, template or concatenation
 *                 from a name the file binds to such a path is read from
 *                 that path (`join(REPO_ROOT, 'docs', 'x.json')`). Such a
 *                 path names a file of apps/api,
 *                 a folder below a folder of its src or test (another
 *                 module's fixtures), or a file or folder outside it (today
 *                 src/offer/staging-coupon-qa.mongo.spec.ts loads
 *                 scripts/staging-coupon-qa-mongo.cjs). apps/api, its src
 *                 and test folders, apps/ and the repository root are
 *                 anchors that code builds other paths from, not
 *                 dependencies; any other file of apps/api takes the full
 *                 list; the recordings root is left to RECORDINGS. An outside
 *                 file that runs (code or a script) depends on every file
 *                 beside it, as it may read them by a path no rule reads, and
 *                 a code file also on the paths it names;
 *               - for a file in a recordings folder
 *                 (src/test-support/recorded/<name>/...), every spec that
 *                 names that folder, names every folder, or mentions it
 *                 (below). When no spec names it, every spec that calls a
 *                 recording helper (one that uses recordings, below, or
 *                 imports a file that does), and the plan says so.
 *             Any other change outside apps/api (another app, docs, a package
 *             apps/api does not depend on) selects nothing.
 *
 * RECORDINGS. A file names recordings folder <name> when it holds
 *   - the path `test-support/recorded/<name>`;
 *   - the path.join segments 'recorded', '<name>' (or a path that ends in
 *     recorded, then '<name>');
 *   - a call of a recording-name helper, or of a local alias of one
 *     (`import { useRecordedApp as boot }`), with the string literal
 *     '<name>' as its first argument. A recording-name helper joins its first
 *     argument to src/test-support/recorded/: useRecordedApp
 *     (src/test-support/recorded-response.ts) does it itself; so does a named
 *     function (a `function`, or an arrow or a function expression held by a
 *     const, let or var) whose body joins its own first parameter onto the
 *     recordings root, a `join` or `resolve` call with a string that ends in
 *     `recorded` and then that parameter (useIdentityApp, which boots its own
 *     app: src/admin/testing/admin-identity-recording.ts); and a named
 *     function whose body passes its own first parameter on as the first
 *     argument of a recording-name helper is one too. Neither may bind that
 *     name again or assign it (recordingNameHelpers). Today they are
 *     useAdminSlice (src/test-support/admin-slice.ts), useIdentityApp,
 *     useActivityRoutes (src/admin/activity/testing/), useCategoryRoutesApp,
 *     useMerchandisingApp and useOfferRoutesApp (src/admin/testing/), and
 *     recordedBillingApp
 *     (src/customer-billing/customer-billing.recorded.mongo.spec.ts). The file
 *     that holds a join onto the root still names every folder (below), so the
 *     specs that import it are selected by any recording as well as by the
 *     folders their calls bind.
 * A call of a recording-name helper with any other first argument (a
 * variable, a constant, an expression, a template with ${...}, a name bound
 * again) names every recordings folder; a helper the rules above do not
 * find is such a call, so a miss only widens the selection. So does the
 * recordings root without a literal folder after it (a path ending in
 * test-support/recorded, or the segments 'test-support', 'recorded', kept
 * in a constant, joined with a variable or a template, or concatenated with
 * a name; or test-support/recorded/${...}). The recording
 * readers are the files that declare useRecordedApp, recordedResponses or
 * recordedServiceCalls, the functions that read the recording files
 * (src/test-support/recorded-response.ts and recorded-service-call.ts). A
 * file uses recordings when it is a reader or imports one, directly or
 * through other files, names a folder or every folder, or names the
 * recordings root (`test-support/recorded`). In a file that uses
 * recordings, a string with a folder's name as one of its `/` parts
 * mentions that folder: the safety net for a binding in a form the rules
 * above do not read, as long as the name is written somewhere in such a
 * file. Comments name and mention nothing.
 *
 * SHARDS. The selected specs are split by weight, heaviest first onto the
 * lightest shard. A spec's weight is its own bytes plus the bytes of every
 * recordings folder it names or a file it imports names (a recorded spec's
 * time goes on the steps it replays); a spec that names every folder by a
 * non-literal name is weighed by the folders it names by literal only, and a
 * mention adds no weight. No timing table exists.
 *
 * MINUTES. The summary reports plan minutes beside the elapsed time: each
 * job's time, from its first step to its report, times its runner's
 * multiplier (PLAN_MINUTE_MULTIPLIERS). It is an estimate: Depot's own job
 * time also counts the machine start before the first step and the post
 * steps, so `depot ci metrics --run <id>` stays the billing source.
 */
import { execFileSync } from "node:child_process";
import { scrubGitEnv } from "../lib/scrub-git-env.mjs";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { findMongoSpecs } from "../mongo-test-replset.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const API_PREFIX = "apps/api/";
const MODES = ["affected", "full"];
/** Each shard is a `depot-ubuntu-24.04-8` job; more than this is a typo, not a plan. */
const MAX_SHARDS = 8;
/**
 * A spec path the shard step may split on spaces and hand to the runner: the
 * runner checks each one again (it must be a spec file of apps/api).
 */
const SAFE_SPEC_PATH = /^(src|test)\/[A-Za-z0-9._/-]+\.(spec|e2e-spec)\.ts$/;
const CODE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
const RESOLVE_SUFFIXES = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", "/index.ts", "/index.js"];
const RECORDED_ROOT = "src/test-support/recorded/";
/**
 * The graph node of recordings folder <name>, and the node of every folder (a
 * file that names a folder by a non-literal name depends on it). Neither can
 * be a file's path: both end in "/".
 */
const recordingsFolderNode = (name) => `${RECORDED_ROOT}${name}/`;
const EVERY_RECORDINGS_FOLDER = RECORDED_ROOT;
/** A recordings folder named by path: `test-support/recorded/<name>`. */
const NAMES_RECORDING = /test-support\/recorded\/([A-Za-z0-9._-]+)/g;
/**
 * A recordings folder named by path.join segments: a string whose last
 * segment is `recorded` ('recorded', '../test-support/recorded'), then
 * '<name>'.
 */
const NAMES_RECORDING_SEGMENTS = /(["'`])(?:[^"'`\n]*\/)?recorded\/?\1\s*,\s*(["'`])([A-Za-z0-9._-]+)\2/g;
/** The recordings root named without a folder: the path, or the segments 'test-support', 'recorded'. */
const NAMES_RECORDINGS_ROOT = /test-support\/recorded(?![\w-])|(["'`])test-support\1\s*,\s*(["'`])recorded\2/;
/**
 * The recordings root without a literal folder after it: a string that ends
 * in test-support/recorded (or recorded/), or the segments 'test-support',
 * 'recorded', not followed by a string literal as the next argument; or a
 * template that goes on after test-support/recorded/ with ${...}. A root
 * kept in a constant, joined with a variable or a template, or concatenated
 * with a name can lead to any folder, so such a file names every folder.
 */
const ROOT_WITHOUT_FOLDER =
  /(?:(["'`])(?:[^"'`\n]*\/)?test-support\/recorded\/?\1|(["'`])test-support\2\s*,\s*(["'`])recorded\3)(?!\s*,\s*(?:(["'])[^"'\n$]*\4|`[^`$\n]*`)\s*[,)])|test-support\/recorded\/\$\{/;
/**
 * A call of `join` or `resolve`, reached through any object or none
 * (`path.join(`, `posix.resolve(`, `join(`), or of a local alias of one
 * (`import { join as joinPath }`, `const { resolve: r } = require('node:path')`).
 * Array `join` and the like also match; their first argument is never a
 * place, so namedPaths leaves them out.
 */
const pathCallPattern = (aliases) =>
  new RegExp(`(?<![\\w$])(${["join", "resolve", ...aliases].map((name) => name.replace(/[$\\]/g, "\\$&")).join("|")})\\s*\\(`, "g");
/** A plain string literal (no `${...}`), as a whole argument. */
const PLAIN_STRING = /^(["'`])((?:(?!\1)[^\\$\n])*)\1$/;
/**
 * A declaration whose value starts where this text ends (`const REPO_ROOT =
 * path.`, then a path call), with the name it binds.
 */
const DECLARES_A_CONSTANT = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*?)?=\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)*$/;
/** A declaration that binds a name to `__dirname` or `process.cwd()` itself. */
const BINDS_A_BASE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*?)?=\s*(__dirname|process\s*\.\s*cwd\s*\(\s*\))(?=[ \t]*(?:[;,)\r\n]|$))/g;
/** An outside file that runs, and so may read the files beside it. */
const RUNS = /\.(ts|tsx|js|mjs|cjs|sh|bash|py)$/;
/** Joins its first argument to src/test-support/recorded/ (recorded-response.ts: `path.join(RECORDINGS_ROOT, name)`). */
const ROOT_NAME_HELPER = "useRecordedApp";
/**
 * A path segment that is the recordings root: its last segment is `recorded`
 * ('recorded', 'recorded/', '../../test-support/recorded'), the ending
 * NAMES_RECORDING_SEGMENTS reads.
 */
const RECORDINGS_ROOT_SEGMENT = /(?:^|\/)recorded\/?$/;
/**
 * A string that ends in `recorded` (or `recorded/`) with another argument after
 * it: where a name may be joined onto the recordings root. A quick test of
 * which files rootJoiningFunctions reads; it only has to let every real match
 * through, and the function decides.
 */
const ROOT_THEN_AN_ARGUMENT = /recorded\/?["'`]\s*,/;
/** The functions that read recording files; the files that declare them are the recording readers. */
const RECORDING_READERS = ["useRecordedApp", "recordedResponses", "recordedServiceCalls"];
const DECLARES_A_RECORDING_READER = new RegExp(`\\bfunction\\s+(?:${RECORDING_READERS.join("|")})\\s*[<(]`);
/**
 * A named function: `function name(`, or a `const`, `let` or `var` that holds
 * an arrow or a function expression (`name = (`, `name = async (`,
 * `name = function (`; a type annotation may hold `=>`; an arrow is confirmed
 * by the `=>` after its parameters).
 */
const DECLARES_A_FUNCTION =
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::(?:[^=;{}]|=>)*?)?=(?![=>])\s*(?:async\s*)?(function\b\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*)?(?:<[^>()]*>)?\s*\(/g;
/** The graph node of a recordings folder a file mentions (a string that holds its name), and of every file that uses recordings at all. */
const mentionNode = (name) => `mention:${name}`;
const USES_RECORDINGS = "recordings:any";
/** The graph node prefix of a path of the repository outside apps/api that a file of apps/api loads. */
const OUTSIDE = "repo:";
/** A string that climbs out of its folder (`../`); a template may start with `${__dirname}/`. */
const CLIMBING_STRING = /(["'`])((?:(?!\1)[^\n\\])*\.\.\/(?:(?!\1)[^\n\\])*)\1/g;
/** A string literal, for the folder names it mentions. */
const STRING_LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
/** Before a `/`, these start a regular expression literal, not a division. */
const REGEX_AFTER_PUNCTUATION = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", ">", "~", "^"]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const WORD_CHARACTER = /[A-Za-z0-9_$]/;
/**
 * Runtime imports: `import ... from`, `export ... from`, side-effect imports,
 * `import()`, `require()` and the jest module calls. A statement that starts
 * `import type` or `export type` is erased by swc and has no runtime edge.
 */
const FROM_IMPORT = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s*["']([^"'\n]+)["']/g;
const BARE_IMPORT = /(?:^|[\n;])\s*import\s*["']([^"'\n]+)["']/g;
const CALL_IMPORT =
  /\b(?:import|require|jest\.(?:mock|doMock|unmock|requireActual|requireMock))\s*\(\s*["']([^"'\n]+)["']/g;

const toPosix = (file) => file.split(path.sep).join("/");

/** The specs a run with no paths takes, in the runner's order: src, then test. */
export function fullSpecs(apiDir) {
  const { unit, e2e } = findMongoSpecs(apiDir);
  return [...unit, ...e2e].map(toPosix);
}

/**
 * The module folder of a path relative to apps/api: the nearest folder above
 * it, below src, that holds a `*.module.ts` file; with none, its first folder
 * under src (`src` for a file directly in src). Everything under test is one
 * folder, `test`. A nested folder with its own module file is a module of its
 * own. Null outside src and test.
 */
export function moduleFolderOf(apiPath, hasModuleFile) {
  if (apiPath.startsWith("test/")) return "test";
  if (!apiPath.startsWith("src/")) return null;
  const parts = apiPath.split("/");
  for (let end = parts.length - 1; end >= 2; end -= 1) {
    const folder = parts.slice(0, end).join("/");
    if (hasModuleFile(folder)) return folder;
  }
  return parts.length > 2 ? `src/${parts[1]}` : "src";
}

/** A cached "does this folder (relative to apps/api) hold a *.module.ts file?". */
export function moduleFileLookup(apiDir) {
  const cache = new Map();
  return (folder) => {
    if (!cache.has(folder)) {
      let found = false;
      try {
        found = readdirSync(path.join(apiDir, folder)).some((name) => name.endsWith(".module.ts"));
      } catch {
        found = false;
      }
      cache.set(folder, found);
    }
    return cache.get(folder);
  };
}

/** The runtime import specifiers in one source file, in order, without repeats. */
export function importSpecifiers(source) {
  const found = [];
  const add = (specifier) => {
    if (!found.includes(specifier)) found.push(specifier);
  };
  for (const match of source.matchAll(FROM_IMPORT)) {
    if (match[2]) continue; // import type / export type
    add(match[4]);
  }
  for (const match of source.matchAll(BARE_IMPORT)) add(match[1]);
  for (const match of source.matchAll(CALL_IMPORT)) add(match[1]);
  return found;
}

/**
 * The recordings folders one source file names by path, without repeats:
 * `test-support/recorded/<name>` and the path.join segments 'recorded',
 * '<name>'. The helper calls are read by helperCalls.
 */
export function recordingNames(source) {
  return [
    ...new Set([
      ...[...source.matchAll(NAMES_RECORDING)].map((match) => match[1]),
      ...[...source.matchAll(NAMES_RECORDING_SEGMENTS)].map((match) => match[3]),
    ]),
  ];
}

/** The recordings folder of a path relative to apps/api, or null: `src/test-support/recorded/<name>/...` (a file directly in the root is in none). */
function recordingsFolderOf(apiPath) {
  if (!apiPath.startsWith(RECORDED_ROOT)) return null;
  const parts = apiPath.slice(RECORDED_ROOT.length).split("/");
  return parts.length >= 2 && parts[0] !== "" ? parts[0] : null;
}

/** The index of the "/" that closes a regular expression literal opened at `start`, or -1 when the line ends first (a division). */
function regexClose(source, start) {
  let inClass = false;
  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\n") return -1;
    if (ch === "\\") {
      i += 1;
    } else if (inClass) {
      if (ch === "]") inClass = false;
    } else if (ch === "[") {
      inClass = true;
    } else if (ch === "/") {
      return i;
    }
  }
  return -1;
}

/**
 * `source` with the inside of every comment, string, template text and
 * regular expression literal turned into spaces (line breaks kept), so calls,
 * declarations and brackets can be read from what is left. The quotes stay
 * and every character keeps its index, so a string's value is read from
 * `source` at the same place. A `${...}` inside a template stays code.
 */
export function maskNonCode(source) {
  return blankOut(source, true);
}

/** `source` with its comments turned into spaces, and its strings kept: a comment names no recordings folder. */
function withoutComments(source) {
  return blankOut(source, false);
}

function blankOut(source, literalsToo) {
  const out = source.split("");
  const blankAll = (from, to) => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " ";
  };
  const blank = (from, to) => {
    if (literalsToo) blankAll(from, to);
  };
  const templates = []; // the brace depth outside each open `${`
  let depth = 0;
  let previous = ""; // the last code character that is not white space
  let word = ""; // the identifier or keyword that ends at `previous`, if one does
  // Template text from `from` (just past a backtick or the "}" that closes a
  // `${`) to the closing backtick or the next `${`; returns where code resumes.
  const templateText = (from) => {
    let j = from;
    while (j < source.length && source[j] !== "`" && !(source[j] === "$" && source[j + 1] === "{")) {
      j += source[j] === "\\" ? 2 : 1;
    }
    blank(from, Math.min(j, source.length));
    word = "";
    if (j >= source.length) return source.length;
    if (source[j] === "`") {
      previous = "`";
      return j + 1;
    }
    templates.push(depth);
    depth += 1;
    previous = "{";
    return j + 2;
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && (next === "/" || next === "*")) {
      const end = next === "/" ? source.indexOf("\n", i) : source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : next === "/" ? end : end + 2;
      blankAll(i, stop);
      i = stop;
    } else if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      blank(i + 1, Math.min(j, source.length));
      // An unterminated string ends at its line break.
      i = source[j] === ch ? j + 1 : j;
      previous = ch;
      word = "";
    } else if (ch === "`") {
      i = templateText(i + 1);
    } else if (ch === "}" && templates.length > 0 && templates.at(-1) === depth - 1) {
      templates.pop();
      depth -= 1;
      i = templateText(i + 1);
    } else if (ch === "/" && (word ? REGEX_AFTER_WORD.has(word) : REGEX_AFTER_PUNCTUATION.has(previous)) && regexClose(source, i) > 0) {
      // The slashes stay, and the flags after the closing one are read as code.
      const close = regexClose(source, i);
      blank(i + 1, close);
      i = close + 1;
      previous = "/";
      word = "";
    } else {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      if (WORD_CHARACTER.test(ch)) {
        word = i > 0 && WORD_CHARACTER.test(source[i - 1]) && word ? word + ch : ch;
        previous = ch;
      } else if (!/\s/.test(ch)) {
        word = "";
        previous = ch;
      }
      i += 1;
    }
  }
  return out.join("");
}

/** The index of the bracket that closes the one at `open`, in masked source; the source's length when it never closes. */
function closingBracket(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return masked.length;
}

/** Where an arrow's expression body that starts at `from` ends: a `;` or `,` outside brackets, or the bracket that closes around it. */
function expressionEnd(masked, from) {
  let depth = 0;
  for (let i = from; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === ",")) {
      return i;
    }
  }
  return masked.length;
}

/**
 * The arguments of the call whose brackets sit at `open` and `close` in a
 * masked source, split at its top-level commas: the text of each (read from
 * `source`, trimmed) and the index of its first character.
 */
function splitArguments(masked, source, open, close) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  const add = (end) => {
    const text = source.slice(start, end);
    args.push({ text: text.trim(), index: start + text.length - text.trimStart().length });
  };
  for (let i = open + 1; i < close; i += 1) {
    const ch = masked[i];
    if ("([{".includes(ch)) depth += 1;
    else if (")]}".includes(ch)) depth -= 1;
    else if (ch === "," && depth === 0) {
      add(i);
      start = i + 1;
    }
  }
  add(close);
  return args;
}

/**
 * The named functions of a masked source: each name, its first parameter
 * (null for a pattern, a rest parameter or none) and the span of its body. A
 * method, or a function whose type annotations hold brackets, is not found;
 * a helper missed that way only widens the selection (a forwarding it makes
 * then names every folder).
 */
function declaredFunctions(masked) {
  const found = [];
  for (const match of masked.matchAll(DECLARES_A_FUNCTION)) {
    const name = match[1] ?? match[2];
    const open = match.index + match[0].length - 1;
    const close = closingBracket(masked, open);
    const param = /^\s*([A-Za-z_$][\w$]*)\s*[:,)=?]/.exec(masked.slice(open + 1, close + 1))?.[1] ?? null;
    let body = close + 1;
    if (match[1] === undefined && match[3] === undefined) {
      // `name = (...)` is a function only when `=>` follows its parameters.
      const arrow = /^\s*(?::[^=;{}]*?)?=>\s*/.exec(masked.slice(body));
      if (!arrow) continue;
      body += arrow[0].length;
      if (masked[body] !== "{") {
        found.push({ name, param, start: body, end: expressionEnd(masked, body) });
        continue;
      }
    } else {
      body = masked.indexOf("{", body);
      if (body === -1) continue;
    }
    found.push({ name, param, start: body, end: closingBracket(masked, body) });
  }
  return found;
}

/**
 * The calls of `helpers` in one file, each with the kind of its first
 * argument: a string literal (and its value), an identifier (and its name),
 * or anything else. A declaration (`function useRecordedApp(`) or a
 * signature (`useRecordedApp(name: string`) is not a call.
 */
function helperCalls(source, masked, helpers) {
  if (helpers.size === 0) return [];
  const names = [...helpers].map((name) => name.replace(/[$\\]/g, "\\$&")).join("|");
  const calls = [];
  for (const match of masked.matchAll(new RegExp(`(?<![\\w$])(${names})\\s*\\(`, "g"))) {
    if (/\bfunction\s*\*?\s*$/.test(masked.slice(Math.max(0, match.index - 24), match.index))) continue;
    let at = match.index + match[0].length;
    while (at < masked.length && /\s/.test(masked[at])) at += 1;
    if (/^[A-Za-z_$][\w$]*\??\s*:/.test(masked.slice(at, at + 200))) continue;
    const call = { helper: match[1], index: match.index, kind: "other", value: null };
    const quote = masked[at];
    if (quote === "'" || quote === '"' || quote === "`") {
      const close = masked.indexOf(quote, at + 1);
      let after = close + 1;
      while (after < masked.length && /\s/.test(masked[after])) after += 1;
      const plain = !(quote === "`" && masked.slice(at, close).includes("${"));
      if (close !== -1 && plain && (masked[after] === "," || masked[after] === ")")) {
        call.kind = "literal";
        call.value = source.slice(at + 1, close);
      }
    } else {
      const identifier = /^([A-Za-z_$][\w$]*)\s*[,)]/.exec(masked.slice(at, at + 200));
      if (identifier) {
        call.kind = "identifier";
        call.value = identifier[1];
      }
    }
    calls.push(call);
  }
  return calls;
}

/**
 * The names a binding binds: a parameter list's entries (or one
 * declaration's), each up to its type annotation or default, destructuring
 * included (`[name, req]: Step` binds name and req; `model: { name: string }`
 * binds model).
 */
function boundNames(text) {
  const names = new Set();
  let depth = 0;
  let start = 0;
  let end = -1;
  const take = (to) => {
    for (const word of text.slice(start, end === -1 ? to : end).matchAll(/[A-Za-z_$][\w$]*/g)) names.add(word[0]);
  };
  // `<` and `>` are not counted: the `>` of an arrow type (`cb: (x) => void`)
  // would end the count early. A comma inside a generic then splits an entry,
  // which can only add names, so a rebinding is never missed.
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if ("([{".includes(ch)) depth += 1;
    else if (")]}".includes(ch)) depth -= 1;
    else if (depth === 0 && ch === ",") {
      take(i);
      start = i + 1;
      end = -1;
    } else if (depth === 0 && end === -1 && (ch === ":" || ch === "=")) {
      end = i;
    }
  }
  take(text.length);
  return names;
}

/** The block (`{` to `}`) of a masked source that holds `index`, innermost first; the whole source when none does. */
function enclosingBlock(masked, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (masked[i] === "}") depth += 1;
    else if (masked[i] === "{") {
      if (depth === 0) return { start: i, end: closingBracket(masked, i) };
      depth -= 1;
    }
  }
  return { start: 0, end: masked.length };
}

/**
 * The scopes of a masked source that bind names: each function's and
 * arrow's parameters over its body (`params`), each catch binding over its
 * block (`params`), and each const, let or var over the block that holds it
 * (`declaration`).
 */
function bindingScopes(masked) {
  const scopes = [];
  const bodyEnd = (start) => (masked[start] === "{" ? closingBracket(masked, start) : expressionEnd(masked, start));
  for (let i = 0; i < masked.length; i += 1) {
    if (masked[i] !== "(") continue;
    const close = closingBracket(masked, i);
    if (close >= masked.length) continue;
    let start = -1;
    const arrow = /^\s*(?::[^=;{}()]*?)?=>\s*/.exec(masked.slice(close + 1, close + 300));
    if (arrow) {
      start = close + 1 + arrow[0].length;
    } else if (/\b(?:function\b\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*(?:<[^>()]*>)?|catch)\s*$/.test(masked.slice(Math.max(0, i - 80), i))) {
      start = masked.indexOf("{", close + 1);
    }
    if (start >= 0) scopes.push({ kind: "params", binds: boundNames(masked.slice(i + 1, close)), start, end: bodyEnd(start) });
  }
  for (const match of masked.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>\s*/g)) {
    const start = match.index + match[0].length;
    scopes.push({ kind: "params", binds: new Set([match[1]]), start, end: bodyEnd(start) });
  }
  for (const match of masked.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*|[{[][^=;]*)/g)) {
    const block = enclosingBlock(masked, match.index);
    scopes.push({ kind: "declaration", binds: boundNames(match[1]), ...block });
  }
  return scopes;
}

/** Assigns or increments a name: `name = `, `name += `, `++name`, `name--`. */
const assigns = (name) =>
  new RegExp(
    `(?<![\\w$.])${name}\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|\\?\\?|&&|\\|\\|)?=(?![=>])|(?:\\+\\+|--)\\s*${name}(?![\\w$])|(?<![\\w$.])${name}\\s*(?:\\+\\+|--)`,
    "g",
  );

/**
 * The function whose own first parameter a call passes on: of the named
 * functions whose bodies hold the call, the innermost whose first parameter
 * is the call's identifier. Null when there is none (the call passes a
 * variable or a constant), when a scope inside that function that holds the
 * call binds the name again, or when the function assigns its parameter: a
 * call that may not pass the parameter as it came is not a forwarding, so it
 * names every folder, which only widens the selection.
 */
function forwardingFunction(functions, call, masked, scopes) {
  let owner = null;
  for (const fn of functions) {
    if (fn.start <= call.index && call.index <= fn.end && fn.param === call.value) {
      if (owner === null || fn.start > owner.start) owner = fn;
    }
  }
  if (owner === null) return null;
  const inner = scopes().filter(
    (scope) => scope.binds.has(call.value) && scope.start >= owner.start && scope.end <= owner.end && !(scope.kind === "params" && scope.start === owner.start),
  );
  if (inner.some((scope) => scope.start <= call.index && call.index <= scope.end)) return null;
  const name = call.value.replace(/[$\\]/g, "\\$&");
  for (const match of masked.slice(owner.start, owner.end + 1).matchAll(assigns(name))) {
    const at = owner.start + match.index;
    if (!inner.some((scope) => scope.start <= at && at <= scope.end)) return null;
  }
  return owner;
}

/**
 * The named functions that join their own first parameter onto the recordings
 * root themselves: a path call (`join`, `resolve` or a local alias) with a
 * string whose last segment is `recorded` ('../../test-support/recorded'),
 * then, as the very next argument, the function's first parameter, which the
 * function never binds again or assigns (forwardingFunction). Such a function
 * reads recordings folder <its first argument> as useRecordedApp does, with no
 * other helper behind it: useIdentityApp (src/admin/testing/
 * admin-identity-recording.ts) boots its own app and joins `name` onto the
 * root in place of calling useRecordedApp. A join of any other argument (a
 * constant, a second parameter, a value after another segment) is not one.
 */
function rootJoiningFunctions(source, masked, functions, scopes) {
  const owners = new Set();
  for (const match of masked.matchAll(pathCallPattern(pathAliases(masked)))) {
    const open = match.index + match[0].length - 1;
    const args = splitArguments(masked, source, open, closingBracket(masked, open));
    for (let i = 0; i + 1 < args.length; i += 1) {
      const root = PLAIN_STRING.exec(args[i].text)?.[2];
      const name = args[i + 1];
      if (root === undefined || !RECORDINGS_ROOT_SEGMENT.test(root)) continue;
      const owner = forwardingFunction(functions, { index: name.index, value: name.text }, masked, scopes);
      if (owner !== null) owners.add(owner);
    }
  }
  return owners;
}

/**
 * The names a file calls the recording-name helpers by: each helper, and
 * each local alias (`import { useRecordedApp as boot }`,
 * `const { useRecordedApp: boot } = require(...)`).
 */
function helperNamesIn(masked, helpers) {
  const names = new Set(helpers);
  for (const match of masked.matchAll(/\bimport\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}|\{([^}]*)\}\s*=\s*(?:await\s+)?(?:require|import)\s*\(/g)) {
    for (const part of (match[1] ?? match[2]).split(",")) {
      const alias = /^\s*([A-Za-z_$][\w$]*)\s*(?:\bas\b|:)\s*([A-Za-z_$][\w$]*)\s*$/.exec(part);
      if (alias && helpers.has(alias[1])) names.add(alias[2]);
    }
  }
  return names;
}

/**
 * The recording-name helpers, each with the files where it passes its first
 * parameter on: ROOT_NAME_HELPER, every named function that joins its own
 * first parameter onto the recordings root itself (rootJoiningFunctions), and
 * every named function whose body passes its own first parameter on as the
 * first argument of a recording-name helper, until no new one turns up.
 * `sources` maps each code file to its text; `parse(file)` gives its mask and
 * named functions.
 */
function recordingNameHelpers(sources, parse) {
  const helpers = new Map([[ROOT_NAME_HELPER, new Set()]]);
  for (const [file, source] of sources) {
    if (!ROOT_THEN_AN_ARGUMENT.test(source)) continue;
    const { masked, functions, scopes } = parse(file);
    for (const owner of rootJoiningFunctions(source, masked, functions, scopes)) {
      if (!helpers.has(owner.name)) helpers.set(owner.name, new Set());
      helpers.get(owner.name).add(file);
    }
  }
  for (let grew = true; grew; ) {
    grew = false;
    const names = new Set(helpers.keys());
    for (const [file, source] of sources) {
      if (![...names].some((name) => source.includes(name))) continue;
      const { masked, functions, scopes } = parse(file);
      for (const call of helperCalls(source, masked, helperNamesIn(masked, names))) {
        if (call.kind !== "identifier") continue;
        const owner = forwardingFunction(functions, call, masked, scopes);
        if (owner === null) continue;
        if (!helpers.has(owner.name)) {
          helpers.set(owner.name, new Set());
          grew = true;
        }
        helpers.get(owner.name).add(file);
      }
    }
  }
  return helpers;
}

/** Every file under a folder of apps/api, as paths relative to apps/api; node_modules left out. */
function listFiles(apiDir, folder) {
  const out = [];
  const visit = (relative) => {
    let entries;
    try {
      entries = readdirSync(path.join(apiDir, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") visit(child);
      } else if (entry.isFile()) {
        out.push(child);
      }
    }
  };
  visit(folder);
  return out.sort();
}

/**
 * Resolves an import specifier of `fromFile` to a file of apps/api, or null
 * (a package, or nothing there). `src/...` is the jest moduleNameMapper of
 * both set-ups (apps/api/src).
 */
export function resolveImport(specifier, fromFile, fileExists) {
  let base;
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  } else if (specifier.startsWith("src/")) {
    base = specifier;
  } else {
    return null;
  }
  if (base.startsWith("../") || base === "..") return null;
  if (fileExists(base)) return base;
  for (const suffix of RESOLVE_SUFFIXES) {
    if (fileExists(base + suffix)) return base + suffix;
  }
  return null;
}

const isDirectory = (file) => {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
};

/** A repository path as it is, or with the first of RESOLVE_SUFFIXES that names a file; null when none does. */
function existingRepoFile(repoRoot, repoPath) {
  return [repoPath, ...RESOLVE_SUFFIXES.map((suffix) => `${repoPath}${suffix}`)].find((candidate) => isFile(path.join(repoRoot, candidate))) ?? null;
}

/** A base joined with segments and normalised: `.` is the repository root, and a path above it starts with `..`. */
function normalPath(base, segments) {
  return path.posix.normalize(path.posix.join(base, ...segments, ".")).replace(/\/$/, "") || ".";
}

/** The import specifiers of a source that only `import type` or `export type` names (swc erases them). */
function typeOnlySpecifiers(source, runtime) {
  const found = new Set();
  for (const match of source.matchAll(FROM_IMPORT)) if (match[2] && !runtime.includes(match[4])) found.add(match[4]);
  return found;
}

/** The local names a file gives `join` and `resolve` (`import { join as joinPath }`, `const { resolve: r } = require('node:path')`). */
function pathAliases(masked) {
  const aliases = new Set();
  for (const match of masked.matchAll(/\bimport\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}|\{([^}]*)\}\s*=\s*(?:await\s+)?(?:require|import)\s*\(/g)) {
    for (const part of (match[1] ?? match[2]).split(",")) {
      const alias = /^\s*(join|resolve)\s*(?:\bas\b|:)\s*([A-Za-z_$][\w$]*)\s*$/.exec(part);
      if (alias) aliases.add(alias[2]);
    }
  }
  return [...aliases];
}

/**
 * The paths a code file names, as a map from each repository path to whether
 * it is a folder, for paths the planner can place:
 *   - a string that climbs out of its folder (`require(resolve(__dirname,
 *     '../../../../scripts/x.cjs'))`, `import ... from '../../../../x'`),
 *     resolved against the file's own folder as `__dirname` and a relative
 *     import read it; a template is cut at its first `${...}` to a folder;
 *   - a path call (`join(` or `resolve(`, with or without `path.`) whose
 *     first argument is `__dirname` (the file's folder), `process.cwd()` or a
 *     relative string (apps/api, the folder jest runs in), followed by
 *     string segments: `resolve(__dirname, '..', '..', 'scripts', 'x.cjs')`,
 *     `resolve('../../scripts/x.cjs')`. At the first argument that is not a
 *     string, the path so far is a folder;
 *   - a path call, a template or a concatenation that starts from a path
 *     constant: a name bound to `__dirname`, `process.cwd()` or a path call
 *     with string segments only, in the same file (`const REPO_ROOT =
 *     resolve(__dirname, '../../../..')`, then `join(REPO_ROOT, 'docs',
 *     'x.json')`, `${REPO_ROOT}/docs/x.json` or `REPO_ROOT + '/docs/x.json'`).
 * Each names a file (as it is, or with a jest suffix), a folder (every file
 * under it), or a path that names nothing, which stays a file name. Paths
 * outside the repository, and strings only an `import type` names, are left
 * out. `repoFile` is the file's path relative to the repository.
 */
function namedPaths({ text, source, masked, repoFile, specifiers, typeOnly, repoRoot }) {
  const found = new Map();
  const workingFolder = API_PREFIX.slice(0, -1);
  // `existing`: only a path the tree holds (a guess, such as a string read
  // from the working folder, must not leave a node that names nothing).
  const place = (base, segments, folder, existing = false) => {
    const resolved = normalPath(base, segments);
    if (resolved === ".." || resolved.startsWith("../")) return;
    const isFolder = isDirectory(path.join(repoRoot, resolved));
    if (folder || isFolder) {
      if (isFolder || !existing) found.set(resolved, true);
      return;
    }
    const file = existingRepoFile(repoRoot, resolved);
    if (file !== null) found.set(file, false);
    else if (!existing) found.set(resolved, false);
  };
  const here = path.posix.dirname(repoFile);
  const calls = [...masked.matchAll(pathCallPattern(pathAliases(masked)))].filter(
    // require.resolve reads its path from the file, as a climbing string does.
    (match) => !/\brequire\s*\.\s*$/.test(masked.slice(Math.max(0, match.index - 12), match.index)),
  );
  const callSpans = calls.map((match) => {
    const open = match.index + match[0].length - 1;
    return [open, closingBracket(masked, open)];
  });
  for (const match of text.matchAll(CLIMBING_STRING)) {
    if (typeOnly.has(match[2])) continue;
    const fromDirname = /^\$\{__dirname\}/.test(match[2]);
    let value = match[2].replace(/^\$\{__dirname\}\/?/, "");
    const template = value.includes("${");
    if (template) value = value.slice(0, value.indexOf("${")).replace(/[^/]*$/, "");
    // A path, not prose or code that happens to hold `../`.
    if (/[\s'"`;]/.test(value)) continue;
    place(here, [value], template);
    // A bare string (no import names it, no path call holds it) may be read
    // from the working folder: `readFileSync('../../docs/x.json')`.
    const inCall = callSpans.some(([open, close]) => open < match.index && match.index < close);
    if (!fromDirname && !inCall && !specifiers.includes(match[2]) && !typeOnly.has(match[2])) place(workingFolder, [value], template, true);
  }
  // Each path call's arguments, split at its top-level commas.
  const callArgs = callSpans.map(([open, close]) => splitArguments(masked, source, open, close).map(({ text: arg }) => arg));
  const literal = (arg) => PLAIN_STRING.exec(arg)?.[2] ?? null;
  // Path constants: each name a declaration binds to `__dirname`,
  // `process.cwd()` or a path call read below with string segments only,
  // with every path it may hold (a name bound twice, in two scopes, keeps
  // both). A later path call, template or concatenation that starts from the
  // name is read from those paths, so a path built from an anchor is still
  // placed: `join(REPO_ROOT, 'docs', 'x.json')`.
  const constants = new Map();
  const bind = (name, base, segments) => {
    const value = normalPath(base, segments);
    if (value === ".." || value.startsWith("../")) return;
    if (!constants.has(name)) constants.set(name, new Set());
    constants.get(name).add(value);
  };
  for (const match of masked.matchAll(BINDS_A_BASE)) bind(match[1], match[2] === "__dirname" ? here : workingFolder, []);
  // A call's bases (the folders its first argument may be) and segments.
  const read = (args) => {
    let bases;
    let rest = args.slice(1);
    if (args[0] === "__dirname") bases = [here];
    else if (/^process\s*\.\s*cwd\s*\(\s*\)$/.test(args[0])) bases = [workingFolder];
    else if (literal(args[0])?.startsWith(".")) {
      bases = [workingFolder];
      rest = args;
    } else if (constants.has(args[0])) {
      bases = [...constants.get(args[0])];
    } else {
      return null;
    }
    const segments = [];
    let computed = false;
    for (const arg of rest.filter(Boolean)) {
      const value = literal(arg);
      if (value === null) {
        computed = true;
        break;
      }
      segments.push(value);
    }
    return { bases, segments, computed };
  };
  // In source order, so a constant can be built from an earlier one.
  for (const [index, match] of calls.entries()) {
    const declared = DECLARES_A_CONSTANT.exec(masked.slice(Math.max(0, match.index - 160), match.index));
    const call = declared && read(callArgs[index]);
    if (call && !call.computed) for (const base of call.bases) bind(declared[1], base, call.segments);
  }
  // With every constant known, so a use before its declaration counts too.
  for (const args of callArgs) {
    const call = read(args);
    if (call === null) continue;
    for (const base of call.bases) {
      // Under the file's own folder a path stays in its module folder; a
      // working-folder path, a climb or a computed part can lead anywhere.
      if (base !== here || call.computed || call.segments.some((segment) => segment.includes(".."))) place(base, call.segments, call.computed);
    }
  }
  if (constants.size > 0) {
    const names = [...constants.keys()].map((name) => name.replace(/[$\\]/g, "\\$&")).join("|");
    // `${NAME}/docs/x.json`: the text after the name; at a further `${...}`
    // the path so far is a folder.
    for (const match of text.matchAll(new RegExp(`\`\\$\\{\\s*(${names})\\s*\\}((?:[^\`\\\\$]|\\$(?!\\{))*)(\\$\\{)?`, "g"))) {
      const folder = match[3] !== undefined;
      for (const base of constants.get(match[1])) place(base, [folder ? match[2].replace(/[^/]*$/, "") : match[2]], folder);
    }
    // NAME + '/docs/x.json'; at a further `+` the path so far is a folder.
    for (const match of text.matchAll(new RegExp(`(?<![\\w$.])(${names})\\s*\\+\\s*(["'\`])((?:(?!\\2)[^\\\\\\n$])*)\\2(\\s*\\+)?`, "g"))) {
      const folder = match[4] !== undefined;
      for (const base of constants.get(match[1])) place(base, [folder ? match[3].replace(/[^/]*$/, "") : match[3]], folder);
    }
  }
  return found;
}

/**
 * The dependency graph of apps/api's src and test folders.
 *   dependents  reversed edges: for each node, the nodes that depend on it.
 *               A file depends on what it imports at runtime; on the node of
 *               each recordings folder it names, of every folder when it
 *               names one by a non-literal name, and of each folder a string
 *               of it mentions when it uses recordings; and on each path it
 *               names (namedPaths): a file of apps/api, or the node of a
 *               folder (in or outside apps/api) or of a file outside it. An
 *               outside file that runs depends on the folder that holds it,
 *               and a code one also on the paths it names;
 *   imports     each file's runtime imports;
 *   folders     the recordings folders each file names by literal;
 *   helpers     the recording-name helpers (recordingNameHelpers);
 *   readers     the files that declare a recording reader;
 *   paths       each path node, with its repository path and whether it is
 *               a folder.
 */
export function apiGraph(apiDir) {
  const repoRoot = path.resolve(apiDir, "../..");
  const files = [...listFiles(apiDir, "src"), ...listFiles(apiDir, "test")];
  const known = new Set(files);
  const fileExists = (relative) => known.has(relative);
  const dependents = new Map();
  const imports = new Map();
  const folders = new Map();
  const paths = new Map();
  const addEdge = (from, to) => {
    if (!dependents.has(to)) dependents.set(to, new Set());
    dependents.get(to).add(from);
  };
  const names = (file) => {
    if (!folders.has(file)) folders.set(file, new Set());
    return folders.get(file);
  };
  const folderNames = new Set(files.map(recordingsFolderOf).filter((name) => name !== null));
  const sources = new Map();
  const plain = new Map();
  const commentFree = (file) => {
    if (!plain.has(file)) plain.set(file, withoutComments(sources.get(file)));
    return plain.get(file);
  };
  const parsed = new Map();
  const parse = (file) => {
    if (!parsed.has(file)) {
      const masked = maskNonCode(sources.get(file));
      let scopes = null;
      parsed.set(file, { masked, functions: declaredFunctions(masked), scopes: () => (scopes ??= bindingScopes(masked)) });
    }
    return parsed.get(file);
  };
  const readers = [];
  const rootWithoutFolder = new Set();
  const pending = [];
  const addPath = (from, repoPath, folder) => {
    const node = `${OUTSIDE}${folder ? (repoPath === "." ? "" : `${repoPath}/`) : repoPath}`;
    if (!paths.has(node)) {
      paths.set(node, { path: node.slice(OUTSIDE.length), folder });
      if (!folder && RUNS.test(repoPath) && isFile(path.join(repoRoot, repoPath))) pending.push(repoPath);
    }
    addEdge(from, node);
  };
  // A path a file names. In apps/api: a file is an edge to that file, and a
  // folder below a folder of src or test (another module's fixtures) is a
  // path node. apps/api, src and test themselves are anchors that code builds
  // other paths from (`API_DIR = resolve(__dirname, '../../..')`, a runtime
  // data folder under process.cwd()), and any other file of apps/api takes
  // the full list. Outside apps/api: a path node.
  const addNamedPath = (from, repoPath, folder) => {
    if (`${repoPath}/`.startsWith(API_PREFIX)) {
      const apiPath = repoPath.slice(API_PREFIX.length);
      // The recordings root and its folders have rules of their own (RECORDINGS).
      if (`${apiPath}/`.startsWith(RECORDED_ROOT)) return;
      if (!folder) {
        if (known.has(apiPath) && apiPath !== from) addEdge(from, apiPath);
      } else if (/^(?:src|test)\/[^/]+/.test(apiPath)) {
        addPath(from, repoPath, true);
      }
    } else if (!(folder && (repoPath === "." || API_PREFIX.startsWith(`${repoPath}/`)))) {
      // The repository root and apps/ are anchors as well (REPO_ROOT).
      addPath(from, repoPath, folder);
    }
  };
  for (const file of files) {
    if (!CODE_FILE.test(file)) continue;
    const source = readFileSync(path.join(apiDir, file), "utf8");
    sources.set(file, source);
    const specifiers = importSpecifiers(source);
    const targets = new Set();
    for (const specifier of specifiers) {
      const target = resolveImport(specifier, file, fileExists);
      if (target && target !== file) targets.add(target);
    }
    imports.set(file, targets);
    for (const target of targets) addEdge(file, target);
    if (source.includes("recorded")) {
      for (const name of recordingNames(commentFree(file))) names(file).add(name);
      if (ROOT_WITHOUT_FOLDER.test(commentFree(file))) rootWithoutFolder.add(file);
    }
    // Only a string with one more `../` than the file is deep under apps/api,
    // or a path call from `__dirname` or the working folder, can name a path
    // elsewhere.
    if (source.includes("../".repeat(file.split("/").length)) || /__dirname|process\s*\.\s*cwd|(?:resolve|join)\s*\(\s*["'`]\.|["'`]\.\.\/\.\.\//.test(source)) {
      const named = namedPaths({
        text: commentFree(file),
        source,
        masked: parse(file).masked,
        repoFile: `${API_PREFIX}${file}`,
        specifiers,
        typeOnly: typeOnlySpecifiers(source, specifiers),
        repoRoot,
      });
      for (const [repoPath, folder] of named) addNamedPath(file, repoPath, folder);
    }
    if (DECLARES_A_RECORDING_READER.test(source)) readers.push(file);
  }
  // An outside file that runs depends on every file beside it (it may read
  // any of them by a path no rule reads); a code file also on the paths it
  // names, its relative imports among them (one beside it is in its folder,
  // one above it climbs). Until no outside file is new.
  while (pending.length > 0) {
    const from = pending.shift();
    const node = `${OUTSIDE}${from}`;
    addPath(node, path.posix.dirname(from), true);
    if (!CODE_FILE.test(from)) continue;
    const source = readFileSync(path.join(repoRoot, from), "utf8");
    const specifiers = importSpecifiers(source);
    const named = namedPaths({
      text: withoutComments(source),
      source,
      masked: maskNonCode(source),
      repoFile: from,
      specifiers,
      typeOnly: typeOnlySpecifiers(source, specifiers),
      repoRoot,
    });
    for (const [repoPath, folder] of named) addNamedPath(node, repoPath, folder);
  }
  const helpers = recordingNameHelpers(sources, parse);
  const helperNames = new Set(helpers.keys());
  const everyFolder = new Set(rootWithoutFolder);
  for (const [file, source] of sources) {
    if (![...helperNames].some((name) => source.includes(name))) continue;
    const { masked, functions, scopes } = parse(file);
    for (const call of helperCalls(source, masked, helperNamesIn(masked, helperNames))) {
      if (call.kind === "literal") {
        names(file).add(call.value.split("/")[0]);
      } else if (!(call.kind === "identifier" && forwardingFunction(functions, call, masked, scopes) !== null)) {
        everyFolder.add(file);
      }
    }
  }
  // The files that use recordings: the readers and every file that imports
  // one, the files that name a folder or every folder, and the files that
  // name the recordings root. In them, a string that holds a folder's name
  // mentions that folder: a binding in a form the rules above do not read is
  // still seen, as long as the name is written somewhere in such a file.
  const uses = new Set(readers);
  for (const reader of readers) {
    for (const node of dependentsOf(dependents, reader)) if (sources.has(node)) uses.add(node);
  }
  for (const [file, named] of folders) if (named.size > 0) uses.add(file);
  for (const file of everyFolder) uses.add(file);
  for (const [file, source] of sources) {
    if (source.includes("recorded") && NAMES_RECORDINGS_ROOT.test(commentFree(file))) uses.add(file);
  }
  for (const file of uses) {
    addEdge(file, USES_RECORDINGS);
    for (const match of commentFree(file).matchAll(STRING_LITERAL)) {
      for (const part of match[2].split("/")) {
        if (folderNames.has(part) && !folders.get(file)?.has(part)) addEdge(file, mentionNode(part));
      }
    }
  }
  for (const [file, named] of folders) {
    for (const name of named) addEdge(file, recordingsFolderNode(name));
  }
  for (const file of everyFolder) addEdge(file, EVERY_RECORDINGS_FOLDER);
  return { dependents, imports, folders, helpers, readers, paths };
}

/** Every node that depends on `start`, directly or through others (breadth-first over `dependents`), without `start`. */
function dependentsOf(dependents, start) {
  const seen = new Set([start]);
  let frontier = [start];
  while (frontier.length > 0) {
    const next = [];
    for (const current of frontier) {
      for (const dependent of dependents.get(current) ?? []) {
        if (seen.has(dependent)) continue;
        seen.add(dependent);
        next.push(dependent);
      }
    }
    frontier = next;
  }
  seen.delete(start);
  return seen;
}

/**
 * The specs that the changed files select, with why, in the order of
 * `specs`, and the plan's notes. `changed` holds the changed paths under
 * apps/api (relative to it), `outside` the others (relative to the
 * repository). `graph` is apiGraph's result.
 */
export function selectAffected({ specs, changed, outside = [], graph, hasModuleFile }) {
  const { dependents } = graph;
  const reasons = new Map();
  const note = (spec, reason) => {
    if (!reasons.has(spec)) reasons.set(spec, []);
    const list = reasons.get(spec);
    if (!list.includes(reason) && list.length < 3) list.push(reason);
  };
  const notes = [];
  const specSet = new Set(specs);
  const specsDependingOn = (start) => [...dependentsOf(dependents, start)].filter((node) => specSet.has(node));
  // Every spec that calls a recording helper: it uses recordings itself, or
  // through a file it imports.
  let helperSpecs = null;
  const recordingHelperSpecs = () => {
    helperSpecs ??= new Set(specsDependingOn(USES_RECORDINGS));
    return helperSpecs;
  };
  // A changed file under a folder a file names by path, or outside apps/api
  // at a path one names.
  for (const [file, repoPath] of [...changed.map((apiPath) => [apiPath, `${API_PREFIX}${apiPath}`]), ...outside.map((other) => [other, other])]) {
    for (const [node, target] of graph.paths) {
      const loads = target.folder
        ? repoPath.startsWith(target.path)
        : repoPath === target.path || RESOLVE_SUFFIXES.some((suffix) => repoPath === `${target.path}${suffix}`);
      if (loads) for (const spec of specsDependingOn(node)) note(spec, `depends on ${file}`);
    }
  }
  const changedModules = new Map();
  for (const file of changed) {
    const folder = moduleFolderOf(file, hasModuleFile);
    if (folder && !changedModules.has(folder)) changedModules.set(folder, file);
  }
  for (const spec of specs) {
    const folder = moduleFolderOf(spec, hasModuleFile);
    if (folder && changedModules.has(folder)) {
      note(spec, `module folder ${folder} (${changedModules.get(folder)})`);
    }
  }
  for (const file of changed) {
    if (specSet.has(file)) note(file, "the spec itself changed");
    for (const spec of specsDependingOn(file)) note(spec, `depends on ${file}`);
    const folder = recordingsFolderOf(file);
    if (folder === null) continue;
    const named = specsDependingOn(recordingsFolderNode(folder));
    for (const spec of named) note(spec, `recordings folder ${folder} (${file})`);
    for (const spec of specsDependingOn(EVERY_RECORDINGS_FOLDER)) note(spec, `names every recordings folder (${file})`);
    for (const spec of specsDependingOn(mentionNode(folder))) note(spec, `mentions recordings folder ${folder} (${file})`);
    if (named.length === 0) {
      const helpers = recordingHelperSpecs();
      for (const spec of specs) if (helpers.has(spec)) note(spec, `calls a recording helper; no spec names recordings folder ${folder} (${file})`);
      const line = `No spec names recordings folder ${folder}, so every spec that calls a recording helper is selected (${helpers.size}).`;
      if (!notes.includes(line)) notes.push(line);
    }
  }
  return {
    selected: specs.filter((spec) => reasons.has(spec)).map((spec) => ({ spec, reasons: reasons.get(spec) })),
    notes,
  };
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: scrubGitEnv(),
  });
}

/**
 * The files the checkout changes against `base`, as repo-relative paths: the
 * tracked files whose working-tree content differs from the merge base
 * (renames as a deletion and an addition), and the untracked files that
 * .gitignore does not hide. Returns the merge base too.
 */
export function changedFiles(repoRoot, base) {
  const mergeBase = git(["merge-base", base, "HEAD"], repoRoot).trim();
  const tracked = git(["diff", "--no-renames", "--name-only", mergeBase], repoRoot);
  const untracked = git(["ls-files", "--others", "--exclude-standard"], repoRoot);
  const files = new Set(
    `${tracked}\n${untracked}`
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  return { mergeBase, files: [...files].sort() };
}

/** The workflow, and the files that decide how its jobs run the specs. */
const WORKFLOW = ".depot/workflows/mongo-specs.yml";
const PIPELINE_FILES = [
  "scripts/api-jest-specs.mjs",
  "scripts/mongo-test-replset.mjs",
  "scripts/ci/mongo-specs.mjs",
  WORKFLOW,
];
/** The root files that decide what `npm ci` installs. */
const INSTALL_FILES = ["package.json", "package-lock.json", ".npmrc"];
/**
 * The jest configs of the runner's two set-ups: `npm test` reads the `jest`
 * key of apps/api/package.json, and `npm run test:e2e` passes
 * `--config ./test/jest-e2e.json` (the workflow test checks both scripts).
 */
const JEST_CONFIGS = [
  { file: "apps/api/package.json", key: "jest" },
  { file: "apps/api/test/jest-e2e.json", key: null },
];

const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

/** jest's default moduleFileExtensions, for a config that sets none. */
const JEST_DEFAULT_EXTENSIONS = ["js", "mjs", "cjs", "jsx", "ts", "tsx", "json", "node"];

/**
 * The files the jest configs load without an import, as repo-relative paths,
 * each with where its config names it: every string in a config, at any
 * depth, that names an existing file of the repository once `<rootDir>` is
 * replaced and a relative path is resolved against rootDir (or the config's
 * own folder), as it is or with one of the config's moduleFileExtensions (as
 * jest resolves `<rootDir>/setup` to `setup.ts`). A string that names no file
 * (a package such as @swc/jest or node, a regular expression, a
 * `<rootDir>/$1` mapping) is left out.
 */
export function jestLoadedFiles(repoRoot) {
  const found = new Map();
  for (const { file, key } of JEST_CONFIGS) {
    const parsed = readJson(path.join(repoRoot, file));
    const config = key ? parsed?.[key] : parsed;
    if (!config || typeof config !== "object") continue;
    const configDir = path.dirname(path.join(repoRoot, file));
    const rootDir = path.resolve(configDir, typeof config.rootDir === "string" ? config.rootDir : ".");
    const extensions = Array.isArray(config.moduleFileExtensions) ? config.moduleFileExtensions : JEST_DEFAULT_EXTENSIONS;
    const visit = (value, where) => {
      if (typeof value === "string") {
        const text = value.replaceAll("<rootDir>", rootDir);
        const bases = [path.resolve(rootDir, text), path.resolve(configDir, text)];
        for (const candidate of [...bases, ...bases.flatMap((base) => extensions.map((extension) => `${base}.${extension}`))]) {
          const relative = toPosix(path.relative(repoRoot, candidate));
          if (relative.startsWith("../") || path.isAbsolute(relative) || !isFile(candidate)) continue;
          if (!found.has(relative)) found.set(relative, `${file} ${where}`);
        }
      } else if (Array.isArray(value)) {
        value.forEach((item, index) => visit(item, `${where}[${index}]`));
      } else if (value && typeof value === "object") {
        for (const [name, item] of Object.entries(value)) visit(item, where ? `${where}.${name}` : name);
      }
    };
    visit(config, key ?? "");
  }
  return found;
}

/** The local actions (`uses: ./...`) a workflow file names, as repo-relative folders. */
function localActions(repoRoot, workflow) {
  const file = path.join(repoRoot, workflow);
  if (!existsSync(file)) return [];
  const found = new Set();
  for (const match of readFileSync(file, "utf8").matchAll(/^[ \t-]*uses:\s*["']?\.\/([^\s#"']+)/gm)) {
    found.add(match[1].replace(/\/+$/, ""));
  }
  return [...found].sort();
}

/**
 * The workspace packages a workspace depends on, directly or through another
 * workspace package, as [folder, name] pairs: the root package.json's
 * `workspaces` (a trailing `/*` lists a folder), matched by package name
 * against dependencies, devDependencies, optionalDependencies and
 * peerDependencies.
 */
function workspaceDependencies(repoRoot, workspace) {
  const root = readJson(path.join(repoRoot, "package.json"));
  const patterns = Array.isArray(root?.workspaces) ? root.workspaces : root?.workspaces?.packages ?? [];
  const byName = new Map();
  for (const pattern of patterns) {
    const folders = pattern.endsWith("/*")
      ? (() => {
          const parent = pattern.slice(0, -2);
          try {
            return readdirSync(path.join(repoRoot, parent), { withFileTypes: true })
              .filter((entry) => entry.isDirectory())
              .map((entry) => `${parent}/${entry.name}`);
          } catch {
            return [];
          }
        })()
      : [pattern];
    for (const folder of folders) {
      const manifest = readJson(path.join(repoRoot, folder, "package.json"));
      if (typeof manifest?.name === "string") byName.set(manifest.name, { folder, manifest });
    }
  }
  const dependsOn = (manifest) =>
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((field) => Object.keys(manifest?.[field] ?? {}));
  const found = new Map();
  const start = readJson(path.join(repoRoot, workspace, "package.json"));
  const queue = dependsOn(start);
  while (queue.length > 0) {
    const name = queue.shift();
    const entry = byName.get(name);
    if (!entry || found.has(entry.folder) || entry.folder === workspace) continue;
    found.set(entry.folder, name);
    queue.push(...dependsOn(entry.manifest));
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b));
}

/** The files of apps/api `file` (relative to apps/api) imports, directly or through others. */
function importsOf(graph, file) {
  const seen = new Set([file]);
  const queue = [file];
  while (queue.length > 0) {
    for (const target of graph.imports.get(queue.shift()) ?? []) {
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  seen.delete(file);
  return seen;
}

/**
 * The changed files (repo-relative) that take the full list, each with why,
 * in the order given: the files specs can depend on without importing them
 * (see WHICH SPECS). `graph` is apiGraph's result, for the files a
 * jest-loaded file imports.
 */
export function fullListTriggers({ repoRoot, changed, graph }) {
  const inputs = new Map();
  for (const file of PIPELINE_FILES) inputs.set(file, "the runner, the planner or the workflow");
  for (const file of INSTALL_FILES) inputs.set(file, `the root ${file}, which decides what npm ci installs`);
  const loaded = jestLoadedFiles(repoRoot);
  for (const [file, where] of loaded) inputs.set(file, `loaded by ${where} without an import`);
  for (const [file] of loaded) {
    if (!file.startsWith(API_PREFIX)) continue;
    for (const imported of importsOf(graph, file.slice(API_PREFIX.length))) {
      if (!inputs.has(`${API_PREFIX}${imported}`)) inputs.set(`${API_PREFIX}${imported}`, `imported by ${file}, which a jest config loads`);
    }
  }
  const folders = [
    ...localActions(repoRoot, WORKFLOW).map((folder) => [`${folder}/`, `${folder}, a local action the workflow uses`]),
    ...workspaceDependencies(repoRoot, "apps/api").map(([folder, name]) => [`${folder}/`, `${folder}, the workspace package ${name} that apps/api depends on`]),
  ];
  const triggers = [];
  for (const file of changed) {
    let reason = inputs.get(file);
    if (!reason && file.startsWith(API_PREFIX) && !/^apps\/api\/(src|test)\//.test(file)) {
      reason = "under apps/api outside src and test (its build, test or dependency set-up)";
    }
    reason ??= folders.find(([prefix]) => file.startsWith(prefix))?.[1];
    if (reason) triggers.push({ file, reason });
  }
  return triggers;
}

/**
 * The shard weight of a spec: its own bytes, plus the bytes of every
 * recordings folder it or a file it imports (directly or through others)
 * names by literal (a recorded spec's time goes on the steps it replays,
 * which live there). No timing table exists. `graph` is apiGraph's result.
 */
function specWeights(apiDir, specs, graph) {
  const sizeOf = (relative) => {
    try {
      return statSync(path.join(apiDir, relative)).size;
    } catch {
      return 0;
    }
  };
  const folderBytes = new Map();
  const recordingsBytes = (name) => {
    if (!folderBytes.has(name)) {
      const files = listFiles(apiDir, `${RECORDED_ROOT}${name}`);
      folderBytes.set(name, files.reduce((sum, file) => sum + sizeOf(file), 0));
    }
    return folderBytes.get(name);
  };
  const weights = new Map();
  for (const spec of specs) {
    const names = new Set();
    for (const file of [spec, ...importsOf(graph, spec)]) {
      for (const name of graph.folders.get(file) ?? []) names.add(name);
    }
    let weight = sizeOf(spec);
    for (const name of names) weight += recordingsBytes(name);
    weights.set(spec, weight);
  }
  return weights;
}

/**
 * Splits specs into at most `total` shards (never more shards than specs):
 * heaviest first, each onto the lightest shard so far, the lower index on a
 * tie. Each shard's files are sorted. The same input gives the same shards.
 */
export function shardSpecs(specs, total, weightOf) {
  const count = Math.max(1, Math.min(total, specs.length));
  const shards = Array.from({ length: count }, (_, i) => ({ shard: i + 1, weight: 0, files: [] }));
  const ordered = [...specs].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b));
  for (const spec of ordered) {
    let lightest = shards[0];
    for (const shard of shards) if (shard.weight < lightest.weight) lightest = shard;
    lightest.files.push(spec);
    lightest.weight += weightOf(spec);
  }
  for (const shard of shards) shard.files.sort();
  return shards;
}

/** The `mode` and `shards` inputs, checked. Throws ("refused: ...") on anything else. */
export function parsePlanInputs({ mode, shards }) {
  const cleanMode = String(mode ?? "").trim();
  if (!MODES.includes(cleanMode)) {
    throw new Error(`refused: mode "${cleanMode}": give affected or full`);
  }
  const text = String(shards ?? "").trim();
  const count = Number(text);
  if (!/^\d+$/.test(text) || count < 1 || count > MAX_SHARDS) {
    throw new Error(`refused: shards "${text}": give a whole number from 1 to ${MAX_SHARDS}`);
  }
  return { mode: cleanMode, shards: count };
}

/**
 * The plan: the selected specs, the shard matrix, the changed files that
 * took the full list (`fullList`, affected mode) and the plan's notes.
 * `changed` is changedFiles' result (affected mode only); `repoRoot` is the
 * folder two levels above apiDir, and `graph` apiGraph(apiDir), unless given
 * (a caller that plans many changes on one tree builds the graph once).
 */
export function buildPlan({ apiDir, mode, shards, changed, repoRoot = path.resolve(apiDir, "../.."), graph = apiGraph(apiDir) }) {
  const specs = fullSpecs(apiDir);
  const unsafe = specs.filter((spec) => !SAFE_SPEC_PATH.test(spec));
  if (unsafe.length > 0) {
    throw new Error(`refused: spec path(s) the shard step cannot pass safely: ${unsafe.join(", ")}`);
  }
  let selected;
  let apiChanged = [];
  let fullList = [];
  let notes = [];
  if (mode === "full") {
    selected = specs.map((spec) => ({ spec, reasons: ["full"] }));
  } else {
    apiChanged = changed.files
      .filter((file) => file.startsWith(API_PREFIX))
      .map((file) => file.slice(API_PREFIX.length));
    fullList = fullListTriggers({ repoRoot, changed: changed.files, graph });
    if (fullList.length > 0) {
      const reason = `full list: ${fullList[0].file} changed${fullList.length > 1 ? ` (and ${fullList.length - 1} more)` : ""}`;
      selected = specs.map((spec) => ({ spec, reasons: [reason] }));
    } else {
      ({ selected, notes } = selectAffected({
        specs,
        changed: apiChanged,
        outside: changed.files.filter((file) => !file.startsWith(API_PREFIX)),
        graph,
        hasModuleFile: moduleFileLookup(apiDir),
      }));
    }
  }
  const files = selected.map(({ spec }) => spec);
  const weights = files.length > 0 ? specWeights(apiDir, files, graph) : new Map();
  const planned = files.length > 0 ? shardSpecs(files, shards, (spec) => weights.get(spec) ?? 0) : [];
  // With nothing selected the shard job is skipped (count 0); its matrix still
  // gets one leg, because an empty include list is not a valid matrix.
  const matrix = {
    include:
      planned.length > 0
        ? planned.map((shard) => ({
            shard: shard.shard,
            total: planned.length,
            count: shard.files.length,
            files: shard.files.join(" "),
          }))
        : [{ shard: 0, total: 0, count: 0, files: "" }],
  };
  return { mode, specsInRepo: specs.length, apiChanged, selected, fullList, notes, shards: planned, matrix };
}

/** At most this many full-list files are listed; the rest are counted. */
const FULL_LIST_SHOWN = 20;

/** The plan's lines about the full list and its notes, for the log and the job summary. */
function planNotes(plan, prefix) {
  const lines = [];
  if (plan.fullList.length > 0) {
    lines.push(`${prefix}Full list: ${plan.fullList.length} changed file(s) can affect every spec without an import edge:`);
    for (const { file, reason } of plan.fullList.slice(0, FULL_LIST_SHOWN)) lines.push(`${prefix}  ${file}: ${reason}`);
    if (plan.fullList.length > FULL_LIST_SHOWN) lines.push(`${prefix}  and ${plan.fullList.length - FULL_LIST_SHOWN} more`);
  }
  for (const note of plan.notes) lines.push(`${prefix}${note}`);
  return lines;
}

/** The plan's job summary: what was selected and why, and each shard's size. */
function planSummary(plan, { base, mergeBase, changedCount, event, ref }) {
  const lines = ["## Real-MongoDB specs: plan", ""];
  lines.push(`- Mode: \`${plan.mode}\` (event \`${event || "none"}\`, ref \`${ref || "none"}\`)`);
  if (plan.mode === "affected") {
    lines.push(`- Changed against \`${base}\` (merge base \`${mergeBase}\`): ${changedCount} file(s), ${plan.apiChanged.length} under apps/api`);
  }
  lines.push(`- Selected: ${plan.selected.length} of ${plan.specsInRepo} real-MongoDB spec files`);
  lines.push(`- Shards: ${plan.shards.length}`);
  lines.push("");
  const notes = planNotes(plan, "");
  if (notes.length > 0) lines.push("```", ...notes, "```", "");
  if (plan.shards.length > 0) {
    lines.push("| Shard | Files | Weight (bytes) |", "| --- | --- | --- |");
    for (const shard of plan.shards) lines.push(`| ${shard.shard} | ${shard.files.length} | ${shard.weight} |`);
    lines.push("");
  }
  if (plan.mode === "affected" && plan.fullList.length === 0) {
    if (plan.selected.length === 0) {
      lines.push(
        "No real-MongoDB spec depends on a changed file, and no changed file is one every spec can depend on without an import (the full-list rule in the workflow's header). Dispatch `full` to run them all anyway.",
      );
    } else {
      lines.push("<details><summary>Why each spec was selected</summary>", "", "```");
      for (const { spec, reasons } of plan.selected) lines.push(`${spec}: ${reasons.join("; ")}`);
      lines.push("```", "", "</details>");
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/** One jest report's spec files: each suite, then its passed, failed and skipped tests, then its time. */
export function suitesFromJestReport(report, apiDir) {
  if (!Array.isArray(report?.testResults)) throw new Error("it has no testResults list");
  // jest names files by their real paths; apps/api may be reached through a
  // link (macOS /var is /private/var), so both spellings of each are tried.
  const roots = [path.resolve(apiDir)];
  try {
    roots.push(realpathSync(apiDir));
  } catch {
    // apps/api is not there to resolve: the given spelling is all there is.
  }
  const relative = (file) => {
    const spellings = [path.resolve(file)];
    try {
      spellings.push(realpathSync(file));
    } catch {
      // A file that is gone keeps the name jest gave it.
    }
    for (const spelling of spellings) {
      for (const root of roots) {
        if (spelling.startsWith(`${root}${path.sep}`)) return toPosix(path.relative(root, spelling));
      }
    }
    return toPosix(path.resolve(file));
  };
  return report.testResults.map((file) => {
    const tests = Array.isArray(file?.assertionResults) ? file.assertionResults : [];
    const passed = tests.filter((test) => test?.status === "passed").length;
    const failed = tests.filter((test) => test?.status === "failed").length;
    const skipped = tests.length - passed - failed;
    // jest's --json report gives each file startTime and endTime (copied from
    // its internal perfStats, which the report leaves out); perfStats is read
    // only as a fallback.
    const start = Number(file?.startTime ?? file?.perfStats?.start);
    const end = Number(file?.endTime ?? file?.perfStats?.end);
    const durationMs = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
    const status = file?.status === "failed" || failed > 0 ? "failed" : passed > 0 ? "passed" : "skipped";
    return { suite: relative(String(file?.name)), passed, failed, skipped, durationMs, status };
  });
}

const REPORT_NAMES = ["jest-report.json", "jest-e2e-report.json"];

/**
 * A shard's report, from the jest reports the runner copied into
 * `reportsDir` (MONGO_TEST_REPORT_DIR). A requested spec no report lists is
 * `missing`; a report that cannot be read is a problem, not an empty shard.
 */
export function shardReport({ reportsDir, apiDir, shard, total, files, outcome, startedAt, finishedAt }) {
  const suites = [];
  const problems = [];
  for (const name of REPORT_NAMES) {
    const file = path.join(reportsDir, name);
    if (!existsSync(file)) continue;
    try {
      suites.push(...suitesFromJestReport(JSON.parse(readFileSync(file, "utf8")), apiDir));
    } catch (error) {
      problems.push(`${name} could not be read: ${error?.message ?? error}`);
    }
  }
  suites.sort((a, b) => a.suite.localeCompare(b.suite));
  const listed = new Set(suites.map((suite) => suite.suite));
  const missing = files.filter((spec) => !listed.has(spec));
  const seconds = Math.max(0, Math.round(finishedAt - startedAt));
  return {
    shard,
    total,
    outcome,
    startedAt: new Date(startedAt * 1000).toISOString(),
    finishedAt: new Date(finishedAt * 1000).toISOString(),
    seconds,
    requested: files.length,
    suites,
    missing,
    problems,
  };
}

const sum = (list, key) => list.reduce((total, item) => total + item[key], 0);

/** A shard's short job summary. */
function shardSummary(report) {
  const failed = report.suites.filter((suite) => suite.status !== "passed");
  const lines = [
    `## Real-MongoDB specs: shard ${report.shard} of ${report.total}`,
    "",
    `- Test step: ${report.outcome}; ${report.seconds} s in this job`,
    `- Suites: ${report.suites.length} of ${report.requested} requested; tests ${sum(report.suites, "passed")} passed, ${sum(report.suites, "failed")} failed, ${sum(report.suites, "skipped")} skipped`,
  ];
  if (failed.length + report.missing.length + report.problems.length > 0) {
    lines.push("", "```");
    for (const suite of failed) lines.push(`${suite.status.toUpperCase()} ${suite.suite}`);
    for (const spec of report.missing) lines.push(`MISSING ${spec} (no jest report lists it)`);
    for (const problem of report.problems) lines.push(`PROBLEM ${problem}`);
    lines.push("```");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Plan minutes per elapsed minute, by runner label. Source: Depot CI's
 * sandbox table and "Pricing" at https://depot.dev/docs/ci/overview (read
 * 21 Nov 2026): depot-ubuntu-24.04 is 2 CPUs and 8 GB at 1x, and
 * depot-ubuntu-24.04-8 is 8 CPUs and 32 GB at 4x. "Included minutes are
 * measured at 2 vCPUs", and compute "is tracked and billed by the second,
 * with no one-minute minimum per run".
 */
export const PLAN_MINUTE_MULTIPLIERS = { "depot-ubuntu-24.04": 1, "depot-ubuntu-24.04-8": 4 };
/** The runner of each job in mongo-specs.yml (the workflow test checks its runs-on lines). */
export const JOB_RUNNERS = { plan: "depot-ubuntu-24.04", shard: "depot-ubuntu-24.04-8", summary: "depot-ubuntu-24.04" };

/**
 * The shards joined. `ok` is false when the plan failed, a shard's report is
 * missing, a test step did not succeed, a suite failed or ran no test, a
 * requested spec is missing from the reports, or a report could not be read.
 *
 * `jobs` gives each job's seconds, from its first step to its report (the
 * plan's from `startedAt` to `planFinishedAt`, the summary's from
 * `summaryStartedAt` to `finishedAt`; 0 when a time is missing), its runner
 * and multiplier. `planMinutes` is their weighted sum over 60, rounded to two
 * decimals: an estimate, since Depot's job time also counts the machine
 * start before the first step and the post steps.
 */
export function joinShards({ reports, expectedShards, planResult, startedAt, finishedAt, planFinishedAt = 0, summaryStartedAt = 0 }) {
  const problems = [];
  if (planResult !== "success") problems.push(`the plan job ended ${planResult || "without a result"}`);
  const byShard = new Map(reports.map((report) => [report.shard, report]));
  for (let shard = 1; shard <= expectedShards; shard += 1) {
    if (!byShard.has(shard)) problems.push(`shard ${shard} wrote no report`);
  }
  const suites = reports.flatMap((report) => report.suites.map((suite) => ({ ...suite, shard: report.shard })));
  const failedSuites = suites.filter((suite) => suite.status !== "passed").map((suite) => suite.suite).sort();
  const missing = reports.flatMap((report) => report.missing).sort();
  for (const report of reports) {
    if (report.outcome !== "success") problems.push(`shard ${report.shard}: the test step ended ${report.outcome}`);
    for (const problem of report.problems) problems.push(`shard ${report.shard}: ${problem}`);
  }
  const ordered = [...reports].sort((a, b) => a.shard - b.shard);
  const slowest = ordered.reduce((max, report) => (max === null || report.seconds > max.seconds ? report : max), null);
  const shardSeconds = sum(reports, "seconds");
  const jobs = [
    { job: "plan", runner: JOB_RUNNERS.plan, seconds: startedAt > 0 && planFinishedAt > 0 ? Math.max(0, Math.round(planFinishedAt - startedAt)) : 0 },
    ...ordered.map((report) => ({ job: `shard ${report.shard}`, runner: JOB_RUNNERS.shard, seconds: report.seconds })),
    { job: "summary", runner: JOB_RUNNERS.summary, seconds: summaryStartedAt > 0 ? Math.max(0, Math.round(finishedAt - summaryStartedAt)) : 0 },
  ].map((job) => ({ ...job, multiplier: PLAN_MINUTE_MULTIPLIERS[job.runner] }));
  const weightedSeconds = jobs.reduce((total, job) => total + job.seconds * job.multiplier, 0);
  return {
    ok: problems.length === 0 && failedSuites.length === 0 && missing.length === 0,
    // A failed plan gives no start time (0): no wall time to report.
    wallSeconds: startedAt > 0 ? Math.max(0, Math.round(finishedAt - startedAt)) : 0,
    shardSeconds,
    jobs,
    elapsedSeconds: sum(jobs, "seconds"),
    weightedSeconds,
    planMinutes: Math.round((weightedSeconds / 60) * 100) / 100,
    shards: ordered.map((report) => ({ shard: report.shard, seconds: report.seconds, suites: report.suites.length, outcome: report.outcome })),
    slowest: slowest ? { shard: slowest.shard, seconds: slowest.seconds, suites: slowest.suites.length } : null,
    tests: { passed: sum(suites, "passed"), failed: sum(suites, "failed"), skipped: sum(suites, "skipped") },
    suiteCount: suites.length,
    failedSuites,
    missing,
    problems,
    suites: suites.sort((a, b) => a.suite.localeCompare(b.suite)),
  };
}

const minutes = (seconds) => `${(seconds / 60).toFixed(1)} min`;

/** The summary job's report. */
function joinedSummary(joined, { selected }) {
  const lines = ["## Real-MongoDB specs: summary", ""];
  if (selected === 0 && joined.problems.length === 0) {
    lines.push("No spec was selected, so no shard ran.");
    return `${lines.join("\n")}\n`;
  }
  const byRunner = new Map();
  for (const job of joined.jobs) byRunner.set(job.runner, (byRunner.get(job.runner) ?? 0) + job.seconds);
  const weighted = [...byRunner].map(([runner, seconds]) => `${seconds} s x ${PLAN_MINUTE_MULTIPLIERS[runner]} on ${runner}`).join(" + ");
  lines.push(
    `- Result: ${joined.ok ? "every selected suite passed" : "FAILED"}`,
    `- Total wall time: ${minutes(joined.wallSeconds)} (${joined.wallSeconds} s, from the plan job's first step to this one)`,
    `- Shard minutes (runner minutes, measured inside each shard job): ${minutes(joined.shardSeconds)} (${joined.shardSeconds} s) on ${JOB_RUNNERS.shard}`,
    `- Plan minutes, estimated: ${joined.planMinutes.toFixed(2)} (${weighted}, over 60, to two decimals; ${minutes(joined.elapsedSeconds)} elapsed over every job). ` +
      "Each job is timed from its first step to its report, so Depot's own job time is a little longer (the machine start and the post steps): `depot ci metrics --run <id>` is the billing source.",
    `- Slowest shard: ${joined.slowest ? `${joined.slowest.shard}, ${joined.slowest.seconds} s, ${joined.slowest.suites} suites` : "none"}`,
    `- Suites: ${joined.suiteCount}; tests ${joined.tests.passed} passed, ${joined.tests.failed} failed, ${joined.tests.skipped} skipped`,
    "",
    "| Shard | Suites | Seconds | Test step |",
    "| --- | --- | --- | --- |",
    ...joined.shards.map((shard) => `| ${shard.shard} | ${shard.suites} | ${shard.seconds} | ${shard.outcome} |`),
    "",
  );
  if (joined.failedSuites.length + joined.missing.length + joined.problems.length > 0) {
    lines.push("```");
    for (const suite of joined.failedSuites) lines.push(`FAILED ${suite}`);
    for (const spec of joined.missing) lines.push(`MISSING ${spec}`);
    for (const problem of joined.problems) lines.push(`PROBLEM ${problem}`);
    lines.push("```", "");
  }
  return `${lines.join("\n")}\n`;
}

/** `--name value` pairs, each name at most once. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    if (!name?.startsWith("--") || i + 1 >= argv.length) throw new Error(`refused: expected --name value pairs, got "${name ?? ""}"`);
    const key = name.slice(2);
    if (key in out) throw new Error(`refused: --${key} given twice`);
    out[key] = argv[i + 1];
  }
  return out;
}

function appendOutput(file, values) {
  if (!file) return;
  appendFileSync(file, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""));
}

function appendSummary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

function wholeNumber(value, name) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) throw new Error(`refused: --${name} "${text}" is not a whole number`);
  return Number(text);
}

export function main(argv, { repoRoot = REPO_ROOT, now = () => Date.now() / 1000 } = {}) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  const apiDir = path.join(repoRoot, "apps", "api");
  if (command === "plan") {
    const { mode, shards } = parsePlanInputs({ mode: args.mode, shards: args.shards });
    const base = args.base ?? "origin/main";
    const changed = mode === "affected" ? changedFiles(repoRoot, base) : { mergeBase: "", files: [] };
    const plan = buildPlan({ apiDir, mode, shards, changed, repoRoot });
    console.log(
      `[mongo-specs] mode ${mode} (event ${process.env.GITHUB_EVENT_NAME || "none"}, ref ${process.env.GITHUB_REF || "none"}): ` +
        `${plan.selected.length} of ${plan.specsInRepo} spec files in ${plan.shards.length} shard(s)` +
        (mode === "affected" ? `; ${plan.apiChanged.length} changed file(s) under apps/api against ${base} (merge base ${changed.mergeBase})` : ""),
    );
    for (const line of planNotes(plan, "[mongo-specs] ")) console.log(line);
    for (const { spec, reasons } of plan.selected) console.log(`[mongo-specs] ${spec}: ${reasons.join("; ")}`);
    appendOutput(process.env.GITHUB_OUTPUT, {
      matrix: JSON.stringify(plan.matrix),
      count: plan.selected.length,
      shards: plan.shards.length,
      // The plan job's last step: the summary times the job up to here.
      finished_at: Math.floor(now()),
    });
    appendSummary(planSummary(plan, {
      base,
      mergeBase: changed.mergeBase,
      changedCount: changed.files.length,
      event: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
    }));
    return 0;
  }
  if (command === "shard-report") {
    const report = shardReport({
      reportsDir: args.reports,
      apiDir,
      shard: wholeNumber(args.shard, "shard"),
      total: wholeNumber(args.total, "total"),
      files: String(args.files ?? "").split(" ").filter(Boolean),
      outcome: String(args.outcome ?? ""),
      startedAt: wholeNumber(args["started-at"], "started-at"),
      finishedAt: now(),
    });
    writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
    appendSummary(shardSummary(report));
    console.log(`[mongo-specs] shard ${report.shard}: ${report.suites.length} suites, ${report.missing.length} missing, test step ${report.outcome}`);
    return 0;
  }
  if (command === "summary") {
    // A failed plan leaves its outputs empty: no shard is expected, and the
    // plan's result fails the summary.
    const expectedShards = wholeNumber(args.shards || "0", "shards");
    const reports = existsSync(args.dir)
      ? readdirSync(args.dir)
          .filter((name) => /^mongo-specs-shard-\d+\.json$/.test(name))
          .map((name) => JSON.parse(readFileSync(path.join(args.dir, name), "utf8")))
      : [];
    const joined = joinShards({
      reports,
      expectedShards,
      planResult: String(args["plan-result"] ?? ""),
      startedAt: wholeNumber(args["started-at"] || "0", "started-at"),
      finishedAt: now(),
      planFinishedAt: wholeNumber(args["plan-finished-at"] || "0", "plan-finished-at"),
      summaryStartedAt: wholeNumber(args["summary-started-at"] || "0", "summary-started-at"),
    });
    if (args.out) writeFileSync(args.out, `${JSON.stringify(joined, null, 2)}\n`);
    const text = joinedSummary(joined, { selected: expectedShards === 0 ? 0 : joined.suiteCount + joined.missing.length });
    appendSummary(text);
    process.stdout.write(text);
    return joined.ok ? 0 : 1;
  }
  throw new Error(`refused: unknown command "${command ?? ""}": give plan, shard-report or summary`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[mongo-specs] ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
