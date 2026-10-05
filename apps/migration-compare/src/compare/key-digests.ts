// The truth keys of one namespace, held as 8-byte digests (#3017 K3).
//
// The extras pass must tell whether a raw.docs key belongs to the T0 truth
// without keeping every truth key in memory. Each key is reduced to the first
// 8 bytes of its SHA-256, appended to a growable buffer, sorted once when the
// archive is read, and looked up by binary search: 8 bytes per document and
// no id held in any readable form. Two different keys share a digest with
// probability about n^2 / 2^65 for n keys in one namespace; such a collision
// can hide one extra row, never invent a diff.

import { createHash } from "node:crypto";

const INITIAL_CAPACITY = 64;

function digestOf(key: Uint8Array): bigint {
  const hash = createHash("sha256").update(key).digest();
  return hash.readBigUInt64BE(0);
}

export class KeyDigestSet {
  #digests = new BigUint64Array(INITIAL_CAPACITY);
  #count = 0;
  #sealed = false;

  /** Keys added so far, duplicates included. */
  get size(): number {
    return this.#count;
  }

  add(key: Uint8Array): void {
    if (this.#sealed) throw new Error("key-digests-sealed");
    if (this.#count === this.#digests.length) {
      const grown = new BigUint64Array(this.#digests.length * 2);
      grown.set(this.#digests);
      this.#digests = grown;
    }
    this.#digests[this.#count] = digestOf(key);
    this.#count += 1;
  }

  /** Sorts the digests; no key can be added afterwards. Idempotent. */
  seal(): void {
    if (this.#sealed) return;
    this.#digests = this.#digests.slice(0, this.#count).sort();
    this.#sealed = true;
  }

  has(key: Uint8Array): boolean {
    if (!this.#sealed) throw new Error("key-digests-not-sealed");
    const target = digestOf(key);
    let low = 0;
    let high = this.#count - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const value = this.#digests[mid]!;
      if (value === target) return true;
      if (value < target) low = mid + 1;
      else high = mid - 1;
    }
    return false;
  }
}
