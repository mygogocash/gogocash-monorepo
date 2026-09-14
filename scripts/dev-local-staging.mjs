#!/usr/bin/env node
/**
 * Start api (:8080), admin (:3000), and customer app web (:8081) for local staging dev.
 *
 * Run setup first: node scripts/setup-local-staging.mjs
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

const required = [
  join(root, "apps/admin/.env.local"),
  join(root, "apps/app/.env"),
];

for (const file of required) {
  if (!existsSync(file)) {
    console.error(`Missing ${file} — run: node scripts/setup-local-staging.mjs`);
    process.exit(1);
  }
}

const children = [];

function start(label, cwd, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, FORCE_COLOR: "1", ...extraEnv },
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      console.error(`[${label}] stopped (${signal}) — other services keep running`);
    } else if (code !== 0) {
      console.error(`[${label}] exited with code ${code} — other services keep running`);
    }
  });
  children.push({ label, child });
  console.log(`[${label}] started (pid ${child.pid})`);
}

function shutdown() {
  for (const { label, child } of children) {
    if (!child.killed) {
      console.log(`[${label}] shutting down…`);
      child.kill("SIGTERM");
    }
  }
}

process.on("SIGINT", () => {
  console.log("\nStopping local stack…");
  shutdown();
  process.exit(0);
});

console.log(`
GoGoCash local stack
  API (NestJS)     → http://localhost:8080
  Admin (Next.js)  → http://localhost:3000
  Customer (Expo)  → http://localhost:8081
  Swagger          → http://localhost:8080/doc_68bf99fed9667685c1637607
`);

const apiDist = join(root, "apps/api/dist/main.js");
if (existsSync(apiDist)) {
  start("api", join(root, "apps/api"), "node", ["dist/main.js"], {
    NODE_PATH: join(root, "apps/api/node_modules"),
  });
} else {
  start("api", join(root, "apps/api"), "npm", ["run", "start:dev"], {
    NODE_OPTIONS: "--max-old-space-size=4096",
  });
}
// Stagger starts so ports bind cleanly.
setTimeout(() => {
  start("admin", join(root, "apps/admin"), "npm", ["run", "dev"]);
}, 2500);
setTimeout(() => {
  start("app", join(root, "apps/app"), "npx", ["expo", "start", "--web", "--port", "8081"]);
}, 5000);
