#!/usr/bin/env node
/**
 * Shared helpers for verify-gogocash scripts. Local stack only.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../../../..");

// Prefer localhost over 127.0.0.1 so cookies match NEXTAUTH_URL=http://localhost:3000.
export const API_URL = process.env.VERIFY_API_URL ?? "http://localhost:8080";
export const ADMIN_URL = process.env.VERIFY_ADMIN_URL ?? "http://localhost:3000";

export function sanitizeBranch(name) {
  return String(name || "unknown")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "unknown";
}

export function currentBranch() {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
  } catch {
    return process.env.VERIFY_BRANCH || "unknown";
  }
}

export function evidenceDir(branch = currentBranch()) {
  const dir = path.join(REPO_ROOT, ".verify-evidence", sanitizeBranch(branch));
  fs.mkdirSync(path.join(dir, "screenshots"), { recursive: true });
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "video"), { recursive: true });
  return dir;
}

export async function fetchOk(url, { timeoutMs = 5_000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: String(err?.message || err) };
  } finally {
    clearTimeout(t);
  }
}

export function writeVerdict(dir, body) {
  const file = path.join(dir, "verdict.md");
  fs.writeFileSync(file, body.endsWith("\n") ? body : `${body}\n`, "utf8");
  return file;
}
