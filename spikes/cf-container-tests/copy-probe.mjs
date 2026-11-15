#!/usr/bin/env node
/**
 * Copies the #6339 probe (scripts/migration/neon-tcp-probe.mjs) into the
 * container's build folder and prints its SHA-256, so the image runs the same
 * file S0.2a ran. The copy is ignored by git; every npm script here runs this
 * first, and test/config.test.mjs checks the copy is byte for byte the source.
 */
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(here, "..", "..", "scripts", "migration", "neon-tcp-probe.mjs");
const target = path.join(here, "container", "neon-tcp-probe.mjs");

copyFileSync(source, target);
const sha256 = createHash("sha256").update(readFileSync(target)).digest("hex");
console.log(`probe copied: container/neon-tcp-probe.mjs sha256 ${sha256}`);
