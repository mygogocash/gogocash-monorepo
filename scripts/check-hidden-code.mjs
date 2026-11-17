#!/usr/bin/env node
/**
 * check-hidden-code — refuse tracked files that hide executable code.
 *
 * WHY. From June to September 2026 (#2785) `apps/admin/postcss.config.js`,
 * `apps/app/babel.config.js` and the api/cms `eslint.config.mjs` were rewritten
 * with ~8.4KB of obfuscated JavaScript appended to their last line, behind
 * 3,089 spaces. Each file read as a four-line config in every diff, every
 * review, and every editor that does not scroll right. Node executes those
 * configs on every build, lint and dead-code scan, so the payload ran on
 * developer machines, in Depot CI, and in Railway's image builder. The
 * rewritten commits were force-pushed over GitHub's real merge commits on
 * main, preview, production and ~160 feature branches.
 *
 * WHAT IT GUARDS. Every rule is kept narrow enough that this tree sits at zero
 * findings (measured 2026-09-25), so a hit always means "look at this now":
 *
 *   CONCEALED   code to the right of a long run of whitespace (spaces, tabs or
 *               Unicode spaces). Indentation is leading whitespace, so a gap
 *               that opens *after* visible characters and is followed by a
 *               substantial payload is not formatting.
 *   INDENTED    a line pushed past column 160 by leading whitespace alone.
 *               Real indentation here tops out at 70 columns.
 *   PADDED      content after 50+ blank lines: a payload scrolled out of view
 *               vertically instead of horizontally. The longest blank run in
 *               this tree is 3.
 *   OVERSIZED CONFIG
 *               any long line in a file node executes as configuration
 *               (`*.config.*`, `.*rc.js`). Real configs are small.
 *   INVISIBLE   a run of invisible code points (zero-width, variation
 *               selectors, Unicode tags). GlassWorm-style loaders encode their
 *               payload this way; an emoji never needs more than one or two.
 *   BIDI        any bidirectional control character (Trojan Source,
 *               CVE-2021-42574): the code that runs differs from the code shown.
 *   SIGNATURE   a fixed indicator of the #2785 loader itself, for a carrier
 *               re-shaped to avoid every rule above. Each kind has its own
 *               label: `SIGNATURE marker`, `SIGNATURE dead-drop-sender`,
 *               `SIGNATURE decoder`, `SIGNATURE decoder-separator` and
 *               `SIGNATURE chain-rpc-host` (see SIGNATURES below).
 *   CHAIN-EVAL  a raw chain JSON-RPC read and a dynamic-code sink in the same
 *               executable file: an unpacked copy of the loader (#6758). A
 *               full-line // comment is not a sink.
 *   NUL-IN-SOURCE
 *               a NUL byte in a file node loads as code (a build config, or any
 *               .js, .ts or sibling). Node runs such a file normally, but a scan
 *               that takes a NUL for binary data skips it whole, so one NUL in a
 *               comment hid a loader-shaped config from every rule above, in
 *               this scanner and before it (#6760 review). Such a file is never
 *               skipped: the NUL is a finding and the rest is scanned without it.
 *
 * INVISIBLE and BIDI also apply to Markdown, because agent instruction files
 * (CLAUDE.md, AGENTS.md, SKILL.md) are read and obeyed. The whitespace rules
 * skip prose: padded Markdown table cells are a run of spaces followed by
 * content, and prose cannot run.
 *
 * LIMITS. A tripwire, not a proof; docs/incident-2785-build-config-payload.md
 * says what the repository enforces and what it cannot.
 *   - Each SIGNATURE rule names one part of the loader, so a rewrite of that
 *     part evades that rule: another wave number in place of the 8, the DEL
 *     separator spelled another way, a decoder written as an arrow or async
 *     function, a line break or a comment inside the decoder's opening, a
 *     marker planted through an alias of global, or a read or a sink assembled
 *     at run time. The rules are independent and the whitespace rules need none
 *     of them, so a carrier has to get past every one at once. An exhaustive
 *     search of the one- and two-edit variants of the 17 Nov carrier, as a
 *     build config, found none that does (#6760 review).
 *   - SIGNATURE chain-rpc-host fails a build config that names any one of the
 *     six hosts, so a legitimate future hardhat.config.ts or app.config.ts that
 *     lists one fails the gate: read the host from an environment variable, or
 *     build the string from fragments as this file does. Flagging a config only
 *     when three or more of the six appear in it would let that case through.
 *     It was left out because the loader names all six and a config that names
 *     one is rare enough to cost one PR (F4 of the #6760 review).
 *   - CHAIN-EVAL reads a line at a time. Only a full-line // comment is skipped
 *     for the sink, a call is seen split from its parenthesis only when the
 *     parenthesis starts the next line, and a constructor kept in a variable
 *     cannot be seen without data flow. setTimeout with a string is no sink:
 *     node refuses it.
 *   - A file is not read at all when it is over 8 MB, has a binary extension,
 *     or holds a NUL byte and has no JS or TS extension. The last case still
 *     hides invisible Unicode in a Markdown agent instruction file from
 *     INVISIBLE and BIDI, and an extensionless script with a node shebang from
 *     every rule (both measured in #6760 fix round 1, and both still open).
 *
 * MODES.
 *   (default)          tracked files, as they are in the working tree
 *   --staged           the index — what the next commit will contain
 *   --ref <rev>        the tree of a commit, read straight from the object
 *                      store (repeatable; nothing is checked out or executed)
 *   --each-ref [pfx]   every ref under a prefix (default refs/remotes/origin/),
 *                      one verdict per branch tip; blobs shared between
 *                      branches are scanned once
 *   --dir <path>       walk a directory without git (repeatable). Docker
 *                      builds use this: the build context has no .git.
 *
 * Exit 0 clean, 1 findings, 2 usage or git error.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Longest line tolerated in a file node executes as configuration. */
const MAX_CONFIG_LINE = 500;
/** A gap this wide, opened mid-line, is concealment rather than alignment. */
const CONCEALING_GAP = 20;
/** Payload this long after such a gap is code, not a trailing comment. */
const MIN_CONCEALED_TAIL = 200;
/** Leading whitespace this wide is not indentation. */
const MAX_INDENT = 160;
/** This many blank lines before more content is vertical concealment. */
const MAX_BLANK_RUN = 50;
/** This many invisible code points in a row is an encoded payload. */
const INVISIBLE_RUN = 4;
/** Files larger than this are data dumps, not hand-written code. */
const MAX_BYTES_SCANNED = 8 * 1024 * 1024;

const CONFIG_FILE =
  /(^|\/)([^/]*\.config|\.[^/]*rc)\.(js|cjs|mjs|ts|mts|cts)$/;
/**
 * Everything that is text is scanned unless it is prose or data nothing
 * executes. An allowlist of code extensions missed extensionless executables
 * such as `.githooks/pre-push` and every Dockerfile.
 */
const PROSE = /\.(md|markdown|mdown|txt|csv|tsv|log)$/i;
const BINARY =
  /\.(png|jpe?g|gif|webp|avif|heic|ico|icns|bmp|tiff?|pdf|ttf|otf|woff2?|eot|mp[34]|m4a|mov|webm|wav|ogg|zip|gz|tgz|bz2|xz|7z|jar|aab|apk|ipa|keystore|jks|p12|p8|der|wasm|node|db|sqlite|bin|lottie)$/i;
/**
 * Files node, or the bundler that feeds it, loads as code, told by extension.
 * Build configs (CONFIG_FILE) are a subset. A NUL byte in one is not binary
 * data: node runs the file anyway, so asText must not skip it and scanText
 * reports the NUL.
 */
const SOURCE_FILE = /\.(js|cjs|mjs|ts|cts|mts|jsx|tsx)$/i;
/** Built at run time: a raw NUL byte in this file would make git call it binary. */
const NUL = String.fromCharCode(0);
/** Never walked in --dir mode: installed or generated, not source. */
const SKIPPED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".turbo",
  ".expo",
  "dist",
  "out",
  "build",
  "coverage",
  "web-build",
]);

const HSPACE = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
const CONCEALED = new RegExp(`\\S${HSPACE}{${CONCEALING_GAP},}(\\S.*)$`, "u");
const INDENTED = new RegExp(`^${HSPACE}{${MAX_INDENT},}\\S`, "u");
const INVISIBLE = new RegExp(
  "[\\u00AD\\u180E\\u200B-\\u200F\\u2060-\\u2064\\uFEFF\\uFE00-\\uFE0F" +
    "\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}]" +
    `{${INVISIBLE_RUN},}`,
  "u",
);
/**
 * The one legitimate use of Unicode tag characters: a subdivision flag such as
 * England, \uD83C\uDFF4 + 2-6 tag letters/digits + CANCEL TAG. Removed before the
 * INVISIBLE test; a longer run behind the same base is still smuggled text.
 */
const FLAG_TAG_SEQUENCE = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{2,6}\u{E007F}/gu;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/u;
const BLANK = /^\s*$/;
/**
 * Fixed indicators of the #2785 loader (PolinRider-style, Ethereum dead-drop
 * C2), so a re-shaped carrier that drops the whitespace trick is still caught.
 * The 17 Nov 2026 carrier (#6758) changed the campaign id's format, the sender
 * and the hosts, so each rule names a part of the loader as written, not the
 * sample that taught it to us:
 *
 *   marker             the per-repo campaign marker it plants on `global`. The
 *                      id after `8-` was digits in September and has letters
 *                      since 17 Nov, so the rule reads three characters that
 *                      are not quotes and stops: a hyphen, an underscore or a
 *                      missing closing quote does not hide it (F2 of the #6760
 *                      review).
 *   dead-drop-sender   the transaction sender it searches the chain for.
 *   decoder            the string-table decoder, named `_$_` plus four hex
 *                      digits in both samples. The operator picks the name per
 *                      build, so two to six word characters count, and the
 *                      parenthesis around the function is optional (F2).
 *   decoder-separator  the DEL character the decoder splits its table on.
 *   chain-rpc-host     the public RPC hosts it polls for stage 2.
 *
 * The decoder, its separator and the hosts only count in build-config files
 * (CONFIG_FILE): other code may spell an RPC host or a DEL character. In the
 * carrier the strings are encrypted, so the sender and the hosts show up only
 * in an unpacked copy; the marker and the decoder are plain text. Assembled
 * from fragments so this file never matches itself; prose that quotes them
 * (incident notes) is exempt. Zero findings on main, measured 17 Nov 2026.
 */
const DEAD_DROP_SENDERS = [
  ["33ff3eda", "f55a8e03", "dcbc7cb4", "0d498a49"], // September 2026
  ["596dcc9f", "da875309", "ff85eba0", "9cf5a97d"], // 17 Nov 2026
].map((fragments) => fragments.join(""));
const CHAIN_RPC_HOSTS = [
  ["ethereum-rpc", "publicnode", "com"],
  ["eth", "drpc", "org"],
  ["eth-mainnet", "public", "blastapi", "io"],
  ["rpc", "mevblocker", "io"],
  ["bsc-dataseed", "binance", "org"],
  ["bsc-rpc", "publicnode", "com"],
].map((labels) => labels.join("\\."));
const SIGNATURES = [
  {
    label: "SIGNATURE marker",
    why: "campaign marker the #2785 loader plants on global",
    pattern: new RegExp(String.raw`\bglobal(?:\.[a-zA-Z_$]{1,2}|\[['"][^'"\]]{1,3}['"]\])\s*=\s*['"]8-[^'"]{3}`),
  },
  {
    label: "SIGNATURE dead-drop-sender",
    why: "Ethereum dead-drop sender of the #2785 loader",
    pattern: new RegExp(DEAD_DROP_SENDERS.join("|"), "i"),
  },
  {
    label: "SIGNATURE decoder",
    why: "string-table decoder of the #2785 loader",
    configOnly: true,
    pattern: /_\$_[\w$]{2,6}\s*=\s*\(?\s*function\s*\(/i,
  },
  {
    label: "SIGNATURE decoder-separator",
    why: "DEL separator the #2785 loader's decoder splits its string table on",
    configOnly: true,
    pattern: /String\s*\.\s*fromCharCode\s*\(\s*(?:127|0x7f)\s*\)/i,
  },
  {
    label: "SIGNATURE chain-rpc-host",
    why: "public chain RPC host the #2785 loader polls",
    configOnly: true,
    pattern: new RegExp(`(?:${CHAIN_RPC_HOSTS.join("|")})`, "i"),
  },
];

/**
 * CHAIN-EVAL: a raw chain JSON-RPC read and a dynamic-code sink in the same
 * executable file. Stage 1 of the loader reads a block over JSON-RPC and runs
 * what it finds with eval, so an unpacked copy holds both. Either half alone is
 * ordinary (a web3 helper reads the chain; tests build functions), so only the
 * pair counts. Both probes are per line: matching the whole text let the period
 * that ends a comment pair with a class constructor on the next line. The pair
 * itself is per file, however far apart the halves are and in either order. The
 * patterns are written so this file never matches itself.
 */
const CHAIN_READ = /\beth_(?:getBlockByNumber|getTransactionByHash|blockNumber|call)\b/;
/**
 * The Function constructor is a sink with or without `new`, and so is eval,
 * called directly, through a comma expression or with an optional call. The
 * other spellings are the ones the #6760 review listed as missed (F6).
 */
const DYNAMIC_CODE = new RegExp(
  [
    /\beval\s*\)?\s*(?:\?\.\s*)?\(/,
    /\bFunction\s*\(/,
    /\[\s*['"`](?:constructor|eval)['"`]\s*\]\s*(?:\?\.\s*)?\(/,
    /\brunIn(?:New|This)?Context\s*\(/,
    /\bcompileFunction\s*\(/,
    /\bReflect\s*\.\s*construct\s*\(\s*Function\b/,
    /\bimport\s*\(\s*['"`]data:/,
    /\._compile\s*\(/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
);
/**
 * A call through a constructor property reaches Function when the receiver is a
 * function, so `.constructor(` is a sink. The exception is a `new` in front of a
 * receiver that starts at `this`: inside a class that builds another instance,
 * which copy and clone helpers do all the time. A `new` in front of any other
 * receiver is the Function constructor again, and the old guard, which let every
 * receiver through, hid it (F6). The look-back is bounded so a long run of word
 * characters stays linear.
 */
const CONSTRUCTOR_CALL = /\.constructor\s*\(/g;
const NEW_THIS_OPERAND = /\bnew\s+this(?:\.[\w$]+)*$/;
const NEW_OPERAND_WINDOW = 80;
/**
 * A line that starts with // cannot run, so it is no sink: a spec whose comment
 * says the helper must never call eval is not an unpacked loader (F1). Only a
 * full-line comment qualifies. Skipping what follows a // in the middle of a
 * line would hide a sink behind a string that holds a URL.
 */
const COMMENT_LINE = /^\s*\/\//;
/** An eval, direct or through a comma expression, that ends a line whose call opens on the next. */
const EVAL_AT_LINE_END = /\beval\s*\)?\s*$/;
const CALL_OPENS_LINE = /^\s*(?:\?\.\s*)?\(/;

const preview = (text) => JSON.stringify(text.slice(0, 60));
const codePoints = (text) =>
  [...text]
    .slice(0, 6)
    .map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`)
    .join(" ");

/** The dynamic-code sink in one line (the matched text), or null. `next` is the line after it. */
function dynamicCodeIn(line, next) {
  const direct = DYNAMIC_CODE.exec(line);
  if (direct) return direct[0];
  for (const call of line.matchAll(CONSTRUCTOR_CALL)) {
    const before = line.slice(Math.max(0, call.index - NEW_OPERAND_WINDOW), call.index);
    if (!NEW_THIS_OPERAND.test(before)) return call[0];
  }
  const split = EVAL_AT_LINE_END.exec(line);
  if (split && next !== undefined && CALL_OPENS_LINE.test(next)) return split[0];
  return null;
}

/**
 * Pure rule engine: findings for one file's contents. `file` is the
 * repo-relative path, used both to pick rules and to label findings.
 */
export function scanText(file, rawText) {
  const findings = [];
  const prose = PROSE.test(file);
  const isConfig = CONFIG_FILE.test(file);
  // A NUL byte in a file node loads is no reason to skip it: it is a finding of
  // its own, and every rule below runs on the text with the NULs removed.
  let text = rawText;
  if (SOURCE_FILE.test(file) && rawText.includes(NUL)) {
    const count = rawText.split(NUL).length - 1;
    const line = rawText.slice(0, rawText.indexOf(NUL)).split("\n").length;
    findings.push(
      `${file}:${line}  NUL-IN-SOURCE  ${count} NUL ${count === 1 ? "byte" : "bytes"} ` +
        "in a file node loads as code; node runs it normally, and a scan that " +
        "took it for binary data would never read it",
    );
    text = rawText.split(NUL).join("");
  }
  const lines = text.split("\n");
  let blankRun = 0;
  let chainReadLine = 0; // 1-based line of the first raw chain read, 0 if none
  let dynamicCode = null; // { line, text, sink } of the first dynamic-code sink

  for (const [index, raw] of lines.entries()) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const at = `${file}:${index + 1}`;

    const invisible = INVISIBLE.exec(line.replace(FLAG_TAG_SEQUENCE, "\u{1F3F4}"));
    if (invisible) {
      findings.push(
        `${at}  INVISIBLE  ${invisible[0].length}+ invisible code points in a row ` +
          `(${codePoints(invisible[0])} …)`,
      );
    }
    const bidi = BIDI.exec(line);
    if (bidi) {
      findings.push(
        `${at}  BIDI  bidirectional control ${codePoints(bidi[0])} reorders ` +
          "what is displayed versus what runs",
      );
    }

    if (prose) continue;

    if (BLANK.test(line)) {
      blankRun += 1;
      continue;
    }
    if (blankRun >= MAX_BLANK_RUN) {
      findings.push(
        `${at}  PADDED  content after ${blankRun} blank lines: ${preview(line.trim())}…`,
      );
    }
    blankRun = 0;

    // CHAIN-EVAL looks at every line, before the rules below stop at a hit, so a
    // read or a sink on a concealed line still counts toward the pair.
    if (chainReadLine === 0 && CHAIN_READ.test(line)) chainReadLine = index + 1;
    if (dynamicCode === null && !COMMENT_LINE.test(line)) {
      const sink = dynamicCodeIn(line, lines[index + 1]);
      if (sink !== null) dynamicCode = { line: index + 1, text: line, sink };
    }

    const concealed = CONCEALED.exec(line);
    if (concealed && concealed[1].length >= MIN_CONCEALED_TAIL) {
      findings.push(
        `${at}  CONCEALED  ${concealed[1].length} characters hidden after ` +
          `a run of whitespace: ${preview(concealed[1])}…`,
      );
      continue;
    }

    if (INDENTED.test(line)) {
      findings.push(
        `${at}  INDENTED  content starts past column ${MAX_INDENT}: ` +
          `${preview(line.trim())}…`,
      );
      continue;
    }

    if (isConfig && line.length > MAX_CONFIG_LINE) {
      findings.push(
        `${at}  OVERSIZED CONFIG  line is ${line.length} characters ` +
          `(limit ${MAX_CONFIG_LINE}); node executes this file at build time`,
      );
      continue;
    }

    for (const signature of SIGNATURES) {
      if (signature.configOnly && !isConfig) continue;
      if (!signature.pattern.test(line)) continue;
      findings.push(
        `${at}  ${signature.label}  ${signature.why}: ${preview(line.trim())}...`,
      );
    }
  }

  if (chainReadLine > 0 && dynamicCode !== null) {
    findings.push(
      `${file}:${dynamicCode.line}  CHAIN-EVAL  dynamic code ` +
        `${JSON.stringify(dynamicCode.sink)} in a file that also reads the chain ` +
        `over JSON-RPC (read at line ${chainReadLine}): ` +
        `${preview(dynamicCode.text.trim())}...`,
    );
  }
  return findings;
}

/**
 * Decode a buffer as scannable text, or null for binary / oversized data. A NUL
 * byte marks binary data, except in a file node loads: node runs a .js file with
 * a NUL in a comment, so skipping it as binary hid a whole carrier (#6760
 * review). scanText reports the NUL and scans the rest.
 */
function asText(file, buffer) {
  if (BINARY.test(file) || buffer.length > MAX_BYTES_SCANNED) return null;
  if (buffer.includes(0) && !SOURCE_FILE.test(file)) return null;
  return buffer.toString("utf8");
}

function git(args, input) {
  return execFileSync("git", args, {
    input,
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** Read many blobs through one `git cat-file --batch` process per chunk. */
function readBlobs(shas) {
  const contents = new Map();
  const unique = [...new Set(shas)];
  for (let start = 0; start < unique.length; start += 500) {
    const chunk = unique.slice(start, start + 500);
    const out = git(["cat-file", "--batch"], `${chunk.join("\n")}\n`);
    let offset = 0;
    while (offset < out.length) {
      const headerEnd = out.indexOf(0x0a, offset);
      const [sha, type, size] = out.subarray(offset, headerEnd).toString().split(" ");
      if (type === "missing") {
        offset = headerEnd + 1;
        continue;
      }
      const bodyStart = headerEnd + 1;
      const bodyEnd = bodyStart + Number(size);
      contents.set(sha, out.subarray(bodyStart, bodyEnd));
      offset = bodyEnd + 1; // trailing LF after each object
    }
  }
  return contents;
}

/** [{ path, sha, size }] for every blob in a commit's tree. */
function treeEntries(rev) {
  const out = git(["ls-tree", "-r", "-l", "-z", "--full-tree", rev]).toString();
  return out
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [, type, sha, size] = entry.slice(0, tab).split(/\s+/);
      return { path: entry.slice(tab + 1), type, sha, size: Number(size) };
    })
    .filter((e) => e.type === "blob");
}

/** [{ path, sha }] for every regular file in the index. */
function indexEntries() {
  const out = git(["ls-files", "-s", "-z"]).toString();
  return out
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, sha] = entry.slice(0, tab).split(" ");
      return { path: entry.slice(tab + 1), mode, sha };
    })
    .filter((e) => e.mode !== "160000"); // submodule links carry no content
}

/** Scan blobs by sha, memoised so a blob shared by many trees is read once. */
function blobScanner() {
  const verdicts = new Map();
  return (entries) => {
    const wanted = entries.filter(
      (e) =>
        !verdicts.has(`${e.sha}:${e.path}`) &&
        !BINARY.test(e.path) &&
        !(e.size > MAX_BYTES_SCANNED),
    );
    const blobs = readBlobs(wanted.map((e) => e.sha));
    const findings = [];
    for (const entry of entries) {
      const key = `${entry.sha}:${entry.path}`;
      if (!verdicts.has(key)) {
        const buffer = blobs.get(entry.sha);
        const text = buffer ? asText(entry.path, buffer) : null;
        verdicts.set(key, text === null ? [] : scanText(entry.path, text));
      }
      findings.push(...verdicts.get(key));
    }
    return findings;
  };
}

function scanWorkingTree() {
  const files = git(["ls-files", "-z"]).toString().split("\0").filter(Boolean);
  const findings = [];
  for (const file of files) {
    let buffer;
    try {
      if (statSync(file).size > MAX_BYTES_SCANNED) continue;
      buffer = readFileSync(file);
    } catch {
      continue; // deleted from the worktree, or unreadable: nothing to ship.
    }
    const text = asText(file, buffer);
    if (text !== null) findings.push(...scanText(file, text));
  }
  return findings;
}

function scanDirectory(root) {
  const findings = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const file = relative(process.cwd(), full).split("\\").join("/");
      if (statSync(full).size > MAX_BYTES_SCANNED) continue;
      const text = asText(file, readFileSync(full));
      if (text !== null) findings.push(...scanText(file, text));
    }
  };
  walk(root);
  return findings;
}

function parseArgs(argv) {
  const options = { refs: [], dirs: [], staged: false, eachRef: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`${arg} needs a value`);
      }
      i += 1;
      return next;
    };
    if (arg === "--staged") options.staged = true;
    else if (arg === "--ref") options.refs.push(value());
    else if (arg === "--dir") options.dirs.push(value());
    else if (arg === "--each-ref") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        options.eachRef = next;
        i += 1;
      } else {
        options.eachRef = "refs/remotes/origin/";
      }
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function report(label, findings) {
  if (findings.length === 0) {
    console.log(`check-hidden-code: ${label}clean.`);
    return;
  }
  console.log(`check-hidden-code: ${label}FAILED\n`);
  for (const finding of findings) console.log(`  ${finding}`);
  console.log(
    `\n${findings.length} finding(s). Executable code was found hidden in a ` +
      "tracked file.\nTreat this as a possible compromise, not a lint nit: " +
      "do not build, lint or run anything in this tree;\nread the payload as " +
      "text, and check whether the machine or token that produced the commit " +
      "is still writing it (#2785).",
  );
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`check-hidden-code: ${error.message}`);
    return 2;
  }

  try {
    if (options.eachRef !== null) {
      const refs = git(["for-each-ref", "--format=%(refname)", options.eachRef])
        .toString()
        .split("\n")
        .filter((ref) => ref && !ref.endsWith("/HEAD"));
      const scan = blobScanner();
      const infected = [];
      for (const ref of refs) {
        const findings = scan(treeEntries(ref));
        if (findings.length > 0) infected.push({ ref, findings });
      }
      console.log(
        `check-hidden-code: ${refs.length} ref(s) under ${options.eachRef}, ` +
          `${infected.length} infected.`,
      );
      for (const { ref, findings } of infected) {
        console.log(`\n${ref}`);
        for (const finding of findings) console.log(`  ${finding}`);
      }
      return infected.length > 0 ? 1 : 0;
    }

    if (options.refs.length > 0) {
      const scan = blobScanner();
      let failed = false;
      for (const rev of options.refs) {
        const findings = scan(treeEntries(rev));
        report(`${rev}: `, findings);
        failed ||= findings.length > 0;
      }
      return failed ? 1 : 0;
    }

    if (options.dirs.length > 0) {
      const findings = options.dirs.flatMap((dir) => scanDirectory(dir));
      report("", findings);
      return findings.length > 0 ? 1 : 0;
    }

    const findings = options.staged
      ? blobScanner()(indexEntries())
      : scanWorkingTree();
    report(options.staged ? "index: " : "", findings);
    return findings.length > 0 ? 1 : 0;
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(`check-hidden-code: ${detail}`);
    return 2;
  }
}

/**
 * True when node runs this file, by whatever path. Comparing import.meta.url
 * (the real path) with process.argv[1] (the path as typed) skipped the scan
 * and exited 0 when the script was called through a symlink (#5307).
 */
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main();
}
