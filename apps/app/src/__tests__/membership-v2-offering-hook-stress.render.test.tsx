import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { readOffering } = vi.hoisted(() => ({ readOffering: vi.fn() }));
vi.mock("@mobile/screens/v2/membership/membershipOfferingReader", () => ({ readMembershipStoreOffering: readOffering }));

import type { MembershipStoreOffering } from "@mobile/screens/v2/membership/membershipOffering";
import { useMembershipOffering } from "@mobile/screens/v2/membership/useMembershipOffering";

/*
 * Store prices and trial eligibility belong to one RevenueCat subscriber.
 * A read still in flight when the account (or the server allowlist) changes
 * must never land on the new owner, a failed prepare must never read an SDK
 * bound to someone else, and a store sheet closing the gate mid-read must
 * not leave the paywall stuck on a skeleton.
 */

function offering(price: string): MembershipStoreOffering {
  return {
    annual: null,
    monthly: {
      currencyCode: "THB",
      period: "monthly",
      priceMicros: 49_000_000,
      priceString: price,
      productId: "gogopass_monthly_thb_v2",
      trial: null,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type Props = { enabled: boolean; ownerKey: string | null; allowed: readonly string[] };

beforeEach(() => {
  readOffering.mockReset();
});

describe("useMembershipOffering races", () => {
  it("an account switch mid-read never shows the previous subscriber's prices", async () => {
    const first = deferred<MembershipStoreOffering>();
    readOffering.mockImplementationOnce(() => first.promise);
    readOffering.mockImplementationOnce(async () => offering("฿49.00 (B)"));
    const prepare = vi.fn(async () => true);
    const hook = renderHook(
      ({ enabled, ownerKey, allowed }: Props) =>
        useMembershipOffering({ allowedProductIds: allowed, enabled, ownerKey, prepare }),
      { initialProps: { allowed: ["gogopass_monthly_thb_v2"], enabled: true, ownerKey: "rc-a" } },
    );
    await waitFor(() => expect(readOffering).toHaveBeenCalledTimes(1));

    hook.rerender({ allowed: ["gogopass_monthly_thb_v2"], enabled: true, ownerKey: "rc-b" });
    await waitFor(() => expect(hook.result.current.state.kind).toBe("ready"));
    await act(async () => first.resolve(offering("฿49.00 (A)")));

    const state = hook.result.current.state;
    expect(state.kind === "ready" && state.offering.monthly?.priceString).toBe("฿49.00 (B)");
  });

  it("no render ever pairs the new subscriber with the previous subscriber's loaded offering", async () => {
    let reads = 0;
    readOffering.mockImplementation(async () => offering(`owner-${++reads}`));
    const prepare = vi.fn(async () => true);
    const seen: string[] = [];
    const hook = renderHook(
      ({ ownerKey, allowed }: { ownerKey: string; allowed: readonly string[] }) => {
        const result = useMembershipOffering({ allowedProductIds: allowed, enabled: true, ownerKey, prepare });
        const state = result.state;
        seen.push(`${ownerKey}|${allowed.length}:${state.kind === "ready" ? state.offering.monthly?.priceString : state.kind}`);
        return result;
      },
      { initialProps: { allowed: ["gogopass_monthly_thb_v2"], ownerKey: "rc-a" } },
    );
    await waitFor(() => expect(hook.result.current.state.kind).toBe("ready"));

    hook.rerender({ allowed: ["gogopass_monthly_thb_v2"], ownerKey: "rc-b" });
    await waitFor(() => expect(seen.at(-1)).toBe("rc-b|1:owner-2"));
    // The server allowlist changing is the same kind of change.
    hook.rerender({ allowed: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"], ownerKey: "rc-b" });
    await waitFor(() => expect(seen.at(-1)).toBe("rc-b|2:owner-3"));

    expect(seen.filter((entry) => entry.startsWith("rc-b|") && entry.endsWith("owner-1"))).toEqual([]);
    expect(seen.filter((entry) => entry.startsWith("rc-b|2") && entry.endsWith("owner-2"))).toEqual([]);
  });

  it("a prepare that fails never reads the SDK and settles on error, with a retry that reads", async () => {
    const prepare = vi.fn(async () => false);
    readOffering.mockResolvedValue(offering("฿49.00"));
    const hook = renderHook(() =>
      useMembershipOffering({
        allowedProductIds: ["gogopass_monthly_thb_v2"],
        enabled: true,
        ownerKey: "rc-a",
        prepare,
      }),
    );
    await waitFor(() => expect(hook.result.current.state.kind).toBe("error"));
    expect(readOffering).not.toHaveBeenCalled();

    prepare.mockResolvedValue(true);
    act(() => hook.result.current.retry());
    await waitFor(() => expect(hook.result.current.state.kind).toBe("ready"));
    expect(readOffering).toHaveBeenCalledTimes(1);
  });

  it("the gate closing mid-read (a store sheet opens) never strands a skeleton", async () => {
    const first = deferred<MembershipStoreOffering>();
    readOffering.mockImplementationOnce(() => first.promise);
    readOffering.mockImplementation(async () => offering("฿49.00"));
    const prepare = vi.fn(async () => true);
    const hook = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useMembershipOffering({
          allowedProductIds: ["gogopass_monthly_thb_v2"],
          enabled,
          ownerKey: "rc-a",
          prepare,
        }),
      { initialProps: { enabled: true } },
    );
    await waitFor(() => expect(readOffering).toHaveBeenCalledTimes(1));
    hook.rerender({ enabled: false });
    expect(hook.result.current.state.kind).toBe("idle");
    await act(async () => first.resolve(offering("stale")));
    expect(hook.result.current.state.kind).toBe("idle");

    hook.rerender({ enabled: true });
    await waitFor(() => expect(hook.result.current.state.kind).toBe("ready"));
    const state = hook.result.current.state;
    expect(state.kind === "ready" && state.offering.monthly?.priceString).toBe("฿49.00");
  });

  it("a loaded offering survives the gate closing (no flicker) and reloads only for a new allowlist", async () => {
    readOffering.mockResolvedValue(offering("฿49.00"));
    const prepare = vi.fn(async () => true);
    const hook = renderHook(
      ({ enabled, allowed }: { enabled: boolean; allowed: readonly string[] }) =>
        useMembershipOffering({ allowedProductIds: allowed, enabled, ownerKey: "rc-a", prepare }),
      { initialProps: { allowed: ["gogopass_monthly_thb_v2"], enabled: true } },
    );
    await waitFor(() => expect(hook.result.current.state.kind).toBe("ready"));
    hook.rerender({ allowed: ["gogopass_monthly_thb_v2"], enabled: false });
    expect(hook.result.current.state.kind).toBe("ready");
    hook.rerender({ allowed: ["gogopass_monthly_thb_v2"], enabled: true });
    expect(readOffering).toHaveBeenCalledTimes(1);
    hook.rerender({ allowed: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"], enabled: true });
    await waitFor(() => expect(readOffering).toHaveBeenCalledTimes(2));
  });
});
