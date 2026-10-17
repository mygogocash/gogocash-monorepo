import { describe, expect, it, vi } from "vitest";

import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import {
  canSaveInviteQr,
  drawInviteQr,
  inviteAdminLine,
  inviteFriendRows,
  inviteQrModules,
  inviteQrPath,
  shareInviteLink,
} from "@mobile/screens/guide/invite/inviteGuideModel";

/*
 * Invite friends, from the owner's own draft (approved 2026-10-14): the logic
 * under the page — the admin's reward line, the friend chips, the QR and the
 * share button's way out when a browser has no share menu.
 */

function friend(user: string, category: "account" | "shop"): ReferralInviteRow {
  return { bonusConversionCount: 0, bonusCurrency: "THB", bonusEarned: 0, category, date: "7/12/2026", point: "", status: "Success", user };
}

describe("invite guide · admin reward line", () => {
  it("admin line > given a Thai reader and a Thai line > shows the admin's own words", () => {
    expect(inviteAdminLine({ en: { lead: "of every friend's cashback" }, th: { lead: " ของเงินคืนทุกครั้ง " } }, "th")).toBe("ของเงินคืนทุกครั้ง");
  });

  it("admin line > given a Vietnamese reader > takes the English line, as today's page does", () => {
    expect(inviteAdminLine({ en: { lead: "of every friend's cashback" }, th: {} }, "vi")).toBe("of every friend's cashback");
  });

  it("admin line > given nothing set, a blank line or no answer > keeps the drawn words", () => {
    expect(inviteAdminLine({ en: {}, th: {} }, "th")).toBeNull();
    expect(inviteAdminLine({ en: { lead: "   " }, th: { lead: "" } }, "th")).toBeNull();
    expect(inviteAdminLine(null, "th")).toBeNull();
  });
});

describe("invite guide · friends tab", () => {
  const rows = [friend("Ann", "account"), friend("Bo", "shop"), friend("Cy", "shop")];

  it("chips > given each chip > lists everyone, the joined, then the shoppers", () => {
    expect(inviteFriendRows(rows, "all").map((row) => row.user)).toEqual(["Ann", "Bo", "Cy"]);
    expect(inviteFriendRows(rows, "account").map((row) => row.user)).toEqual(["Ann"]);
    expect(inviteFriendRows(rows, "shop").map((row) => row.user)).toEqual(["Bo", "Cy"]);
  });

});

describe("invite guide · QR", () => {
  const url = "https://app.gogocash.co/?ref=K7M2QX";

  it("qr > given the invite link > makes a square code with the three corner squares", () => {
    const qr = inviteQrModules(url);
    expect(qr.size).toBeGreaterThanOrEqual(21);
    expect((qr.size - 17) % 4).toBe(0);
    for (const [x, y] of [[0, 0], [qr.size - 7, 0], [0, qr.size - 7]]) {
      expect(qr.dark(x, y)).toBe(true);
      expect(qr.dark(x + 1, y + 1)).toBe(false);
      expect(qr.dark(x + 3, y + 3)).toBe(true);
    }
  });

  it("qr > given another link > makes a different code", () => {
    const a = inviteQrModules(url);
    const b = inviteQrModules("https://app.gogocash.co/?ref=ZZ9999");
    expect(inviteQrPath(a)).not.toBe(inviteQrPath(b));
  });

  it("qr path > given the code > draws one square per dark module", () => {
    const qr = inviteQrModules(url);
    let dark = 0;
    for (let y = 0; y < qr.size; y += 1) for (let x = 0; x < qr.size; x += 1) if (qr.dark(x, y)) dark += 1;
    expect(inviteQrPath(qr).match(/M/g)?.length).toBe(dark);
  });

  it("save > given the web > can save the picture; phones wait for their parts", () => {
    expect(canSaveInviteQr("web")).toBe(true);
    expect(canSaveInviteQr("ios")).toBe(false);
    expect(canSaveInviteQr("android")).toBe(false);
  });

  it("save picture > given a canvas > paints white, then every dark module inside a quiet edge", () => {
    const qr = inviteQrModules(url);
    const fills: Array<[number, number, number, number, string]> = [];
    const ctx = {
      fillStyle: "",
      fillRect(x: number, y: number, w: number, h: number) {
        fills.push([x, y, w, h, this.fillStyle]);
      },
    };
    const side = drawInviteQr(ctx, qr, { margin: 4, scale: 10 });
    expect(side).toBe((qr.size + 8) * 10);
    expect(fills[0]).toEqual([0, 0, side, side, "#FFFFFF"]);
    const darkFills = fills.slice(1);
    expect(darkFills.every((fill) => fill[4] === "#1F2421" && fill[2] === 10 && fill[3] === 10)).toBe(true);
    // The top-left corner square starts after the quiet edge.
    expect(darkFills[0]).toEqual([40, 40, 10, 10, "#1F2421"]);
  });
});

describe("invite guide · share button", () => {
  const url = "https://app.gogocash.co/?ref=K7M2QX";

  it("share > given the phone's share menu > opens it with the link", async () => {
    const share = vi.fn().mockResolvedValue({ action: "sharedAction" });
    const copy = vi.fn();
    await expect(shareInviteLink({ copy, share, url })).resolves.toBe("shared");
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ message: url }));
    expect(copy).not.toHaveBeenCalled();
  });

  it("share > given the member closes the menu > nothing else happens", async () => {
    const copy = vi.fn();
    await expect(shareInviteLink({ copy, share: vi.fn().mockResolvedValue({ action: "dismissedAction" }), url })).resolves.toBe("dismissed");
    const abort = Object.assign(new Error("Share canceled"), { name: "AbortError" });
    await expect(shareInviteLink({ copy, share: vi.fn().mockRejectedValue(abort), url })).resolves.toBe("dismissed");
    expect(copy).not.toHaveBeenCalled();
  });

  it("share > given a browser with no share menu > copies the link instead", async () => {
    const copy = vi.fn().mockResolvedValue(true);
    const share = vi.fn().mockRejectedValue(new Error("Share is not supported in this browser"));
    await expect(shareInviteLink({ copy, share, url })).resolves.toBe("copied");
    expect(copy).toHaveBeenCalledWith(url);
  });

  it("share > given the copy also fails > says so", async () => {
    const share = vi.fn().mockRejectedValue(new Error("Share is not supported in this browser"));
    await expect(shareInviteLink({ copy: vi.fn().mockResolvedValue(false), share, url })).resolves.toBe("failed");
  });
});

describe("invite guide · Save QR on the web", () => {
  it("save > given a browser with a canvas > saves the code as a picture", async () => {
    const { saveInviteQrOnWeb } = await import("@mobile/screens/guide/invite/inviteQrSave");
    const ctx = { fillRect: vi.fn(), fillStyle: "" };
    const canvas = { getContext: () => ctx, height: 0, toDataURL: () => "data:image/png;base64,AAAA", width: 0 };
    const link = { click: vi.fn(), download: "", href: "" };
    const doc = { createElement: (tag: string) => (tag === "canvas" ? canvas : link) } as unknown as Document;
    expect(saveInviteQrOnWeb("https://app.gogocash.co/?ref=K7M2QX", doc)).toBe(true);
    expect(canvas.width).toBe(canvas.height);
    expect(canvas.width).toBeGreaterThan(0);
    expect(ctx.fillRect).toHaveBeenCalled();
    expect(link.download).toBe("gogocash-invite-qr.png");
    expect(link.href).toBe("data:image/png;base64,AAAA");
    expect(link.click).toHaveBeenCalledTimes(1);
  });

  it("save > given a browser with no canvas > does nothing and says so", async () => {
    const { saveInviteQrOnWeb } = await import("@mobile/screens/guide/invite/inviteQrSave");
    const doc = { createElement: () => ({ getContext: () => null }) } as unknown as Document;
    expect(saveInviteQrOnWeb("https://app.gogocash.co/?ref=K7M2QX", doc)).toBe(false);
  });
});
