import { createElement } from "react";
import { render } from "@testing-library/react";
import { Pressable, Text, View } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

// happy-dom reports no layout, so the window is a 390 x 844 phone here.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

import type {
  GoLinkProductPreview,
  GoLinkServerDecision,
  GoLinkServerDecisionReason,
} from "@mobile/api/golinkPreview";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { getMobileEnv } from "@mobile/config/env";
import {
  goLinkResolutionFailureCopy,
  type GoLinkResolutionFailureStatus,
} from "@mobile/features/goLinkFailureRemedy";
import {
  settleGoLinkServerDecision,
  type GoLinkResolutionState,
} from "@mobile/features/useGoLinkResolution";
import { EN_VALUE_TO_KEY, MESSAGES, translateCopy } from "@mobile/i18n/messages";
import { GoLinkResultDialog } from "@mobile/screens/CustomerGoLinkScreen";
import { GoLinkResultSheetV2 } from "@mobile/screens/v2/golink/GoLinkResultSheetV2";

/*
 * #2587 slice 2 — say the true reason.
 *
 * Slice 1 gave the server resolver a `decision.status` and `decision.reason`.
 * With the server resolver flag on, each failed paste now names its real cause
 * and a next step. With the flag off, the client path never sets a reason, and
 * every status keeps the copy it had before this slice.
 */

const PASTED = "https://www.konvy.com/product/123";

const EMPTY_PREVIEW: GoLinkProductPreview = {
  description: null,
  imageUrl: null,
  price: null,
  resolvedUrl: null,
  title: null,
};

/** The copy each status had before slice 2; the client path must keep it. */
const CLIENT_PATH_COPY = {
  unmatched: { title: "This store isn't supported by GoGoLink yet.", body: null },
  product_not_covered: {
    title: "Cashback isn't available for this shop's products yet.",
    body: "You can still buy it — you just won't earn cashback on this link.",
  },
  coverage_check_failed: {
    title: "We couldn't check cashback for this link.",
    body: "Please close this and try again in a moment.",
  },
  link_unresolved: {
    title: "We couldn't check where this link leads.",
    body: "Copy the link again and retry. Cashback can't be tracked without the destination.",
  },
} as const;

const FAILURE_STATUSES = Object.keys(CLIENT_PATH_COPY) as GoLinkResolutionFailureStatus[];

/**
 * One case per server status that can fail, with the reason slice 1's server
 * sends for it. `settled` is the status and reason the hook renders.
 */
const SERVER_CASES: ReadonlyArray<{
  readonly decision: Pick<GoLinkServerDecision, "status" | "reason">;
  readonly settled: { status: GoLinkResolutionFailureStatus; reason: GoLinkServerDecisionReason };
  readonly title: string;
  readonly body: string;
  readonly retryable: boolean;
}> = [
  {
    decision: { status: "unmatched", reason: "no_catalog_match" },
    settled: { status: "unmatched", reason: "no_catalog_match" },
    title: "This store isn't supported by GoGoLink yet.",
    body: "Browse shops in GoGoCash to find stores where you can earn cashback.",
    retryable: false,
  },
  {
    decision: { status: "unmatched", reason: "no_brand_token" },
    settled: { status: "unmatched", reason: "no_brand_token" },
    title: "We couldn't tell which store this link is from.",
    body: "Paste a link to a product or store page from the shop's app or website.",
    retryable: false,
  },
  {
    // #4951: a ShopeeFood link: its host reads as Shopee, but a Shopee
    // marketplace link cannot track a food order.
    decision: { status: "unmatched", reason: "shopee_food_not_supported" },
    settled: { status: "unmatched", reason: "shopee_food_not_supported" },
    title: "ShopeeFood links aren't supported by GoGoLink yet.",
    body: "GoGoLink can't track cashback on ShopeeFood orders.",
    retryable: false,
  },
  {
    decision: { status: "invalid_url", reason: "invalid_url" },
    settled: { status: "unmatched", reason: "invalid_url" },
    title: "This doesn't look like a shop link.",
    body: "Copy the full link from the shop's app or website, then paste it again.",
    retryable: false,
  },
  {
    decision: { status: "product_not_covered", reason: "no_xtra_coverage" },
    settled: { status: "product_not_covered", reason: "no_xtra_coverage" },
    title: "Cashback isn't available for this shop's products yet.",
    body: "You can still buy it — you just won't earn cashback on this link.",
    retryable: false,
  },
  {
    decision: { status: "coverage_check_failed", reason: "xtra_lookup_failed" },
    settled: { status: "coverage_check_failed", reason: "xtra_lookup_failed" },
    title: "We couldn't check cashback for this link.",
    body: "Please close this and try again in a moment.",
    retryable: true,
  },
  {
    decision: { status: "link_unresolved", reason: "short_link_unresolved" },
    settled: { status: "link_unresolved", reason: "short_link_unresolved" },
    title: "We couldn't check where this link leads.",
    body: "Copy the link again and retry. Cashback can't be tracked without the destination.",
    retryable: true,
  },
];

function StubTermsPanel({ onBack }: { onBack: () => void }) {
  return createElement(
    View,
    null,
    createElement(Pressable, { accessibilityRole: "button", onPress: onBack }, [
      createElement(Text, { key: "back" }, "Back"),
    ]),
  );
}

/** Renders the legacy dialog and the v2 sheet with the same match. */
function renderBoth(match: GoLinkResolutionState) {
  const shared = { href: PASTED, live: true, match, productPreview: EMPTY_PREVIEW };
  const legacy = render(
    createElement(GoLinkResultDialog, { ...shared, onClose: vi.fn(), onShopNow: vi.fn() }),
  );
  const v2 = render(
    createElement(GoLinkResultSheetV2, {
      ...shared,
      apiUrl: getMobileEnv().apiUrl,
      formatCashbackLabel: () => "8%",
      onClose: vi.fn(),
      onShopNow: vi.fn(),
      TermsPanel: StubTermsPanel,
    }),
  );
  const text = {
    legacy: legacy.container.textContent ?? "",
    v2: v2.container.textContent ?? "",
  };
  legacy.unmount();
  v2.unmount();
  return text;
}

beforeEach(() => {
  resetSessionEntrances();
});

describe("goLinkResolutionFailureCopy — client path (server resolver flag off)", () => {
  it.each(FAILURE_STATUSES)("keeps the pre-slice-2 copy for %s when there is no reason", (status) => {
    const copy = goLinkResolutionFailureCopy(status);
    expect({ title: copy.title, body: copy.body }).toEqual(CLIENT_PATH_COPY[status]);
    expect(goLinkResolutionFailureCopy(status, null)).toEqual(copy);
  });
});

describe("goLinkResolutionFailureCopy — server path (server resolver flag on)", () => {
  it.each(SERVER_CASES)(
    "names the true reason and next step for $decision.status / $decision.reason",
    ({ body, retryable, settled, title }) => {
      expect(goLinkResolutionFailureCopy(settled.status, settled.reason)).toEqual({
        title,
        body,
        retryable,
      });
    },
  );

  it("gives the four unmatched reasons four different titles", () => {
    const titles = new Set(
      (
        ["no_catalog_match", "no_brand_token", "invalid_url", "shopee_food_not_supported"] as const
      ).map((reason) => goLinkResolutionFailureCopy("unmatched", reason).title),
    );
    expect(titles.size).toBe(4);
  });

  it("does not claim the store is unsupported when the server could not name the store", () => {
    for (const reason of ["no_brand_token", "invalid_url"] as const) {
      expect(goLinkResolutionFailureCopy("unmatched", reason).title).not.toBe(
        "This store isn't supported by GoGoLink yet.",
      );
    }
  });

  it("falls back to the client copy for a reason that does not fit the status", () => {
    expect(goLinkResolutionFailureCopy("unmatched", "xtra_lookup_failed")).toEqual(
      goLinkResolutionFailureCopy("unmatched"),
    );
  });
});

describe("settleGoLinkServerDecision — carries the reason to the copy", () => {
  it.each(SERVER_CASES)(
    "settles $decision.status / $decision.reason as $settled.status with its reason",
    ({ decision, settled }) => {
      const result = settleGoLinkServerDecision(
        { ...decision, brandToken: "konvy", wasShortLink: false, offer: null },
        { xtraShopsEnabled: true },
      );
      expect({ status: result.status, reason: result.reason }).toEqual(settled);
      expect(result.offer).toBeNull();
    },
  );

  it("drops the reason when the Xtra flag overrides the server's status", () => {
    const result = settleGoLinkServerDecision(
      {
        status: "coverage_check_failed",
        reason: "xtra_lookup_failed",
        brandToken: "shopee",
        wasShortLink: false,
        offer: null,
      },
      { xtraShopsEnabled: false },
    );
    expect(result).toEqual({
      status: "product_not_covered",
      offer: null,
      reason: null,
      analytics: {},
    });
  });
});

describe("GoGoLink result copy — both dialogs show the true reason", () => {
  it.each(SERVER_CASES)(
    "legacy and v2 show the same words for server $decision.status / $decision.reason",
    ({ body, settled, title }) => {
      const text = renderBoth({ offer: null, ...settled });

      for (const line of [title, body, "Link from konvy.com"]) {
        expect(text.legacy, `legacy shows "${line}"`).toContain(line);
        expect(text.v2, `v2 shows "${line}"`).toContain(line);
      }
      expect(text.legacy).not.toContain("%");
      expect(text.v2).not.toContain("%");
    },
  );

  it.each(FAILURE_STATUSES)("keeps the client-path copy for %s in both dialogs", (status) => {
    const text = renderBoth({ offer: null, status });
    const { body, title } = CLIENT_PATH_COPY[status];

    for (const line of body ? [title, body] : [title]) {
      expect(text.legacy).toContain(line);
      expect(text.v2).toContain(line);
    }
    for (const serverOnly of [
      "Browse shops in GoGoCash to find stores where you can earn cashback.",
      "We couldn't tell which store this link is from.",
      "This doesn't look like a shop link.",
      "ShopeeFood links aren't supported by GoGoLink yet.",
    ]) {
      expect(text.legacy).not.toContain(serverOnly);
      expect(text.v2).not.toContain(serverOnly);
    }
  });
});

describe("GoGoLink failure-reason copy — i18n (en/th/vi)", () => {
  const strings = [
    ...new Set(
      SERVER_CASES.flatMap(({ body, title }) => [title, body]).concat(
        FAILURE_STATUSES.flatMap((status) => {
          const { body, title } = CLIENT_PATH_COPY[status];
          return body ? [title, body] : [title];
        }),
      ),
    ),
  ];

  it.each(strings)("resolves %j in Thai and Vietnamese", (english) => {
    const key = EN_VALUE_TO_KEY.get(english);
    expect(key, `"${english}" has no catalog key`).toBeDefined();
    expect(MESSAGES.th[key ?? ""]).toBeTruthy();
    expect(MESSAGES.vi[key ?? ""]).toBeTruthy();
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });
});
