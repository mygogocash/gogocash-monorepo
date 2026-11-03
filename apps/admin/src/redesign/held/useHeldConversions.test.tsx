// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listHeldConversions: vi.fn() }));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  listHeldConversions: api.listHeldConversions,
}));

import { emptyList } from "./heldFixtures";
import { useHeldConversions } from "./useHeldConversions";

import { makeQueryClient } from "@/lib/query/queryClient";
import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";

function Probe({ enabled }: { enabled: boolean }) {
  const query = useHeldConversions(enabled);
  if (query.isSuccess) return <p>{`rows ${query.data.rows.length}`}</p>;
  if (query.isError) return <p>read failed</p>;
  return <p>waiting</p>;
}

function renderProbe(enabled: boolean) {
  // The app's own client, its retry policy included, so only the hook's own
  // `retry: false` keeps a failed read to one call.
  return renderWithAppQueryClient(
    <Probe enabled={enabled} />,
    makeQueryClient(),
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useHeldConversions (#4202)", () => {
  it("reads the held list once, through the classic panel's API client", async () => {
    api.listHeldConversions.mockResolvedValue(emptyList);
    renderProbe(true);
    expect(await screen.findByText("rows 0")).toBeInTheDocument();
    expect(api.listHeldConversions).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while it is off (an admin outside head office)", () => {
    renderProbe(false);
    expect(screen.getByText("waiting")).toBeInTheDocument();
    expect(api.listHeldConversions).not.toHaveBeenCalled();
  });

  it("does not retry a failed read, so Could not load shows at once", async () => {
    api.listHeldConversions.mockRejectedValue(new Error("down"));
    renderProbe(true);
    expect(await screen.findByText("read failed")).toBeInTheDocument();
    expect(api.listHeldConversions).toHaveBeenCalledTimes(1);
  });
});
