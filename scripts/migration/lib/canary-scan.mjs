// The W0 canary-token scan (#3029; approved program §13 W0, plan §14.1).
//
// Unit tests prove the census reporters value-free with fixture canaries.
// The W0 scan proves it for one real run: a per-run random token rides
// through the pipeline inside synthetic documents, then every sink the run
// wrote is searched for it.
//
//   plantCanary(dir)          writes <dir>/token and <dir>/canary.bson
//   readCanaryFile(path)      the canary documents, each checked, for a reader
//   readCanaryToken(dir)      the token, for the scan
//   scanSinks(token, paths)   { files, hits }: the sink files that hold it
//
// The documents carry the token as a string _id, string values (one between
// characters that JSON escapes), array items, names and values in a map-like
// subdocument, an undeclared top-level name and a binary payload. census.mjs
// appends them to the archive stream in its own synthetic namespace
// (--canary-file); another pipeline, such as the D2 roundtrip or the D3
// rehearsal, can feed the same file to its reader and scan its own sinks.
//
// The token is never printed. It is 16 random bytes as 32 lowercase hex, kept
// in memory and in a mode-600 file in a mode-700 directory, and a result names
// a sink file only: never the form, the offset or the bytes around a hit, and
// a file whose own name holds the token is named by its directory. A sink is
// searched for the token raw and upper-cased, as hex of its bytes in either
// case, as base64 and base64url at each of the three byte alignments, and
// JSON-escaped (one \uXXXX per character, either case; plain JSON and
// canonical EJSON leave a hex token as it is, so the raw form covers them).
//
// Dependency-free (node built-ins and the data-model BSON validator), so a
// workflow can plant and scan without an install.

import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  BsonWalkError,
  validateDocument,
} from "../../../packages/data-model/src/bson-walk.ts";

export const TOKEN_FILE = "token";
export const CANARY_FILE = "canary.bson";
/** How a hit is named when a sink's own name holds the token. */
export const NAME_REDACTED = "<a file name that holds the canary token>";

const TOKEN = /^[0-9a-f]{32}$/;
/** A planted canary file is well under 1 KiB; anything this large is not one. */
const CANARY_FILE_MAX_BYTES = 64 * 1024;

/** Canary failures carry a fixed code and never the token or a document byte. */
export class CanaryError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = "CanaryError";
    this.code = code;
  }
}

function assertToken(token) {
  if (typeof token !== "string" || !TOKEN.test(token)) {
    throw new CanaryError("CANARY_TOKEN_INVALID", "a canary token is 32 lowercase hex");
  }
}

/** A fresh per-run token: 16 random bytes as 32 lowercase hex. */
export function createCanaryToken() {
  return randomBytes(16).toString("hex");
}

// The few BSON element types the canary needs, written byte by byte so that
// planting needs no install. Readers check each document with the data-model
// walker (readCanaryFile), as the census checks archive documents.
const int32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
};
const NUL = Buffer.from([0]);
const element = (type, name, value) => Buffer.concat([Buffer.from([type]), Buffer.from(name, "utf8"), NUL, value]);
const documentOf = (elements) => {
  const body = Buffer.concat(elements);
  return Buffer.concat([int32(body.length + 5), body, NUL]);
};
const string = (name, text) => {
  const bytes = Buffer.from(text, "utf8");
  return element(0x02, name, Buffer.concat([int32(bytes.length + 1), bytes, NUL]));
};
const subdocument = (name, elements) => element(0x03, name, documentOf(elements));
const array = (name, items) => element(0x04, name, documentOf(items.map((item, index) => item(String(index)))));
const binary = (name, bytes) => element(0x05, name, Buffer.concat([int32(bytes.length), Buffer.from([0x00]), bytes]));
const objectId = (name) => element(0x07, name, randomBytes(12));
const boolean = (name, value) => element(0x08, name, Buffer.from([value ? 1 : 0]));

/** The synthetic canary documents for `token`, as raw BSON. */
export function canaryDocuments(token) {
  assertToken(token);
  return [
    documentOf([
      string("_id", token),
      string("value", token),
      string("text", `quoted "${token}", a backslash \\ and a newline\n`),
      array("items", [(i) => string(i, token), (i) => subdocument(i, [string("value", token)])]),
    ]),
    documentOf([
      objectId("_id"),
      subdocument("mixed", [
        string(token, token),
        subdocument("nested", [array(token, [(i) => string(i, token)])]),
      ]),
      string(token, token),
    ]),
    documentOf([
      objectId("_id"),
      binary("payload", Buffer.from(token, "utf8")),
      array("tags", [(i) => subdocument(i, [boolean(token, true)])]),
    ]),
  ].map((bytes) => new Uint8Array(bytes));
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Plants a fresh canary in `dir`, which must be new (its parent existing) or
 * an empty directory that is not a symbolic link: <dir>/token and
 * <dir>/canary.bson, mode 600, in a mode-700 directory, never over a file.
 * Returns the document count only.
 */
export function plantCanary(dir) {
  const stat = lstatOrNull(dir);
  if (stat === null) {
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
        throw new CanaryError("CANARY_DIR_INVALID", "create the canary directory's parent first");
      }
      throw error;
    }
  } else if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new CanaryError("CANARY_DIR_INVALID", "name a new or empty directory, not a link or a file");
  } else if (readdirSync(dir).length > 0) {
    throw new CanaryError("CANARY_DIR_NOT_EMPTY", "name a new or empty directory; each run plants its own canary");
  }
  chmodSync(dir, 0o700);
  const token = createCanaryToken();
  const documents = canaryDocuments(token);
  writeFileSync(join(dir, TOKEN_FILE), `${token}\n`, { mode: 0o600, flag: "wx" });
  writeFileSync(join(dir, CANARY_FILE), Buffer.concat(documents), { mode: 0o600, flag: "wx" });
  return { documents: documents.length };
}

/** The token planted in `dir`. */
export function readCanaryToken(dir) {
  let text;
  try {
    text = readFileSync(join(dir, TOKEN_FILE), "utf8");
  } catch (error) {
    throw new CanaryError("CANARY_TOKEN_UNREADABLE", `the token file cannot be read (${error?.code ?? "error"})`);
  }
  const token = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (!TOKEN.test(token)) {
    throw new CanaryError("CANARY_TOKEN_INVALID", "the token file does not hold one 32-hex token");
  }
  return token;
}

/** Splits canary file bytes into documents, each checked with the BSON walker. */
function decodeCanaryDocuments(bytes) {
  const documents = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset < bytes.length) {
    const left = bytes.length - offset;
    const length = left >= 4 ? view.getInt32(offset, true) : -1;
    if (length < 5 || length > left) {
      throw new CanaryError("CANARY_FILE_INVALID", `document ${documents.length} has a bad length prefix`);
    }
    const document = new Uint8Array(bytes.subarray(offset, offset + length));
    try {
      validateDocument(document);
    } catch (error) {
      if (!(error instanceof BsonWalkError)) throw error;
      throw new CanaryError("CANARY_FILE_INVALID", `document ${documents.length} is not well-formed BSON (${error.code})`);
    }
    documents.push(document);
    offset += length;
  }
  if (documents.length === 0) throw new CanaryError("CANARY_FILE_INVALID", "the canary file holds no document");
  return documents;
}

/** The documents of a canary file: a regular file of concatenated BSON. */
export function readCanaryFile(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    throw new CanaryError("CANARY_FILE_UNREADABLE", `the canary file cannot be read (${error?.code ?? "error"})`);
  }
  if (!stat.isFile()) {
    throw new CanaryError("CANARY_FILE_INVALID", "the canary file must be a regular file, not a link or a directory");
  }
  if (stat.size > CANARY_FILE_MAX_BYTES) {
    throw new CanaryError("CANARY_FILE_INVALID", `the canary file is larger than ${CANARY_FILE_MAX_BYTES} bytes`);
  }
  return decodeCanaryDocuments(readFileSync(path));
}

/** Every byte form of `token` a sink is searched for (see the header). */
function canaryNeedles(token) {
  assertToken(token);
  const bytes = Buffer.from(token, "utf8");
  const hex = bytes.toString("hex");
  const forms = new Set([token, token.toUpperCase(), hex, hex.toUpperCase()]);
  for (let shift = 0; shift < 3; shift += 1) {
    // Base64 of the token after `shift` other bytes: only the 4-character
    // groups made of token bytes alone, since the first group also encodes
    // the bytes before it and the last partial group the bytes after it.
    const shifted = Buffer.concat([Buffer.alloc(shift), bytes]);
    const core = shifted
      .toString("base64")
      .slice(shift === 0 ? 0 : 4, Math.floor(shifted.length / 3) * 4);
    forms.add(core);
    forms.add(core.replaceAll("+", "-").replaceAll("/", "_"));
  }
  const escaped = (upper) =>
    [...token]
      .map((c) => {
        const code = c.charCodeAt(0).toString(16).padStart(4, "0");
        return `\\u${upper ? code.toUpperCase() : code}`;
      })
      .join("");
  forms.add(escaped(false));
  forms.add(escaped(true));
  forms.add(JSON.stringify(token).slice(1, -1));
  return [...forms].map((form) => Buffer.from(form, "utf8"));
}

/**
 * Searches every sink for `token`. A sink is a regular file or a directory,
 * taken recursively; each must exist, and a symbolic link anywhere is
 * refused. A file reached twice is read once. Returns the number of files
 * read and the label of each one that holds the token: its path, with any
 * name that holds the token replaced by NAME_REDACTED.
 */
export function scanSinks(token, paths) {
  const needles = canaryNeedles(token);
  const holds = (bytes) => needles.some((needle) => bytes.indexOf(needle) !== -1);
  const read = new Set();
  const hits = [];
  let files = 0;
  const visit = (path, label, nameHolds) => {
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      throw new CanaryError("SINK_MISSING", `${label} cannot be read (${error?.code ?? "error"})`);
    }
    if (stat.isSymbolicLink()) throw new CanaryError("SINK_IS_LINK", `${label} is a symbolic link; name the file itself`);
    if (stat.isDirectory()) {
      if (nameHolds && !hits.includes(label)) hits.push(label);
      for (const name of readdirSync(path).sort()) {
        const own = holds(Buffer.from(name, "utf8"));
        visit(join(path, name), join(label, own ? NAME_REDACTED : name), nameHolds || own);
      }
      return;
    }
    if (!stat.isFile()) throw new CanaryError("SINK_NOT_FILE", `${label} is not a regular file or a directory`);
    const identity = `${stat.dev}:${stat.ino}`;
    if (read.has(identity)) return;
    read.add(identity);
    files += 1;
    if ((nameHolds || holds(readFileSync(path))) && !hits.includes(label)) hits.push(label);
  };
  for (const path of paths) {
    const own = holds(Buffer.from(path, "utf8"));
    visit(path, own ? NAME_REDACTED : path, own);
  }
  return { files, hits };
}
