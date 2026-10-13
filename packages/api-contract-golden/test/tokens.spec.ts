import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { GOLDEN_ADMIN_SECRET, mintAdminToken } from "../src/index.ts";

const NOW_MS = 1_790_000_000_000;

describe("mintAdminToken", () => {
  it("signs what AdminSessionService.issueTokens signs: jsonwebtoken's bytes, the same claim order", () => {
    const token = mintAdminToken({ sub: "64f0c0ffee0000000000a001", email: "a@example.test", username: "a", role: "viewer", session_version: 3 }, NOW_MS);
    const iat = 1_790_000_000 - 60;
    const expected = jwt.sign(
      { sub: "64f0c0ffee0000000000a001", typ: "admin_access", session_channel: "web", email: "a@example.test", username: "a", role: "viewer", session_version: 3, iat, exp: iat + 900 },
      // iat is in the payload, so jsonwebtoken keeps it where it is instead of stamping its own.
      GOLDEN_ADMIN_SECRET,
    );
    expect(token).toBe(expected);
  });

  it("leaves out absent claims as JSON.stringify does, and adds session_generation only when given", () => {
    const [, payload] = mintAdminToken({ sub: "64f0c0ffee0000000000a001", session_channel: "native", session_generation: "native-gen-1" }, NOW_MS).split(".");
    expect(Object.keys(JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")))).toEqual([
      "sub",
      "typ",
      "session_channel",
      "session_version",
      "session_generation",
      "iat",
      "exp",
    ]);
  });

  it("verifies with the golden secret at the scenario clock, and fails with the other secret or once expired", () => {
    const at = { clockTimestamp: NOW_MS / 1000 };
    expect(jwt.verify(mintAdminToken({ sub: "64f0c0ffee0000000000a001" }, NOW_MS), GOLDEN_ADMIN_SECRET, at)).toMatchObject({ sub: "64f0c0ffee0000000000a001" });
    expect(() => jwt.verify(mintAdminToken({ sub: "64f0c0ffee0000000000a001", secret: "other" }, NOW_MS), GOLDEN_ADMIN_SECRET, at)).toThrow(/invalid signature/);
    expect(() => jwt.verify(mintAdminToken({ sub: "64f0c0ffee0000000000a001", issuedSecondsAgo: 1_000 }, NOW_MS), GOLDEN_ADMIN_SECRET, at)).toThrow(/expired/);
  });
});
