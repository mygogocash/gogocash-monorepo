import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";

import {
  resetMobileSessionSnapshotCacheForTests,
  writeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";
import { WALLET_WIDGET_INITIAL_PROPS } from "@mobile/widgets/walletWidgetInitialProps";
import { WALLET_WIDGET_GREEN } from "@mobile/widgets/walletWidgetPalette";
import type { WalletWidgetProps } from "@mobile/widgets/walletWidgetTypes";
import {
  bindWalletWidgetLoader,
  observeWalletWidgetOwner,
  resetWalletWidgetWriterForTests,
  resolveWalletWidgetOwner,
  setWalletWidgetSignedOutCard,
  startWalletWidgetSessionSync,
  writeWalletWidgetSnapshot,
  type WalletWidgetLike,
} from "@mobile/widgets/widgetWriter";

/**
 * The writer is the only path from the app to the home-screen widget, so it
 * owns the rule that matters most: once a member signs out or another member
 * signs in, the previous member's wallet must leave the home screen at once,
 * and a late write for them must never land.
 *
 * `expo-widgets` cannot load in the node suite, so the widget object is mocked
 * through the writer's loader seam (the same seam the click-out Live Activity
 * bridge uses). The fake records every `updateSnapshot` call, exactly as the
 * native `Widget.updateSnapshot` would receive it.
 */

function walletProps(amount: string): WalletWidgetProps {
  return {
    ...WALLET_WIDGET_INITIAL_PROPS,
    state: "wallet",
    readyLabel: "Cashback ready",
    readyAmount: amount,
    pendingLabel: "Pending",
    pendingAmount: "฿0.00",
    pendingLine: "Pending ฿0.00",
    updatedLabel: "Updated 09:30",
    signedOutMessage: "",
    openUrl: "gogocash://wallet",
  };
}

const THAI_SIGNED_OUT: WalletWidgetProps = {
  ...WALLET_WIDGET_INITIAL_PROPS,
  signedOutMessage: "เข้าสู่ระบบเพื่อดูเงินคืนของคุณ",
};

type UpdateSnapshot = WalletWidgetLike["updateSnapshot"];
let widget: { updateSnapshot: Mock<UpdateSnapshot> };

function pushed(): WalletWidgetProps[] {
  return widget.updateSnapshot.mock.calls.map(
    ([props]) => props as WalletWidgetProps,
  );
}

function lastPushed(): WalletWidgetProps | undefined {
  return pushed().at(-1);
}

beforeEach(() => {
  resetWalletWidgetWriterForTests();
  widget = { updateSnapshot: vi.fn<UpdateSnapshot>() };
  bindWalletWidgetLoader(() => widget);
});

afterEach(() => {
  resetWalletWidgetWriterForTests();
  resetMobileSessionSnapshotCacheForTests({ hydrated: false });
});

describe("wallet widget writer > sign-out wipe", () => {
  it("given a member's wallet on the widget > when they sign out > then every widget is reset to the signed-out card", () => {
    observeWalletWidgetOwner("acct-a");
    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"))).toBe(true);
    expect(lastPushed()?.readyAmount).toBe("฿1,240.50");

    observeWalletWidgetOwner(null);

    expect(lastPushed()).toEqual(WALLET_WIDGET_INITIAL_PROPS);
    expect(lastPushed()?.state).toBe("signedOut");
    expect(JSON.stringify(lastPushed())).not.toContain("1,240.50");
  });

  it("given a sign-out > when a wallet write for the old member arrives late > then it is dropped", () => {
    observeWalletWidgetOwner("acct-a");
    writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"));
    observeWalletWidgetOwner(null);
    const callsAfterWipe = widget.updateSnapshot.mock.calls.length;

    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"))).toBe(false);
    expect(widget.updateSnapshot).toHaveBeenCalledTimes(callsAfterWipe);
    expect(lastPushed()?.state).toBe("signedOut");
  });

  it("given an account switch > then the widget is wiped before the new member's wallet arrives", () => {
    observeWalletWidgetOwner("acct-a");
    writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"));

    observeWalletWidgetOwner("acct-b");
    expect(lastPushed()?.state).toBe("signedOut");

    // The old member's figures can no longer land, the new member's can.
    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"))).toBe(false);
    expect(writeWalletWidgetSnapshot("acct-b", walletProps("฿5.00"))).toBe(true);
    expect(lastPushed()?.readyAmount).toBe("฿5.00");
  });

  it("given the translated signed-out card > then the wipe uses it", () => {
    setWalletWidgetSignedOutCard(THAI_SIGNED_OUT);
    observeWalletWidgetOwner("acct-a");
    writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00"));

    observeWalletWidgetOwner(null);

    expect(lastPushed()).toEqual(THAI_SIGNED_OUT);
  });

  it("given a member already signed out > when the signed-out copy changes language > then the card is re-pushed", () => {
    observeWalletWidgetOwner(null);
    setWalletWidgetSignedOutCard(THAI_SIGNED_OUT);
    expect(lastPushed()).toEqual(THAI_SIGNED_OUT);
  });
});

describe("wallet widget writer > cold start", () => {
  it("given the app starts signed out > then the widget is reset, clearing anything a previous run left", () => {
    observeWalletWidgetOwner(null);
    expect(lastPushed()?.state).toBe("signedOut");
  });

  it("given the app starts signed in > then nothing is pushed until live figures arrive", () => {
    observeWalletWidgetOwner("acct-a");
    expect(widget.updateSnapshot).not.toHaveBeenCalled();
  });

  it("given no owner has been observed yet > then a wallet write is refused", () => {
    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00"))).toBe(false);
    expect(widget.updateSnapshot).not.toHaveBeenCalled();
  });

  it("given signing in after being signed out > then the signed-out card is not pushed again", () => {
    observeWalletWidgetOwner(null);
    observeWalletWidgetOwner("acct-a");
    expect(widget.updateSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe("wallet widget writer > economy and containment", () => {
  it("given the same props twice > then the widget is reloaded once", () => {
    observeWalletWidgetOwner("acct-a");
    writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00"));
    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00"))).toBe(false);
    expect(widget.updateSnapshot).toHaveBeenCalledTimes(1);
  });

  it("given no native widget module > then writes are no-ops and never throw", () => {
    bindWalletWidgetLoader(() => null);
    observeWalletWidgetOwner("acct-a");
    expect(() =>
      writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00")),
    ).not.toThrow();
    expect(() => observeWalletWidgetOwner(null)).not.toThrow();
  });

  it("given the native call throws > then the writer swallows it and retries the same props later", () => {
    widget.updateSnapshot.mockImplementationOnce(() => {
      throw new Error("app group unavailable");
    });
    observeWalletWidgetOwner("acct-a");
    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00"))).toBe(false);
    // The failed write did not count, so the next identical write goes through.
    expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1.00"))).toBe(true);
  });

  it("given the loader itself throws > then the writer swallows it", () => {
    bindWalletWidgetLoader(() => {
      throw new Error("Cannot find native module 'ExpoWidgets'");
    });
    expect(() => observeWalletWidgetOwner(null)).not.toThrow();
  });
});

describe("wallet widget writer > session sync", () => {
  const session = (id: string) => ({
    _id: id,
    access_token: `token-for-${id}`,
    email: `${id}@example.com`,
  });

  it("given a session > then the owner is the account scope, and no session means no owner", () => {
    expect(resolveWalletWidgetOwner(session("acct-a"))).toBe("acct-a");
    expect(resolveWalletWidgetOwner(null)).toBeNull();
    expect(resolveWalletWidgetOwner({ _id: "acct-a" })).toBeNull();
  });

  it("given the session sync is running > when the session store clears > then the widget is wiped", () => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    const stop = startWalletWidgetSessionSync();
    try {
      writeMobileSessionSnapshotCache(session("acct-a"));
      writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"));
      expect(lastPushed()?.readyAmount).toBe("฿1,240.50");

      writeMobileSessionSnapshotCache(null);

      expect(lastPushed()?.state).toBe("signedOut");
    } finally {
      stop();
    }
  });

  it("given the session sync is running > when another account signs in > then the widget is wiped", () => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    const stop = startWalletWidgetSessionSync();
    try {
      writeMobileSessionSnapshotCache(session("acct-a"));
      writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"));

      writeMobileSessionSnapshotCache(session("acct-b"));

      expect(lastPushed()?.state).toBe("signedOut");
      expect(writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"))).toBe(false);
    } finally {
      stop();
    }
  });

  it("given a token refresh for the same account > then the widget is left alone", () => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    const stop = startWalletWidgetSessionSync();
    try {
      writeMobileSessionSnapshotCache(session("acct-a"));
      writeWalletWidgetSnapshot("acct-a", walletProps("฿1,240.50"));
      const calls = widget.updateSnapshot.mock.calls.length;

      writeMobileSessionSnapshotCache({ ...session("acct-a"), access_token: "rotated" });

      expect(widget.updateSnapshot).toHaveBeenCalledTimes(calls);
    } finally {
      stop();
    }
  });

  it("given the pushed props > then they never carry the session's token, id or email", () => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    const stop = startWalletWidgetSessionSync();
    try {
      writeMobileSessionSnapshotCache(session("acct-a"));
      writeMobileSessionSnapshotCache(null);
      const serialized = JSON.stringify(pushed());
      expect(serialized).not.toContain("acct-a");
      expect(serialized).not.toContain("token-for");
      expect(serialized).not.toContain("@example.com");
    } finally {
      stop();
    }
  });
});

describe("wallet widget writer > palette sanity", () => {
  it("given the initial card > then it is drawn in the default green", () => {
    expect(WALLET_WIDGET_INITIAL_PROPS.colors).toEqual(WALLET_WIDGET_GREEN);
  });
});
