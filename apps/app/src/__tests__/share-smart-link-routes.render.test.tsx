import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const routeParams = vi.hoisted(() => ({ current: {} as Record<string, string | string[]> }));
const capture = vi.hoisted(() => vi.fn<(url: string) => boolean>());

vi.mock("expo-router", () => ({
  Redirect: ({ href }: { href: unknown }) =>
    createElement("span", { "data-testid": "redirect", "data-href": String(href) }),
  useLocalSearchParams: () => routeParams.current,
}));

vi.mock("@mobile/auth/pendingReferral", () => ({
  captureReferralFromUrl: capture,
}));

import InviteSmartLinkRoute from "../../app/i/[code]";
import QuestSmartLinkRoute from "../../app/q/[questId]";
import ShopSmartLinkRoute from "../../app/s/[shop]";

const href = () => screen.getByTestId("redirect").getAttribute("data-href");

describe("smart link routes (universal links that open the app)", () => {
  afterEach(() => {
    routeParams.current = {};
    capture.mockReset();
  });

  it("given /q/<id>?ref= > then it redirects to the quest with the ref", () => {
    routeParams.current = { questId: "6716f0a1b2c3d4e5f6a7b8c9", ref: "K7M2QX" };
    render(createElement(QuestSmartLinkRoute));
    expect(href()).toBe("/quest/6716f0a1b2c3d4e5f6a7b8c9?ref=K7M2QX");
  });

  it("given /s/<shop>?ref= > then it redirects to the shop page with the ref", () => {
    routeParams.current = { shop: "6716f0a1b2c3d4e5f6a7b8ca", ref: "K7M2QX" };
    render(createElement(ShopSmartLinkRoute));
    expect(href()).toBe("/shop/6716f0a1b2c3d4e5f6a7b8ca?ref=K7M2QX");
  });

  it("given /i/<code> > then the code is captured as an invite and the friend goes home with it", async () => {
    capture.mockReturnValue(true);
    routeParams.current = { code: "K7M2QX" };
    render(createElement(InviteSmartLinkRoute));

    await waitFor(() => expect(href()).toBe("/?ref=K7M2QX"));
    expect(capture).toHaveBeenCalledWith("/?ref=K7M2QX");
  });

  it("given /i/<code> the capture refuses > then home without a ref", async () => {
    capture.mockReturnValue(false);
    routeParams.current = { code: "NOTACODE1" };
    render(createElement(InviteSmartLinkRoute));

    await waitFor(() => expect(href()).toBe("/"));
  });
});
