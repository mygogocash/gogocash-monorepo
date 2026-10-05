/**
 * Probe 5 (plan §14.2-A.5, for the §7.1 expanded-event handlers): which DDL
 * a `showExpandedEvents` stream reports, with which metadata.
 *
 * WORKLOAD. An explicit createCollection, an implicit creation by insert,
 * createIndexes, three collMods (hide an index; enable pre- and post-images;
 * disable them again, between two markers), dropIndexes, renameCollection
 * and drop.
 *
 * PASS. create, createIndexes, modify, dropIndexes, rename and drop are all
 * observed, and operationDescription is present on each type the server
 * documents it for (all but drop). Whether implicit creation emits `create`,
 * whether drop carries operationDescription, and whether the images-off
 * collMod (the events between its two markers) emits `modify` are recorded as
 * the variant.
 *
 * NEGATIVE CONTROL. The same window read without showExpandedEvents hides
 * create, createIndexes, modify and dropIndexes, and still delivers exactly
 * the p5_implicit insert, the rename and the drop (`plain-stream`), which
 * proves the plain stream read the same window and the option is what
 * surfaces the DDL (the bridge must set it).
 *
 * Each observed type maps to its §7.1 handler class: create → alert+collMod;
 * createIndexes, dropIndexes, modify → index-drift; rename, drop → halt.
 */

const HANDLERS = {
  create: "alert+collMod",
  createIndexes: "index-drift",
  dropIndexes: "index-drift",
  modify: "index-drift",
  rename: "halt",
  drop: "halt",
};
const DESCRIBED = ["create", "createIndexes", "modify", "dropIndexes", "rename"];
const EXPANDED_ONLY = ["create", "createIndexes", "modify", "dropIndexes"];

async function run(ctx) {
  const { db } = ctx;
  const start = await ctx.marker("p5-start");
  await db.createCollection("p5_explicit");
  await db.collection("p5_implicit").insertOne({ _id: "p5-implicit", n: 1 });
  await db.collection("p5_explicit").createIndex({ k: 1 }, { name: "k_1" });
  await db.command({ collMod: "p5_explicit", index: { name: "k_1", hidden: true } });
  await db.command({ collMod: "p5_explicit", changeStreamPreAndPostImages: { enabled: true } });
  const imagesOffStart = await ctx.marker("p5-images-off");
  await db.command({ collMod: "p5_explicit", changeStreamPreAndPostImages: { enabled: false } });
  const imagesOffEnd = await ctx.marker("p5-images-off-end");
  await db.collection("p5_explicit").dropIndex("k_1");
  await db.collection("p5_explicit").rename("p5_renamed");
  await db.collection("p5_renamed").drop();
  const end = await ctx.marker("p5-end");

  const read = (options) =>
    ctx.capture({ start: start.ts, until: (meta) => ctx.isMarker(meta, end), options, batchSize: 50 });
  const expanded = await read({ showExpandedEvents: true });
  const plain = await read({});
  if (expanded.error || plain.error) {
    return {
      status: "FAIL",
      variant: "stream-error",
      control: `error=${expanded.error ?? plain.error}`,
    };
  }

  const ours = (events) =>
    events.filter((meta) => meta.coll && meta.coll.startsWith("p5_") && meta.op in HANDLERS);
  const seen = new Map();
  for (const meta of ours(expanded.events)) {
    const entry = seen.get(meta.op) ?? { count: 0, described: 0, colls: new Set() };
    entry.count += 1;
    if (meta.hasOperationDescription) entry.described += 1;
    entry.colls.add(meta.coll);
    seen.set(meta.op, entry);
  }
  const allTypes = Object.keys(HANDLERS).every((op) => seen.has(op));
  const describedOk = DESCRIBED.every((op) => seen.get(op)?.described === seen.get(op)?.count);
  const implicitCreate = seen.get("create")?.colls.has("p5_implicit") ?? false;
  const dropDescribed = (seen.get("drop")?.described ?? 0) > 0;
  const hiddenWithout = EXPANDED_ONLY.every(
    (op) => !ours(plain.events).some((meta) => meta.op === op),
  );

  // The images-off collMod: the modify events between its two markers.
  const from = expanded.events.findIndex((meta) => ctx.isMarker(meta, imagesOffStart));
  const to = expanded.events.findIndex((meta) => ctx.isMarker(meta, imagesOffEnd));
  const imagesOffModify =
    from >= 0 && to > from
      ? expanded.events.slice(from + 1, to).filter((meta) => meta.op === "modify" && meta.coll === "p5_explicit")
          .length
      : -1;

  // The plain stream must have read the same window: the insert that created
  // p5_implicit, then the rename and the drop, and nothing else of ours.
  const plainOurs = plain.events.filter((meta) => meta.coll && meta.coll.startsWith("p5_"));
  const plainOps = plainOurs.map((meta) => meta.op);
  const plainStream = plainOps.length <= 10 ? plainOps.join(",") || "empty" : `${plainOps.length}-events`;
  const plainExpected =
    plainOps.join(",") === "insert,rename,drop" && plainOurs[0].coll === "p5_implicit";
  const ok = allTypes && describedOk && hiddenWithout && plainExpected;

  return {
    status: ok ? "PASS" : "FAIL",
    variant: `implicit-create=${implicitCreate ? "emitted" : "silent"}, drop-operationDescription=${
      dropDescribed ? "present" : "absent"
    }, modify-events=${seen.get("modify")?.count ?? 0}, images-off-modify=${imagesOffLabel(imagesOffModify)}`,
    control: `types-seen=${[...seen.keys()].length} of ${Object.keys(HANDLERS).length}; without-showExpandedEvents=${
      hiddenWithout ? "ddl-hidden" : "ddl-visible"
    }; plain-stream=${plainStream}`,
    observed: {
      ...Object.fromEntries(
        Object.keys(HANDLERS).flatMap((op) => [
          [`${op}Count`, seen.get(op)?.count ?? 0],
          [`${op}Described`, seen.get(op)?.described ?? 0],
        ]),
      ),
      imagesOffModify,
      plainEvents: plainOurs.length,
    },
  };
}

function imagesOffLabel(count) {
  if (count < 0) return "unbracketed";
  if (count === 0) return "silent";
  return count === 1 ? "emitted" : `${count}-events`;
}

export default { probe: 5, name: "expanded-events", run };
