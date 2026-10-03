import { describe, expect, it } from "vitest";

import {
  foldTransaction,
  type ChangeEvent,
  type FoldResult,
} from "../../src/transform/fold.ts";
import { doc, int32, objectId, str } from "../fixtures/raw-bson-writer.ts";

const NS = "gogocash.users";
const OID = Uint8Array.from({ length: 12 }, (_, i) => 0xc0 + i);
const keyA = doc(objectId("_id", OID));
const keyB = doc(
  objectId(
    "_id",
    OID.map((b) => b ^ 0xff),
  ),
);
/** A post-image: the key's _id element, then a counter. */
const image = (key: Uint8Array, n: number) =>
  doc(key.slice(4, key.length - 1), int32("n", n));

const insert = (
  documentKey: Uint8Array,
  postImage: Uint8Array,
  ns = NS,
): ChangeEvent => ({
  op: "insert",
  ns,
  documentKey,
  postImage,
});
const update = (
  documentKey: Uint8Array,
  postImage: Uint8Array | null,
  ns = NS,
): ChangeEvent => ({ op: "update", ns, documentKey, postImage });
const replace = (
  documentKey: Uint8Array,
  postImage: Uint8Array,
  ns = NS,
): ChangeEvent => ({
  op: "replace",
  ns,
  documentKey,
  postImage,
});
const remove = (documentKey: Uint8Array, ns = NS): ChangeEvent => ({
  op: "delete",
  ns,
  documentKey,
  postImage: null,
});

describe("foldTransaction", () => {
  it("folds three updates to one document into the last image", () => {
    const images = [1, 2, 3].map((n) => image(keyA, n));
    const out = foldTransaction(images.map((img) => update(keyA, img)));
    expect(out).toEqual<FoldResult[]>([
      { kind: "upsert", ns: NS, documentKey: keyA, postImage: images[2]! },
    ]);
  });

  it("folds insert then update into the update's image", () => {
    const out = foldTransaction([
      insert(keyA, image(keyA, 1)),
      update(keyA, image(keyA, 2)),
    ]);
    expect(out).toEqual([
      { kind: "upsert", ns: NS, documentKey: keyA, postImage: image(keyA, 2) },
    ]);
  });

  it("folds insert then delete into a delete", () => {
    const out = foldTransaction([insert(keyA, image(keyA, 1)), remove(keyA)]);
    expect(out).toEqual([{ kind: "delete", ns: NS, documentKey: keyA }]);
  });

  it("folds delete then insert into the inserted image", () => {
    const out = foldTransaction([remove(keyA), insert(keyA, image(keyA, 4))]);
    expect(out).toEqual([
      { kind: "upsert", ns: NS, documentKey: keyA, postImage: image(keyA, 4) },
    ]);
  });

  it("keeps two documents in first-seen order", () => {
    const out = foldTransaction([
      update(keyB, image(keyB, 1)),
      update(keyA, image(keyA, 2)),
      update(keyB, image(keyB, 3)),
    ]);
    expect(out.map((r) => r.documentKey)).toEqual([keyB, keyA]);
    expect(out[0]).toEqual({
      kind: "upsert",
      ns: NS,
      documentKey: keyB,
      postImage: image(keyB, 3),
    });
  });

  it("keeps an ObjectId key and its hex string key apart", () => {
    const hexKey = doc(
      str(
        "_id",
        Array.from(OID, (b) => b.toString(16).padStart(2, "0")).join(""),
      ),
    );
    const out = foldTransaction([update(keyA, image(keyA, 1)), remove(hexKey)]);
    expect(out).toEqual([
      { kind: "upsert", ns: NS, documentKey: keyA, postImage: image(keyA, 1) },
      { kind: "delete", ns: NS, documentKey: hexKey },
    ]);
  });

  it("keeps the same key in two namespaces apart", () => {
    const out = foldTransaction([
      remove(keyA, "gogocash.a"),
      remove(keyA, "gogocash.b"),
    ]);
    expect(out.map((r) => r.ns)).toEqual(["gogocash.a", "gogocash.b"]);
  });

  it("compares keys by bytes, not by object identity", () => {
    const out = foldTransaction([
      update(keyA, image(keyA, 1)),
      update(Uint8Array.from(keyA), image(keyA, 2)),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "upsert", postImage: image(keyA, 2) });
  });

  it("reports a final update without an image as image-missing, never a guess", () => {
    const out = foldTransaction([
      insert(keyA, image(keyA, 1)),
      update(keyA, null),
    ]);
    expect(out).toEqual([{ kind: "image-missing", ns: NS, documentKey: keyA }]);
  });

  it("lets a later image replace an earlier missing one", () => {
    const out = foldTransaction([
      update(keyA, null),
      replace(keyA, image(keyA, 5)),
    ]);
    expect(out).toEqual([
      { kind: "upsert", ns: NS, documentKey: keyA, postImage: image(keyA, 5) },
    ]);
  });

  it("returns nothing for no events and refuses an unknown op", () => {
    expect(foldTransaction([])).toEqual([]);
    expect(() =>
      foldTransaction([{ ...remove(keyA), op: "drop" as unknown as "delete" }]),
    ).toThrow(TypeError);
  });
});
