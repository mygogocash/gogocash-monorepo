import { describe, expect, it } from "vitest";
import { inspectTrackingUrl } from "./affiliateTrackingHosts";

describe("inspectTrackingUrl", () => {
  it("returns empty for a blank value", () => {
    expect(inspectTrackingUrl("")).toEqual({ status: "empty" });
    expect(inspectTrackingUrl("   ")).toEqual({ status: "empty" });
  });

  it("rejects non-URL and non-http(s) values", () => {
    expect(inspectTrackingUrl("not a url").status).toBe("invalid");
    expect(inspectTrackingUrl("javascript:alert(1)").status).toBe("invalid");
    expect(inspectTrackingUrl("ftp://invl.me/x").status).toBe("invalid");
  });

  it("rejects a URL carrying embedded credentials", () => {
    expect(inspectTrackingUrl("https://user:pass@invl.me/x").status).toBe(
      "invalid",
    );
  });

  it("recognizes Involve links (invl.me / invol.co)", () => {
    expect(inspectTrackingUrl("https://invl.me/clnq1u7")).toMatchObject({
      status: "recognized",
      networkId: "involve_asia",
      networkName: "Involve Asia",
      host: "invl.me",
    });
    expect(
      inspectTrackingUrl("https://invol.co/aff_m?offer_id=42"),
    ).toMatchObject({ status: "recognized", networkId: "involve_asia" });
  });

  it("recognizes AccessTrade links across its documented hosts", () => {
    for (const url of [
      "https://atth.me/abc",
      "https://accesstrade.in.th/go/x",
      "https://asean-accesstrade.net/y",
    ]) {
      expect(inspectTrackingUrl(url)).toMatchObject({
        status: "recognized",
        networkId: "accesstrade",
      });
    }
  });

  it("recognizes Optimise links", () => {
    expect(inspectTrackingUrl("https://omgt1.com/c/123")).toMatchObject({
      status: "recognized",
      networkId: "optimise",
    });
  });

  it("recognizes Impact hop hosts", () => {
    expect(
      inspectTrackingUrl("https://adguard.sjv.io/c/6999675/3824000/49891"),
    ).toMatchObject({
      status: "recognized",
      networkId: "impact",
      networkName: "Impact",
    });
    expect(
      inspectTrackingUrl("https://brand.pxf.io/c/6999675/1/2"),
    ).toMatchObject({ status: "recognized", networkId: "impact" });
  });

  it("matches subdomains of a known host and strips www.", () => {
    expect(inspectTrackingUrl("https://track.atth.me/x")).toMatchObject({
      status: "recognized",
      networkId: "accesstrade",
    });
    expect(inspectTrackingUrl("https://www.invl.me/x")).toMatchObject({
      status: "recognized",
      networkId: "involve_asia",
      host: "invl.me",
    });
  });

  it("treats a valid but unknown host as unrecognized (any partner still pasteable)", () => {
    expect(inspectTrackingUrl("https://go.newpartner.example/track")).toEqual({
      status: "unrecognized",
      host: "go.newpartner.example",
    });
  });

  it("does not match a look-alike host that only contains a known host as a substring", () => {
    // `evil-invl.me.com` must not be read as an invl.me link.
    expect(inspectTrackingUrl("https://evil-invl.me.com/x").status).toBe(
      "unrecognized",
    );
  });
});
