import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const CHILD = fileURLToPath(new URL("./memory-child.ts", import.meta.url));
const MiB = 1024 * 1024;

it("keeps memory bounded on a 200 MB archive (compressed and uncompressed)", () => {
  const result = spawnSync(
    process.execPath,
    ["--expose-gc", "--max-old-space-size=256", CHILD],
    {
      encoding: "utf8",
      env: { ...process.env, TOTAL_MB: "200" },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  const [docs, compressed, peak] = result.stdout.trim().split(" ").map(Number);
  expect(docs).toBeGreaterThan(150);
  // Random payloads do not compress, so the gzip stream is 200 MB too.
  expect(compressed).toBeGreaterThan(200 * MiB);
  expect(peak).toBeLessThan(128 * MiB);
}, 120_000);
