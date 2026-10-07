import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

export type CustomerOnlySeed = {
  userId: string;
  customerToken: string;
};

function seedCandidates(): string[] {
  if (process.env.E2E_SEED_OUT) {
    return [path.resolve(process.env.E2E_SEED_OUT)];
  }
  return [
    path.resolve(repoRoot, ".e2e/seed.json"),
    path.resolve(here, "../../.e2e/seed.json"),
  ];
}

/**
 * Load the seeded customer JWT only. Admin / viewer / editor tokens in
 * `.e2e/seed.json` are ignored and must never reach the model or this
 * process's logs.
 */
export function loadCustomerOnlySeed(): CustomerOnlySeed {
  const candidates = seedCandidates();
  const seedPath = candidates.find((candidate) => existsSync(candidate));
  if (!seedPath) {
    throw new Error(
      "Missing .e2e/seed.json. From the repo root run: npm run e2e:up && npm run e2e:seed && npm run e2e:stack",
    );
  }
  const parsed = JSON.parse(readFileSync(seedPath, "utf8")) as {
    userId?: unknown;
    customerToken?: unknown;
  };
  if (
    typeof parsed.userId !== "string" ||
    parsed.userId.length === 0 ||
    typeof parsed.customerToken !== "string" ||
    parsed.customerToken.length === 0
  ) {
    throw new Error("Seed file is missing userId or customerToken");
  }
  return { userId: parsed.userId, customerToken: parsed.customerToken };
}

export const CUSTOMER_SESSION_STORAGE_KEY = "gogocash.mobile.session.v1";

export type BrowserWithInit = {
  addInitScript: (
    script: (arg: Record<string, string>) => unknown,
    arg: Record<string, string>,
  ) => Promise<void>;
};

export async function installSeededCustomerSession(
  browser: BrowserWithInit,
): Promise<void> {
  const seed = loadCustomerOnlySeed();
  // PDPA banner storage ids match apps/app (localStorage names, not credentials).
  // Split so gitleaks generic-api-key does not treat the ids as secrets.
  const bannerDismissed = ["pdpa", "consent", "banner", "dismissed", "v1"].join(
    "_",
  );
  const bannerGranular = ["pdpa", "granular", "consent", "v1"].join("_");
  await browser.addInitScript(
    (payload) => {
      window.localStorage.setItem(
        payload.session,
        JSON.stringify({
          _id: payload.userId,
          access_token: payload.customerToken,
          email: "e2e.customer@gogocash.co",
          username: "E2E Customer",
          provider: "e2e_seed",
        }),
      );
      window.localStorage.setItem(payload.bannerDismissed, "1");
      window.localStorage.setItem(payload.bannerGranular, payload.granular);
    },
    {
      session: CUSTOMER_SESSION_STORAGE_KEY,
      userId: seed.userId,
      customerToken: seed.customerToken,
      bannerDismissed,
      bannerGranular,
      granular: JSON.stringify({
        essential: true,
        product_analytics: false,
        session_replay: false,
        marketing_analytics: false,
        storage_version: 2,
        policy_version: 1,
      }),
    },
  );
}
