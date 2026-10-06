// The archive identity census.json records (#3029, plan errata 11).
//
// Value-free only: the key's shape and its UTC stamp as calendar parts, a
// sha256 hex digest the caller passes in, the prelude server_version when
// the reader provides a plain version, and the first and last oplog
// timestamps as BSON timestamps (seconds and increment). Never the key's
// label, a document value, or an id.

import { archiveKeyShape } from "./archive-age.mjs";

export const CONTENT_SHA256 = /^[0-9a-f]{64}$/;
/** A prelude server_version the census may record. Anything else fails closed. */
export const SERVER_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]{1,16})?$/;

export class ArchiveIdentityError extends Error {
  constructor(code) {
    super(code);
    this.name = "ArchiveIdentityError";
    this.code = code;
  }
}

/** Throws CONTENT_SHA256_INVALID, without the value, unless `value` is 64 lowercase hex. */
export function assertContentSha256(value) {
  if (typeof value !== "string" || !CONTENT_SHA256.test(value)) {
    throw new ArchiveIdentityError("CONTENT_SHA256_INVALID");
  }
  return value;
}

/**
 * The `archive` object for a census result. `archiveKey` and `contentSha256`
 * are omitted when the caller does not pass them. `serverVersion` is the
 * prelude string. `firstTs` and `lastTs` are reader timestamps `{ t, i }`,
 * or both null when the oplog section has no entries.
 */
export function archiveIdentity({
  archiveKey = null,
  contentSha256 = null,
  serverVersion = null,
  firstTs = null,
  lastTs = null,
} = {}) {
  const out = {};
  if (archiveKey !== null) {
    const shape = archiveKeyShape(archiveKey);
    out.key_shape = shape.key_shape;
    out.stamp = shape.stamp;
  }
  if (contentSha256 !== null) out.content_sha256 = assertContentSha256(contentSha256);
  if (serverVersion !== null && serverVersion !== undefined) {
    if (typeof serverVersion !== "string" || !SERVER_VERSION.test(serverVersion)) {
      throw new ArchiveIdentityError("SERVER_VERSION_INVALID");
    }
    out.server_version = serverVersion;
  }
  if (firstTs !== null || lastTs !== null) {
    const ts = (value) =>
      value !== null &&
      Number.isSafeInteger(value.t) &&
      value.t >= 0 &&
      Number.isSafeInteger(value.i) &&
      value.i >= 0;
    if (!ts(firstTs) || !ts(lastTs)) throw new ArchiveIdentityError("OPLOG_TS_INVALID");
    out.oplog = {
      first: { seconds: firstTs.t, increment: firstTs.i },
      last: { seconds: lastTs.t, increment: lastTs.i },
    };
  }
  return out;
}
