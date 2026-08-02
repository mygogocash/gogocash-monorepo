import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

describe("useGoGoTrackApi fixtures guard", () => {
  it("useGoGoTrackApi > given fixtures mode > then it skips the live API so demo sessions are not force-logged out", () => {
    const source = fs.readFileSync(
      path.join(mobileRoot, "src/gototrack/useGoGoTrackApi.ts"),
      "utf8",
    );

    expect(source).toContain('env.accountDataSource !== "backend"');
  });

  it("useGoGoTrackApi > given backend mode without usable JWT > then stays disabled (PH-0.2 ingestion storm)", () => {
    const source = fs.readFileSync(
      path.join(mobileRoot, "src/gototrack/useGoGoTrackApi.ts"),
      "utf8",
    );

    expect(source).toContain("hasUsableMobileSessionToken");
    expect(source).toContain('hasUsableMobileSessionToken(session, "backend")');
  });

  it("useGoGoTrackApi > binds the wrapper to the captured identity and drops an exact stale session before the replacement effect", () => {
    const source = fs.readFileSync(
      path.join(mobileRoot, "src/gototrack/useGoGoTrackApi.ts"),
      "utf8",
    );

    expect(source).toContain("createGoGoTrackApi(client, requestIdentity)");
    expect(source).toContain(
      "apiState.identity.accessToken !== requestIdentity.accessToken",
    );
    expect(source).toContain(
      "apiState.identity.accountId !== requestIdentity.accountId",
    );
    expect(source).toContain("syncGoGoTrackPromptCoordinatorAccountScope");
  });
});

describe("useGoGoTrackSettings JWT gate (PH-0.2)", () => {
  it("gates the live settings query on usable backend JWT and disables auth retries / focus refetch", () => {
    const source = fs.readFileSync(
      path.join(mobileRoot, "src/gototrack/useGoGoTrackSettings.ts"),
      "utf8",
    );

    expect(source).toContain("hasUsableMobileSessionToken");
    expect(source).toContain('hasUsableMobileSessionToken(session, "backend")');
    expect(source).toContain("refetchOnWindowFocus: false");
    expect(source).toMatch(/status\s*===\s*401|status\s*===\s*403|401.*403/);
  });
});

describe("GoGoTrackBackgroundPromptBridge JWT gate (PH-0.2)", () => {
  it("does not fetch settings without a usable backend JWT", () => {
    const bridge = fs.readFileSync(
      path.join(mobileRoot, "src/gototrack/GoGoTrackBackgroundPromptBridge.tsx"),
      "utf8",
    );
    const settings = fs.readFileSync(
      path.join(mobileRoot, "src/gototrack/useGoGoTrackSettings.ts"),
      "utf8",
    );

    // Bridge uses the shared settings hook — JWT gate lives in the hook so
    // root mount cannot storm /gototrack/settings without a session.
    expect(bridge).toContain("useGoGoTrackSettings");
    expect(settings).toContain("hasUsableMobileSessionToken");
  });
});
