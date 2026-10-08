#!/usr/bin/env node
/**
 * canary-plant — apply a gogocash-compare-canary-plan/v1 to Mongo (#3017).
 *
 * Founder item 3017-F-canary decides who holds COMPARE_CANARY_MONGO_URI and
 * COMPARE_CANARY_SIGNING_KEY_FILE (signing is a separate step: canary sign).
 * This script only plants; it never signs and never prints a document value,
 * an ObjectId or a connection string.
 *
 * USAGE.
 *   COMPARE_CANARY_MONGO_URI='mongodb://…' \
 *     node scripts/migration/canary-plant.mjs --plan <plan.json> [--out <receipt.json>]
 *   COMPARE_CANARY_MONGO_URI='…' \
 *     node scripts/migration/canary-plant.mjs --plan <plan.json> --dry-run
 *
 * Exit 0 planted (or dry-run), 2 usage, 4 refused (missing URI / bad plan),
 * 1 plant failure.
 */
import { readFileSync, writeFileSync, chmodSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const USAGE =
  "usage: canary-plant.mjs --plan <plan.json> [--out <receipt.json>] [--dry-run]";

const LOG = "[canary-plant]";
const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = { plan: null, out: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--plan" && argv[i + 1]) args.plan = argv[++i];
    else if (arg === "--out" && argv[i + 1]) args.out = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
    else return null;
  }
  return args.plan ? args : null;
}

function errorCode(error) {
  if (error && typeof error.code === "string") return error.code;
  if (error && typeof error.name === "string") return error.name;
  return "unknown";
}

async function loadPlantModule() {
  const plantPath = join(HERE, "../../apps/migration-compare/src/canary/plant.ts");
  return import(pathToFileURL(plantPath).href);
}

async function main(argv, env = process.env) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(USAGE);
    return 2;
  }

  let text;
  try {
    text = readFileSync(args.plan, "utf8");
  } catch {
    console.error(`${LOG} plan-unreadable`);
    return 4;
  }

  const { plantActionsFromPlanText, plantReceiptOf, CanaryPlantError } = await loadPlantModule();
  let plan;
  try {
    plan = plantActionsFromPlanText(text);
  } catch (error) {
    if (error instanceof CanaryPlantError || error?.name === "CanaryPlantError") {
      console.error(`${LOG} ${error.code ?? error.message}`);
      return 4;
    }
    throw error;
  }

  if (args.dryRun) {
    const receipt = plantReceiptOf(plan, 0);
    const line = JSON.stringify({ ...receipt, dry_run: true });
    if (args.out) {
      writeFileSync(args.out, `${line}\n`, { mode: 0o600 });
      chmodSync(args.out, 0o600);
    }
    console.log(line);
    console.error(`${LOG} dry-run: ${plan.actions.length} actions in ${plan.ns}`);
    return 0;
  }

  const uri = env.COMPARE_CANARY_MONGO_URI;
  if (!uri) {
    console.error(`${LOG} COMPARE_CANARY_MONGO_URI is not set (founder item 3017-F-canary)`);
    return 4;
  }

  let MongoClient;
  let EJSON;
  try {
    ({ MongoClient, EJSON } = require("mongodb"));
  } catch {
    console.error(`${LOG} mongodb-driver-missing`);
    return 4;
  }

  const dot = plan.ns.indexOf(".");
  const database = plan.ns.slice(0, dot);
  const collection = plan.ns.slice(dot + 1);

  let client;
  let applied = 0;
  try {
    client = new MongoClient(uri, {
      directConnection: true,
      serverSelectionTimeoutMS: 30_000,
      appName: "gogocash-script-canary-plant",
    });
    await client.connect();
    const coll = client.db(database).collection(collection);
    for (const action of plan.actions) {
      if (action.kind === "insert") {
        await coll.insertOne(EJSON.deserialize(action.payload));
      } else if (action.kind === "update") {
        const { filter, update } = action.payload;
        await coll.updateOne(EJSON.deserialize(filter), EJSON.deserialize(update));
      } else if (action.kind === "delete") {
        const { filter } = action.payload;
        await coll.deleteOne(EJSON.deserialize(filter));
      } else {
        const _exhaustive = action.kind;
        throw new Error(`unhandled plant action: ${String(_exhaustive)}`);
      }
      applied += 1;
    }
  } catch (error) {
    console.error(`${LOG} plant-failed (${errorCode(error)})`);
    return 1;
  } finally {
    if (client) await client.close().catch(() => {});
  }

  const receipt = plantReceiptOf(plan, applied);
  const line = JSON.stringify(receipt);
  if (args.out) {
    writeFileSync(args.out, `${line}\n`, { mode: 0o600 });
    chmodSync(args.out, 0o600);
  }
  console.log(line);
  console.error(`${LOG} planted ${applied} actions in ${plan.ns}`);
  return 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}

export { main, parseArgs };
