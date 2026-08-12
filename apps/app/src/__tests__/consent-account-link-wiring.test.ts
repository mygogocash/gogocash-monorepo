import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(resolve(sourceRoot, path), "utf8");

describe("consent account-link root wiring (#1496)", () => {
  it("mounts exactly one session-driven repair bridge in the root providers", () => {
    const source = read("providers/AppProviders.tsx");
    expect(source.match(/<ConsentAccountLinkBridge session=\{session\} \/>/g)).toHaveLength(
      1,
    );
  });

  it("keeps the bridge event-driven with no timer or polling primitive", () => {
    const source = read("pdpa/ConsentAccountLinkBridge.tsx");
    expect(source).toContain("useEffect");
    expect(source).not.toMatch(/setInterval|setTimeout|AppState/);
  });
});
