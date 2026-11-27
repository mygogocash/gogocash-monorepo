#!/usr/bin/env node
// Wire git to the versioned .githooks/ directory (issue #539). Invoked by the
// root `prepare` npm script, so it activates on `npm install`. No-ops outside a
// git work tree (e.g. tarball installs) so it never breaks a non-git environment.
//
// This wires BOTH hooks, and since GitHub Actions was retired for cost they are
// the only automated checks this repo has:
//   pre-commit — gitleaks secret scan (blocking)
//   pre-push   — typecheck / lint / tests / knip for the workspaces you touched
//
// Uses execFileSync with argument arrays (no shell) — no interpolation, no
// command-injection surface.
import { execFileSync } from "node:child_process";

import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

try {
  execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
    stdio: "ignore",
    env: scrubGitEnv(),
  });
} catch {
  process.exit(0); // not a git checkout — nothing to wire
}

try {
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
    stdio: "ignore",
    env: scrubGitEnv(),
  });
  console.log("[hooks] core.hooksPath -> .githooks (pre-commit + pre-push active)");
} catch (err) {
  // Kept non-fatal so a `git config` failure cannot break every `npm install`.
  // But it is no longer harmless: there is no CI behind these hooks any more, so
  // an unwired checkout has NO secret scan and NO gate. Loud on purpose.
  console.warn(
    `[hooks] WARNING: could not set core.hooksPath: ${err?.message ?? err}\n` +
      "[hooks] This checkout has no secret scan and no pre-push gate, and there is\n" +
      "[hooks] no CI behind them. Fix with: git config core.hooksPath .githooks",
  );
}
