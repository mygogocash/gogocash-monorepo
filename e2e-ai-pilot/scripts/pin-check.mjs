import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const deps = {
  ...(manifest.dependencies ?? {}),
  ...(manifest.devDependencies ?? {}),
};

const loose = Object.entries(deps).filter(([, version]) =>
  /[~^]|x|X|\*/.test(String(version)),
);

if (loose.length > 0) {
  console.error(
    "e2e-ai-pilot pins must be exact versions (no ^, ~, or ranges):\n" +
      loose.map(([name, version]) => `  ${name}: ${version}`).join("\n"),
  );
  process.exit(1);
}
