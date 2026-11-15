#!/usr/bin/env node
/**
 * Writes the synthetic data of the timed copy (#6343) as COPY text files, one
 * or more per collection, and `manifest.json` with each collection's row
 * count, bytes and checksum. Not part of the freeze, so not in the budget.
 *
 *   node generate.mjs [--out <dir>] [--seed <n>]
 *
 * Inputs: S0.10's counts, average sizes and index names (see model.mjs). It
 * connects to nothing.
 */
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { planCollection, print, readInputs, rowHash, rowLines } from "./model.mjs";

export const SEED = 6343;
const CHUNK_ROWS = 200_000;

export const inputsDigest = (inputs) =>
  createHash("sha256").update(JSON.stringify(inputs)).digest("hex");

export function generate({ inputs, outDir, seed, chunkRows = CHUNK_ROWS }) {
  mkdirSync(outDir, { recursive: true });
  const collections = inputs.map((input, ordinal) => {
    const plan = planCollection(input, ordinal);
    const files = [];
    let [rows, bytes, sum, fd, batch] = [0, 0, 0n, null, []];
    const flush = () => {
      if (batch.length > 0) writeSync(fd, `${batch.join("\n")}\n`);
      batch = [];
    };
    for (const line of rowLines(plan, seed)) {
      if (rows % chunkRows === 0) {
        if (fd !== null) {
          flush();
          closeSync(fd);
        }
        files.push(`${String(ordinal).padStart(3, "0")}-${files.length}.copy`);
        fd = openSync(path.join(outDir, files.at(-1)), "w");
      }
      batch.push(line);
      if (batch.length >= 5_000) flush();
      rows += 1;
      bytes += line.length;
      sum += rowHash(line);
    }
    if (fd !== null) {
      flush();
      closeSync(fd);
    }
    return { name: plan.name, rows, bytes, checksum: sum.toString(), files };
  });
  const manifest = { seed, inputs_sha256: inputsDigest(inputs), collections };
  writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { out: { type: "string", default: "out" }, seed: { type: "string", default: String(SEED) } } });
  const started = performance.now();
  const manifest = generate({ inputs: readInputs(), outDir: values.out, seed: Number(values.seed) });
  const total = (key) => manifest.collections.reduce((s, c) => s + c[key], 0);
  print({
    step: "generate",
    seed: manifest.seed,
    collections: manifest.collections.length,
    rows: total("rows"),
    bytes: total("bytes"),
    files: manifest.collections.reduce((s, c) => s + c.files.length, 0),
    ms: Math.round(performance.now() - started),
  });
}
