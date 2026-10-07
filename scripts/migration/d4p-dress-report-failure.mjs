#!/usr/bin/env node
/**
 * Posts the D4-P dress fail code to GitHub (commit status + check run) so a
 * Depot job with an empty CheckRun payload is still diagnosable. Reads
 * $RUNNER_TEMP/d4p-dress.{err,out}. Never prints a token, URI, or host.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const LINE = /^(d4p-dress-rehearsal:|load: |verify: )/;

function readCapture(temp, name) {
  const path = join(temp, name);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export async function reportDressFailure(env = process.env) {
  const temp = env.RUNNER_TEMP ?? "";
  const errText = readCapture(temp, "d4p-dress.err");
  const outText = readCapture(temp, "d4p-dress.out");
  const lines = `${errText}\n${outText}`.split("\n").filter((line) => LINE.test(line));
  const desc = (lines.slice(-5).join(" | ") || "dress rehearsal failed").slice(0, 140);
  const body = [desc, "", errText.trim().split("\n").slice(-40).join("\n")].join("\n").slice(0, 65000);
  const base = env.GITHUB_API_URL || "https://api.github.com";
  const repo = env.GITHUB_REPOSITORY;
  const sha = env.HEAD_SHA;
  const token = env.GITHUB_TOKEN;
  if (!repo || !sha || !token) return "skipped";
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };
  await Promise.all([
    fetch(`${base}/repos/${repo}/statuses/${sha}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ state: "failure", context: "d4p-dress-error", description: desc }),
    }),
    fetch(`${base}/repos/${repo}/check-runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "d4p-dress-error",
        head_sha: sha,
        status: "completed",
        conclusion: "failure",
        output: { title: desc, summary: body },
      }),
    }),
  ]);
  return "posted";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  reportDressFailure().then(() => {
    process.exitCode = 0;
  }).catch(() => {
    process.exitCode = 0;
  });
}
