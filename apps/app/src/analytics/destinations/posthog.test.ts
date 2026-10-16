import { describe, expect, it, vi } from "vitest";

import type { PostHogClientSurface } from "../posthogContract";
import { createPostHogAdapter, WEB_POSTHOG_EVENT_NAMES } from "./posthog";

function fakeClient() {
  const capture = vi.fn();
  return {
    capture,
    client: { capture } as unknown as PostHogClientSurface,
  };
}

describe("createPostHogAdapter", () => {
  it("forwards event names unchanged without a rename map", () => {
    const { capture, client } = fakeClient();

    createPostHogAdapter(client).track("page_view", { page_path: "/shop" });

    expect(capture).toHaveBeenCalledWith("page_view", { page_path: "/shop" });
  });

  it("sends page_view as $pageview with the web rename map", () => {
    const { capture, client } = fakeClient();
    const adapter = createPostHogAdapter(client, {
      eventNames: WEB_POSTHOG_EVENT_NAMES,
    });

    adapter.track("page_view", { page_type: "shop", page_path: "/shop" });

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith("$pageview", {
      page_type: "shop",
      page_path: "/shop",
    });
  });

  it("leaves every other event name alone with the web rename map", () => {
    const { capture, client } = fakeClient();
    const adapter = createPostHogAdapter(client, {
      eventNames: WEB_POSTHOG_EVENT_NAMES,
    });

    adapter.track("affiliate_link_opened", { offer_id: "o1" });

    expect(capture).toHaveBeenCalledWith("affiliate_link_opened", {
      offer_id: "o1",
    });
  });

  it("renames only page_view on web", () => {
    expect(WEB_POSTHOG_EVENT_NAMES).toEqual({ page_view: "$pageview" });
  });
});
