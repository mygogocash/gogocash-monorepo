// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProgrammeRulesPanel } from "./ProgrammeRulesPanel";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: mocks.get, post: mocks.post },
}));
vi.mock("react-hot-toast", () => ({
  default: { success: mocks.toastSuccess, error: vi.fn() },
}));

const METHODS = [
  { key: "cashback", label: "Cashback" },
  { key: "incentivised_loyalty", label: "Incentivised traffic / Loyalty" },
  { key: "social_media", label: "Social media" },
];

function view(patch: Record<string, unknown> = {}) {
  return {
    offer: {
      id: "o1",
      name: "Lazada TH",
      source: "involve",
      programme_id: "4648",
    },
    status: {
      has_rules: false,
      cashback: "unknown",
      partner_terms_cashback: "prohibited",
      go_live_block: "PROGRAMME_RULES_MISSING",
      terms_changed_since_check: false,
      recheck_due: false,
      prohibits_cashback: true,
    },
    block: {
      code: "PROGRAMME_RULES_MISSING",
      message: "Record this programme's rules before it can go live.",
    },
    current: null,
    partner_terms: {
      from: "stored_text",
      cashback: "prohibited",
      allowed_methods: ["social_media"],
      prohibited_methods: ["cashback", "incentivised_loyalty"],
      parse_status: "parsed",
      seen_at: null,
      text: "Prohibited Promotion Methods:\nCashback",
    },
    history: [],
    methods: METHODS,
    recheck_after_days: 31,
    ...patch,
  };
}

function renderPanel(offerId = "o1") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProgrammeRulesPanel offerId={offerId} />
    </QueryClientProvider>,
  );
}

// #3130 slice D: the brand page shows the server's answer about a
// programme's promotion rules and lets a Super Admin record them.
describe("ProgrammeRulesPanel", () => {
  afterEach(() => {
    cleanup();
    mocks.get.mockReset();
    mocks.post.mockReset();
    mocks.toastSuccess.mockReset();
  });

  it("given no rules record > then it says the programme cannot go live and what the partner text reads as", async () => {
    mocks.get.mockResolvedValue({ data: view() });

    renderPanel();

    expect(
      await screen.findByText(
        "No rules recorded yet. This programme cannot go live until they are.",
      ),
    ).toBeTruthy();
    expect(mocks.get).toHaveBeenCalledWith("/admin/programme-rules/offer/o1");
    expect(
      screen.getByText(
        /The partner text stored on this programme reads as: cashback prohibited\. Prohibited: Cashback, Incentivised traffic \/ Loyalty\./,
      ),
    ).toBeTruthy();
  });

  it("given recorded rules that allow cashback and changed terms > then it shows both", async () => {
    mocks.get.mockResolvedValue({
      data: view({
        status: {
          has_rules: true,
          cashback: "allowed",
          partner_terms_cashback: "unknown",
          go_live_block: null,
          terms_changed_since_check: true,
          recheck_due: true,
          prohibits_cashback: false,
        },
        block: null,
        partner_terms: {
          from: "sync",
          cashback: "unknown",
          allowed_methods: [],
          prohibited_methods: [],
          parse_status: "unparsed",
          seen_at: "2026-10-01T05:00:00.000Z",
          text: "New offer copy",
        },
        current: {
          sequence: 2,
          cashback: "allowed",
          allowed_methods: ["cashback"],
          prohibited_methods: [],
          source_url: "https://app.involve.asia/offers/4648",
          checked_on: "2026-09-01",
          recorded_at: "2026-09-01T03:00:00.000Z",
          recorded_by_label: "ops@gogocash.co",
          note: null,
        },
      }),
    });

    renderPanel();

    expect(
      await screen.findByText(
        "Rules allow cashback. Checked 2026-09-01 by ops@gogocash.co.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The partner's terms changed since the last check. Check them and record the rules again.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Re-check due/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Record a re-check" }),
    ).toBeTruthy();
  });

  it("records rules with the chosen answer, methods, link and date, and needs a note to contradict the partner text", async () => {
    mocks.get.mockResolvedValue({ data: view() });
    mocks.post.mockResolvedValue({ data: view() });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Record rules" }),
    );
    // Starts from the partner text reading.
    expect((screen.getByLabelText("Cashback") as HTMLSelectElement).value).toBe(
      "prohibited",
    );

    // No answer chosen yet: nothing is sent.
    fireEvent.submit(
      screen.getByRole("form", { name: "Record programme rules" }),
    );
    expect(
      await screen.findByText("Choose whether the partner allows cashback."),
    ).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Prohibited"));
    fireEvent.change(screen.getByPlaceholderText("https://"), {
      target: { value: " https://app.involve.asia/offers/4648 " },
    });
    fireEvent.submit(
      screen.getByRole("form", { name: "Record programme rules" }),
    );

    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    const [url, body] = mocks.post.mock.calls[0];
    expect(url).toBe("/admin/programme-rules/offer/o1");
    expect(body).toMatchObject({
      cashback: "prohibited",
      prohibited_methods: ["cashback", "incentivised_loyalty"],
      allowed_methods: ["social_media"],
      source_url: "https://app.involve.asia/offers/4648",
      checked_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(body).not.toHaveProperty("note");
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Programme rules recorded.",
      ),
    );
  });

  it("shows the note as required when recording Allowed against a prohibiting partner text", async () => {
    mocks.get.mockResolvedValue({ data: view() });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Record rules" }),
    );
    fireEvent.click(screen.getByLabelText("Allowed"));

    expect(screen.getByText("Note (required)")).toBeTruthy();
  });

  it("shows the API reason when recording is refused", async () => {
    mocks.get.mockResolvedValue({ data: view() });
    mocks.post.mockRejectedValue({
      response: {
        data: {
          message:
            "You don't have permission for this action. Ask an administrator if you need access.",
        },
      },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Record rules" }),
    );
    fireEvent.click(screen.getByLabelText("Prohibited"));
    fireEvent.change(screen.getByPlaceholderText("https://"), {
      target: { value: "https://app.involve.asia/offers/4648" },
    });
    fireEvent.submit(
      screen.getByRole("form", { name: "Record programme rules" }),
    );

    expect(
      await screen.findByText(/You don't have permission for this action/),
    ).toBeTruthy();
  });

  it("renders nothing for a mock-mode answer or without an offer id", async () => {
    mocks.get.mockResolvedValue({ data: { ok: true } });
    const { container } = renderPanel();
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(
      container.querySelector("[data-testid=programme-rules-panel]"),
    ).toBeNull();

    cleanup();
    mocks.get.mockClear();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProgrammeRulesPanel offerId={undefined} />
      </QueryClientProvider>,
    );
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
