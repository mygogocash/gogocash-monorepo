import {
  SignJWT,
  exportJWK,
  generateKeyPair,
  type JWK,
  type KeyLike,
} from "jose";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The gate fetches Cloudflare's team JWKS in production. Tests swap only that
// fetch for a local key set, so jwtVerify and every claim check stay real.
const jwks = vi.hoisted(() => ({
  keys: [] as JWK[],
  unavailable: false,
}));

vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    createRemoteJWKSet: vi.fn(() => {
      const local = actual.createLocalJWKSet({ keys: jwks.keys });
      return (...args: Parameters<typeof local>) => {
        if (jwks.unavailable) {
          return Promise.reject(
            Object.assign(new Error("JWKS request timed out"), {
              code: "ERR_JWKS_TIMEOUT",
            }),
          );
        }
        return local(...args);
      };
    }),
  };
});

import {
  ACCESS_JWT_HEADER,
  accessGateDenial,
  resolveAccessGateConfig,
} from "./cloudflareAccess";

const TEAM = "https://gogocash.cloudflareaccess.com";
const AUD = "a".repeat(64);
const OTHER_AUD = "b".repeat(64);
const RAILWAY = { RAILWAY_ENVIRONMENT: "production" };
const ENFORCED = {
  ...RAILWAY,
  CF_ACCESS_TEAM_DOMAIN: TEAM,
  CF_ACCESS_AUD: AUD,
};

let signingKey: KeyLike;
let strangerKey: KeyLike;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  jwks.keys = [
    { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" },
  ];
  strangerKey = (await generateKeyPair("RS256")).privateKey;
});

beforeEach(() => {
  jwks.unavailable = false;
});

async function accessJwt({
  aud = AUD as string | string[],
  iss = TEAM,
  key = signingKey,
  kid = "k1",
  expiresIn = "5m",
}: {
  aud?: string | string[];
  iss?: string;
  key?: KeyLike;
  kid?: string;
  expiresIn?: string | number;
} = {}): Promise<string> {
  return new SignJWT({ type: "app", email: "ops@gogocash.co" })
    .setProtectedHeader({ alg: "RS256", kid })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

function request(token?: string, path = "/api/auth/csrf"): NextRequest {
  return new NextRequest(`https://admin.gogocash.co${path}`, {
    headers: token ? { [ACCESS_JWT_HEADER]: token } : {},
  });
}

describe("resolveAccessGateConfig", () => {
  it("is off for a local run with no Access settings", () => {
    expect(resolveAccessGateConfig({})).toEqual({ mode: "off" });
  });

  it("fails closed on Railway and Cloudflare Workers when the Access settings are missing", () => {
    expect(resolveAccessGateConfig(RAILWAY).mode).toBe("misconfigured");
    expect(resolveAccessGateConfig({ RAILWAY_PROJECT_ID: "p" }).mode).toBe(
      "misconfigured",
    );
    expect(
      resolveAccessGateConfig({ ADMIN_RUNTIME: "cloudflare-workers" }).mode,
    ).toBe("misconfigured");
  });

  it("enforces with a normalised team origin and every listed AUD", () => {
    expect(
      resolveAccessGateConfig({
        CF_ACCESS_TEAM_DOMAIN: ` ${TEAM}/ `,
        CF_ACCESS_AUD: ` ${AUD} , ${OTHER_AUD.toUpperCase()} ,`,
      }),
    ).toEqual({
      mode: "enforce",
      teamDomain: TEAM,
      audiences: [AUD, OTHER_AUD],
    });
  });

  it("treats half a configuration as a mistake, even off Railway", () => {
    expect(resolveAccessGateConfig({ CF_ACCESS_AUD: AUD }).mode).toBe(
      "misconfigured",
    );
    expect(resolveAccessGateConfig({ CF_ACCESS_TEAM_DOMAIN: TEAM }).mode).toBe(
      "misconfigured",
    );
  });

  it("only trusts an https *.cloudflareaccess.com team origin", () => {
    for (const teamDomain of [
      "http://gogocash.cloudflareaccess.com",
      "https://gogocash.cloudflareaccess.com.evil.example",
      "https://evil.example",
      "https://gogocash.cloudflareaccess.com/cdn-cgi/access/certs",
      "not a url",
    ]) {
      expect(
        resolveAccessGateConfig({
          CF_ACCESS_TEAM_DOMAIN: teamDomain,
          CF_ACCESS_AUD: AUD,
        }).mode,
      ).toBe("misconfigured");
    }
  });

  it("rejects a value that is not a 64-hex AUD tag (e.g. a pasted client id)", () => {
    for (const aud of ["abc.access", "a".repeat(63), `${AUD},nope`]) {
      expect(
        resolveAccessGateConfig({
          CF_ACCESS_TEAM_DOMAIN: TEAM,
          CF_ACCESS_AUD: aud,
        }).mode,
      ).toBe("misconfigured");
    }
  });
});

describe("accessGateDenial", () => {
  const enforce = resolveAccessGateConfig(ENFORCED);

  it("lets a request through when the gate is off", async () => {
    expect(await accessGateDenial(request(), { mode: "off" })).toBeNull();
  });

  it("answers 503 with frame-ancestors 'none' for every request while misconfigured", async () => {
    const response = await accessGateDenial(
      request(await accessJwt(), "/api/backend/uploads/file.pdf"),
      resolveAccessGateConfig(RAILWAY),
    );
    expect(response?.status).toBe(503);
    expect(response?.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'none'",
    );
  });

  it("refuses a request that did not come through Cloudflare Access with frame-ancestors 'none'", async () => {
    const response = await accessGateDenial(
      request(undefined, "/api/backend/uploads/file.pdf"),
      enforce,
    );
    expect(response?.status).toBe(403);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(response?.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'none'",
    );
  });

  it("accepts a valid Access token for this application", async () => {
    expect(
      await accessGateDenial(request(await accessJwt()), enforce),
    ).toBeNull();
  });

  it("accepts a token for any configured application AUD", async () => {
    const both = resolveAccessGateConfig({
      ...ENFORCED,
      CF_ACCESS_AUD: `${OTHER_AUD},${AUD}`,
    });
    expect(
      await accessGateDenial(request(await accessJwt({ aud: [AUD] })), both),
    ).toBeNull();
  });

  it("refuses a token minted for a different Access application", async () => {
    const response = await accessGateDenial(
      request(await accessJwt({ aud: OTHER_AUD })),
      enforce,
    );
    expect(response?.status).toBe(403);
  });

  it("refuses a token from another team", async () => {
    const response = await accessGateDenial(
      request(await accessJwt({ iss: "https://other.cloudflareaccess.com" })),
      enforce,
    );
    expect(response?.status).toBe(403);
  });

  it("refuses an expired token", async () => {
    const response = await accessGateDenial(
      request(
        await accessJwt({ expiresIn: Math.floor(Date.now() / 1000) - 60 }),
      ),
      enforce,
    );
    expect(response?.status).toBe(403);
  });

  it("refuses a token signed by a key Cloudflare did not publish", async () => {
    for (const token of [
      await accessJwt({ key: strangerKey }),
      await accessJwt({ key: strangerKey, kid: "unknown" }),
    ]) {
      expect((await accessGateDenial(request(token), enforce))?.status).toBe(
        403,
      );
    }
  });

  it("refuses an HMAC token keyed with the public AUD", async () => {
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(AUD));
    expect((await accessGateDenial(request(forged), enforce))?.status).toBe(
      403,
    );
  });

  it("refuses an oversized header before any verification work", async () => {
    const response = await accessGateDenial(request("x".repeat(9000)), enforce);
    expect(response?.status).toBe(403);
  });

  it("fails closed with 503 when Cloudflare's keys cannot be fetched", async () => {
    jwks.unavailable = true;
    const response = await accessGateDenial(
      request(await accessJwt()),
      enforce,
    );
    expect(response?.status).toBe(503);
  });
});
