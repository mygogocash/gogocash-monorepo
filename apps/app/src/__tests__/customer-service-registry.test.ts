import { describe, expect, it } from "vitest";
import { resolveAppChrome } from "@gogocash/contracts";
import { isProtectedNativePath } from "@mobile/auth/routeGuard";
import {
  resolveCustomerServices,
  resolveHomeCustomerServices,
} from "@mobile/navigation/customerServiceRegistry";

const chrome = resolveAppChrome([], "TH");
describe("customer services", () => {
  it("matches canonical route authentication, including public Quest", () => {
    const services = resolveCustomerServices({ chrome, goLinkMode: "enabled", allowedProfileHrefs: ["/membership", "/credit-score", "/gototrack"] });
    for (const service of services) expect(service.requiresAuth, service.href).toBe(isProtectedNativePath(service.href));
  });
  it("keeps shopping public and favorites behind the existing auth route", () => {
    const services = resolveCustomerServices({
      chrome,
      goLinkMode: "enabled",
      allowedProfileHrefs: [],
    });
    expect(services.find((s) => s.id === "shop")).toMatchObject({
      href: "/shops",
      requiresAuth: false,
    });
    expect(services.find((s) => s.id === "favorite")).toMatchObject({
      href: "/favorite",
      requiresAuth: true,
    });
    expect(resolveHomeCustomerServices(services).at(-1)?.href).toBe(
      "/services",
    );
    expect(resolveHomeCustomerServices(services).length).toBeLessThanOrEqual(8);
  });
  it("honors hidden quests, binary/access gates and disabled GoLink", () => {
    const services = resolveCustomerServices({
      chrome: { ...chrome, features: { ...chrome.features, quest: "hidden" } },
      goLinkMode: "hidden",
      allowedProfileHrefs: [],
    });
    expect(services.map((s) => s.id)).not.toEqual(
      expect.arrayContaining(["quest"]),
    );
    expect(
      services.some((s) =>
        ["golink", "membership", "gototrack", "credit-score"].includes(s.id),
      ),
    ).toBe(false);
  });
  it("keeps coming-soon GoLink visible but not actionable", () => {
    expect(
      resolveCustomerServices({
        chrome,
        goLinkMode: "comingSoon",
        allowedProfileHrefs: [],
      }).find((s) => s.id === "golink")?.state,
    ).toBe("comingSoon");
  });
  it("only exposes gated profile services already approved by the existing filter", () => {
    const services = resolveCustomerServices({
      chrome,
      goLinkMode: "hidden",
      allowedProfileHrefs: ["/credit-score"],
    });
    expect(services.find((s) => s.id === "credit-score")?.href).toBe("/credit-score");
    expect(services.some((s) => s.id === "gototrack")).toBe(false);
  });
});

describe("home service grid", () => {
  const ids = (services: readonly { id: string }[]) => services.map((s) => s.id);

  it("fills empty slots only with services the member is already eligible for, then More", () => {
    const services = resolveCustomerServices({
      chrome: { ...chrome, features: { ...chrome.features, quest: "hidden", referral: "live" } },
      goLinkMode: "hidden",
      allowedProfileHrefs: ["/gototrack", "/credit-score"],
    });
    expect(ids(resolveHomeCustomerServices(services))).toEqual([
      "shop",
      "travel",
      "deals",
      "favorite",
      "gototrack",
      "credit-score",
      "referral",
      "more",
    ]);
  });

  it("never invents a tile: an ineligible member keeps a short, left-aligned row", () => {
    const services = resolveCustomerServices({
      chrome: { ...chrome, features: { ...chrome.features, quest: "hidden", referral: "hidden" } },
      goLinkMode: "hidden",
      allowedProfileHrefs: [],
    });
    expect(ids(resolveHomeCustomerServices(services))).toEqual([
      "shop",
      "travel",
      "deals",
      "favorite",
      "more",
    ]);
  });

  it("caps the grid at seven services plus More, primary services first", () => {
    const services = resolveCustomerServices({
      chrome: { ...chrome, features: { ...chrome.features, quest: "live", referral: "live" } },
      goLinkMode: "comingSoon",
      allowedProfileHrefs: ["/membership", "/gototrack", "/credit-score"],
    });
    const grid = resolveHomeCustomerServices(services);
    expect(grid).toHaveLength(8);
    expect(ids(grid).slice(0, 6)).toEqual(["shop", "travel", "deals", "quest", "favorite", "golink"]);
    expect(grid.at(-1)?.href).toBe("/services");
    // GoLink keeps its visible, disabled "Soon" state inside the grid.
    expect(grid.find((s) => s.id === "golink")?.state).toBe("comingSoon");
  });

  it("keeps GoGoPass off the Home grid: More and the Me card are its entries", () => {
    const services = resolveCustomerServices({
      chrome,
      goLinkMode: "hidden",
      allowedProfileHrefs: ["/membership"],
    });
    expect(services.some((s) => s.id === "membership")).toBe(true);
    expect(ids(resolveHomeCustomerServices(services))).not.toContain("membership");
  });
});
