// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listHeldConversions: vi.fn(),
  listHeldConversionsForReview: vi.fn(),
}));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  listHeldConversions: api.listHeldConversions,
  listHeldConversionsForReview: api.listHeldConversionsForReview,
}));

import { boardList, emptyList } from "./heldFixtures";
import { useHeldConversions } from "./useHeldConversions";

import { makeQueryClient } from "@/lib/query/queryClient";
import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";

/** The classic Held panel's key (HeldConversionsPanel, #2889). */
const CLASSIC_KEY = ["money-operations", "held-conversions"];
/** Page 17's own key (#5185). */
const REVIEW_KEY = ["money-operations", "held-conversions", "review"];

function Probe({ enabled }: { enabled: boolean }) {
  const query = useHeldConversions(enabled);
  if (query.isSuccess) return <p>{`rows ${query.data.rows.length}`}</p>;
  if (query.isError) return <p>read failed</p>;
  return <p>waiting</p>;
}

function renderProbe(enabled: boolean, client = makeQueryClient()) {
  // The app's own client, its retry policy included, so only the hook's own
  // `retry: false` keeps a failed read to one call.
  return renderWithAppQueryClient(<Probe enabled={enabled} />, client);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useHeldConversions (#4202)", () => {
  it("reads page 17's own list, with the Review panel's facts, once; the classic panel's cached list is neither used nor filled (#5185)", async () => {
    api.listHeldConversionsForReview.mockResolvedValue(boardList);
    const client = makeQueryClient();
    // The classic panel read its plain list earlier in this session.
    client.setQueryData(CLASSIC_KEY, emptyList);
    renderProbe(true, client);
    expect(await screen.findByText("rows 10")).toBeInTheDocument();
    expect(api.listHeldConversionsForReview).toHaveBeenCalledTimes(1);
    expect(api.listHeldConversions).not.toHaveBeenCalled();
    expect(client.getQueryData(CLASSIC_KEY)).toBe(emptyList);
  });

  it("asks nothing while it is off (an admin outside head office)", () => {
    renderProbe(false);
    expect(screen.getByText("waiting")).toBeInTheDocument();
    expect(api.listHeldConversionsForReview).not.toHaveBeenCalled();
    expect(api.listHeldConversions).not.toHaveBeenCalled();
  });

  it("page 17's list, with usernames and full user IDs, leaves memory 30 minutes after the page closes, as the app's lists do (#5185)", async () => {
    api.listHeldConversionsForReview.mockResolvedValue(boardList);
    const client = makeQueryClient();
    const view = renderProbe(true, client);
    expect(await screen.findByText("rows 10")).toBeInTheDocument();
    const review = () =>
      client.getQueryCache().find({ queryKey: REVIEW_KEY, exact: true });
    expect(review()).toBeDefined();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      view.unmount();
      vi.advanceTimersByTime(30 * 60 * 1000);
      expect(review()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a failed read, so Could not load shows at once", async () => {
    api.listHeldConversionsForReview.mockRejectedValue(new Error("down"));
    renderProbe(true);
    expect(await screen.findByText("read failed")).toBeInTheDocument();
    expect(api.listHeldConversionsForReview).toHaveBeenCalledTimes(1);
  });
});
