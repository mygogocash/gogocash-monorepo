/**
 * The one reader of docs/migration/call-sites/. Each shard is one source file.
 * Module rows are the sum of that module's shards. The rows jsonl files are
 * written only with `--totals` and are not what a Part regenerates.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Shard objects under docs/migration/call-sites/, sorted by source path. */
export function listCallSiteShards(repoRoot) {
  const root = path.join(repoRoot, "docs/migration/call-sites");
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".json")) files.push(full);
    }
  };
  walk(root);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files.map((file) => JSON.parse(readFileSync(file, "utf8")));
}

/**
 * One row per module: `{ module, models: [{ model, calls }] }`.
 * Modules are sorted by name. Models are sorted by calls descending, then name.
 */
export function readCallSiteModuleModels(repoRoot) {
  const folders = new Map();
  for (const shard of listCallSiteShards(repoRoot)) {
    const models = folders.get(shard.module) ?? new Map();
    folders.set(shard.module, models);
    for (const model of shard.models ?? []) {
      const row = models.get(model.model) ?? { model: model.model, calls: 0 };
      row.calls += model.calls;
      models.set(model.model, row);
    }
  }
  return [...folders.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([module, models]) => ({
      module,
      models: [...models.values()].sort(
        (a, b) =>
          b.calls - a.calls || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
      ),
    }));
}
