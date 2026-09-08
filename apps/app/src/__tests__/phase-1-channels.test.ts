import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * #2507 / GGC-328 / 329 / 330 — Phase 1 channels.
 * LINE OA HITL is CS-only. Promo stays OUT until Krit writes the LINE PDPA
 * pack. Telegram channel posting is gated. Do not publish LINE OA promo.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "../../../..");

function readRepo(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("Phase 1 channels (#2507)", () => {
  it("locks LINE OA promo and Telegram posting until the PDPA pack", () => {
    const policy = readRepo("knowledge/compliance/phase-1-channels.md");
    expect(policy).toMatch(/Do not publish LINE OA promo/i);
    expect(policy).toMatch(/CS-only/i);
    expect(policy).toMatch(/Krit/i);
    expect(policy).toContain("audience:internal");
    expect(policy).toMatch(/Telegram/);
    expect(policy).toMatch(/OUT until unlock/i);
  });

  it("LINE CS send is 1:1 Push, never broadcast or multicast", () => {
    const client = readRepo(
      "apps/api/src/support-inbox/support-provider-client.ts",
    );
    expect(client).toContain("https://api.line.me/v2/bot/message/push");
    expect(client).not.toContain("/message/broadcast");
    expect(client).not.toContain("/message/multicast");
    expect(client).not.toContain("/message/narrowcast");
  });

  it("footer already carries the Phase 1 discovery URLs we actually have", () => {
    const social = readRepo("packages/brand-shell/src/navigation.ts");
    expect(social).toContain("https://lin.ee/7om5sAr");
    expect(social).toContain("https://x.com/mygogocash");
    expect(social).toContain("https://discord.gg/T9aydr2yFd");
    expect(social).toContain("https://t.me/GoGoCashOfficialChannel");
  });
});
