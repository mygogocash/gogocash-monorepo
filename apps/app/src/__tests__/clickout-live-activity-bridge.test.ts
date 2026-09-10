import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bindClickoutLiveActivityLoader,
  endClickoutLiveActivities,
  getClickoutLiveActivityLoader,
  resetClickoutLiveActivityLoaderForTests,
  startClickoutLiveActivity,
  type ClickoutLiveActivityFactoryLike,
  type ClickoutLiveActivityInstance,
} from "@mobile/liveactivity/clickoutLiveActivityBridge";
import type { ClickoutLiveActivityProps } from "@mobile/liveactivity/clickoutSession";

const props: ClickoutLiveActivityProps = {
  merchantName: "Shopee",
  headline: "Cashback link saved",
  body: "Tracking can take up to 30 days. Nothing to keep open.",
  rateLabel: "Up to 5%",
  stepPurchase: "Purchase",
  stepTracking: "Tracking",
  stepConfirm: "Confirm",
};

function fakeInstance(): ClickoutLiveActivityInstance & {
  end: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
} {
  return {
    end: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
  };
}

function fakeFactory(instances: ClickoutLiveActivityInstance[] = []) {
  const started: { props: ClickoutLiveActivityProps; url?: string }[] = [];
  const live = [...instances];
  const factory: ClickoutLiveActivityFactoryLike = {
    start: vi.fn((p: ClickoutLiveActivityProps, url?: string) => {
      started.push({ props: p, url });
      const created = fakeInstance();
      live.push(created);
      return created;
    }),
    getInstances: vi.fn(() => [...live]),
  };
  return { factory, started };
}

afterEach(() => {
  resetClickoutLiveActivityLoaderForTests();
  vi.restoreAllMocks();
});

describe("clickout live activity bridge > loader seam", () => {
  it("given no loader bound > then the resolver yields null instead of importing native code", () => {
    expect(getClickoutLiveActivityLoader()()).toBeNull();
  });

  it("given no loader bound > then start and end are silent no-ops", () => {
    expect(() => startClickoutLiveActivity(props, "gogocash://shop/x")).not.toThrow();
    expect(() => endClickoutLiveActivities()).not.toThrow();
  });

  it("given the native module is absent > then nothing is started", () => {
    bindClickoutLiveActivityLoader(() => null);
    expect(() => startClickoutLiveActivity(props, "gogocash://shop/x")).not.toThrow();
  });
});

describe("clickout live activity bridge > single-session invariant", () => {
  it("given an existing card > then it is ended before the new one starts", () => {
    // Two "Cashback link saved" cards naming different merchants are
    // indistinguishable on a Lock Screen, so the old trip must go first.
    const previous = fakeInstance();
    const { factory, started } = fakeFactory([previous]);
    bindClickoutLiveActivityLoader(() => factory);

    startClickoutLiveActivity(props, "gogocash://shop/lazada");

    expect(previous.end).toHaveBeenCalledTimes(1);
    expect(previous.end).toHaveBeenCalledWith("immediate", undefined);
    expect(started).toHaveLength(1);
    expect(started[0]!.url).toBe("gogocash://shop/lazada");
  });

  it("given several stale cards > then every one is swept, not just the newest", () => {
    // The app may have been killed and relaunched, so the in-memory handle is
    // never authoritative — getInstances() is.
    const a = fakeInstance();
    const b = fakeInstance();
    const { factory } = fakeFactory([a, b]);
    bindClickoutLiveActivityLoader(() => factory);

    endClickoutLiveActivities();

    expect(a.end).toHaveBeenCalledTimes(1);
    expect(b.end).toHaveBeenCalledTimes(1);
  });

  it("given a final frame > then it is shown as the card ends", () => {
    const previous = fakeInstance();
    const { factory } = fakeFactory([previous]);
    bindClickoutLiveActivityLoader(() => factory);

    const done = { ...props, headline: "Cashback link saved — nothing more to do" };
    endClickoutLiveActivities(done);

    expect(previous.end).toHaveBeenCalledWith("immediate", done);
  });

  it("given the card is started > then the deep link travels with it", () => {
    const { factory, started } = fakeFactory();
    bindClickoutLiveActivityLoader(() => factory);

    startClickoutLiveActivity(props, "gogocash://shop/shopee-th");

    expect(started[0]!.props).toEqual(props);
    expect(started[0]!.url).toBe("gogocash://shop/shopee-th");
  });
});

describe("clickout live activity bridge > never breaks the money path", () => {
  it("given the loader itself throws > then start is contained", () => {
    bindClickoutLiveActivityLoader(() => {
      throw new Error("native module blew up");
    });
    expect(() => startClickoutLiveActivity(props, "gogocash://shop/x")).not.toThrow();
    expect(() => endClickoutLiveActivities()).not.toThrow();
  });

  it("given start() throws > then the click-out is unaffected", () => {
    const factory: ClickoutLiveActivityFactoryLike = {
      start: vi.fn(() => {
        throw new Error("ActivityKit refused");
      }),
      getInstances: vi.fn(() => []),
    };
    bindClickoutLiveActivityLoader(() => factory);
    expect(() => startClickoutLiveActivity(props, "gogocash://shop/x")).not.toThrow();
  });

  it("given getInstances() throws > then the sweep is contained", () => {
    const factory: ClickoutLiveActivityFactoryLike = {
      start: vi.fn(() => fakeInstance()),
      getInstances: vi.fn(() => {
        throw new Error("ActivityKit unavailable");
      }),
    };
    bindClickoutLiveActivityLoader(() => factory);
    expect(() => endClickoutLiveActivities()).not.toThrow();
  });

  it("given end() rejects > then the rejection is handled and never surfaces unhandled", () => {
    const rejecting: ClickoutLiveActivityInstance = {
      end: vi.fn(() => Promise.reject(new Error("too late"))),
      update: vi.fn(async () => undefined),
    };
    const { factory } = fakeFactory([rejecting]);
    bindClickoutLiveActivityLoader(() => factory);

    expect(() => endClickoutLiveActivities()).not.toThrow();
    expect(rejecting.end).toHaveBeenCalled();
  });
});
