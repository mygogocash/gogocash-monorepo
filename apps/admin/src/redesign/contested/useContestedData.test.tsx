// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getStranded: vi.fn(),
  preview: vi.fn(),
}));

vi.mock("@/lib/api/adminV2MoneyHomeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2MoneyHomeApi")>()),
  getStrandedMyCashbackAccounts: api.getStranded,
}));
vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  previewMyCashbackAdjudication: api.preview,
}));

import { A01, B1, B2, BOARD_LIST, previewAnswer } from "./contestedFixtures";
import {
  useMemberPreviews,
  useStrandedAccounts,
  useStrandedSearch,
  type StrandedSearch,
} from "./useContestedData";

function ListProbe() {
  const query = useStrandedAccounts();
  if (query.isSuccess) return <p>{`accounts ${query.data.total}`}</p>;
  if (query.isError) return <p>read failed</p>;
  return <p>waiting</p>;
}

function PreviewProbe({ enabled }: { enabled: boolean }) {
  const previews = useMemberPreviews(A01, [B1, B2], 0, enabled);
  const answered = previews.filter((preview) => preview.isSuccess).length;
  return <p>{`previews ${answered}`}</p>;
}

function SearchProbe({ search }: { search: StrandedSearch | null }) {
  const query = useStrandedSearch(search);
  if (query.isSuccess) return <p>{`found ${query.data.total}`}</p>;
  if (query.isError) return <p>search failed</p>;
  return <p>no search</p>;
}

function renderWith(node: ReactNode) {
  // No retry default on this client, so each hook's own setting is what runs.
  const client = new QueryClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("useContestedData (#4197)", () => {
  it("reads the list once with no search, through the typed client", async () => {
    api.getStranded.mockResolvedValue(BOARD_LIST);
    renderWith(<ListProbe />);
    expect(await screen.findByText("accounts 5")).toBeInTheDocument();
    expect(api.getStranded).toHaveBeenCalledTimes(1);
    expect(api.getStranded).toHaveBeenCalledWith();
  });

  it("does not retry a failed list read, so Could not load shows at once", async () => {
    api.getStranded.mockRejectedValue(new Error("down"));
    renderWith(<ListProbe />);
    expect(await screen.findByText("read failed")).toBeInTheDocument();
    expect(api.getStranded).toHaveBeenCalledTimes(1);
  });

  it("previews each member once with the member, and asks nothing while off", async () => {
    api.preview.mockImplementation(previewAnswer);
    const off = renderWith(<PreviewProbe enabled={false} />);
    expect(screen.getByText("previews 0")).toBeInTheDocument();
    expect(api.preview).not.toHaveBeenCalled();
    off.unmount();
    renderWith(<PreviewProbe enabled />);
    expect(await screen.findByText("previews 2")).toBeInTheDocument();
    expect(api.preview).toHaveBeenCalledTimes(2);
    expect(api.preview).toHaveBeenCalledWith({ account_id: A01, user_id: B1 });
    expect(api.preview).toHaveBeenCalledWith({ account_id: A01, user_id: B2 });
  });

  it("searches once per press with the text it is given, asks nothing without a search, and never retries", async () => {
    api.getStranded.mockRejectedValueOnce(new Error("down"));
    api.getStranded.mockResolvedValue({ ...BOARD_LIST, q: "0812345678" });
    const { client, rerender } = renderWith(<SearchProbe search={null} />);
    expect(screen.getByText("no search")).toBeInTheDocument();
    expect(api.getStranded).not.toHaveBeenCalled();
    rerender(
      <QueryClientProvider client={client}>
        <SearchProbe search={{ q: "0812345678", press: 1 }} />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText("search failed", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(api.getStranded).toHaveBeenCalledTimes(1);
    expect(api.getStranded).toHaveBeenCalledWith({ q: "0812345678" });
    rerender(
      <QueryClientProvider client={client}>
        <SearchProbe search={{ q: "0812345678", press: 2 }} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("found 5")).toBeInTheDocument();
    expect(api.getStranded).toHaveBeenCalledTimes(2);
  });
});
