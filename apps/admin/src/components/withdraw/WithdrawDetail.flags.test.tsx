// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Dispatch, SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WithdrawUserEditDraft } from "@/lib/withdrawUserContactState";

/**
 * Pre-launch feature-flag gating for WithdrawDetail's embedded surfaces.
 * Contract mirrors featureFlags.ts: each surface ships ENABLED by default and
 * ONLY the literal env "0" hides it. These render tests pin both flag states
 * for every gated surface (the "Benefits & Scoring" tab, the GoGoPass edit
 * select, the subscription content block, and the inline standing rows), and
 * the documented risk: a ?tab=subscription deep-link must NOT strand activeTab
 * on a removed tab.
 */

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  updateWithdrawUserProfile: vi.fn(async (_body: unknown) => undefined),
  toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "u-1" }),
  useSearchParams: () => mocks.searchParams,
}));

// A user rich enough to populate every gated standing row + the edit form.
const USER = {
  _id: "u-1",
  firstName: "Ada",
  lastName: "Lovelace",
  username: "ada",
  email: "ada@example.com",
  emails: ["ada@example.com"],
  mobile: "+66810000000",
  mobiles: ["+66810000000"],
  fullName: "Ada Lovelace",
  birthdate: "1990-01-01",
  gender: "female",
  streetAddress: "1 Analytical Way",
  city: "London",
  country: "UK",
  zipCode: "SW1",
  creditScore: 720,
  subscriptionPlan: "monthly",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  buyerId: "b-1",
  publisherId: "p-1",
  gogopassActive: true,
  wallet: "0xabc",
};

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (url.includes("list-check-admin")) {
      return { user: USER, allConversions: [] };
    }
    return {};
  }),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({
    data: [{ userId: "u-1", tierName: "GoGoPass Plus" }],
  })),
  resolveCashbackRequest: vi.fn(async () => ({})),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: mocks.toastSuccess },
}));

vi.mock("@/lib/api/withdrawUserContactApi", () => ({
  deleteWithdrawUserData: vi.fn(async () => undefined),
  sendWithdrawUserContactOtp: vi.fn(async () => ({})),
  updateWithdrawUserProfile: mocks.updateWithdrawUserProfile,
  verifyWithdrawUserContactOtp: vi.fn(async () => undefined),
}));

// Sibling surfaces that aren't under test: neutralise them so this test
// isolates WithdrawDetail's own inline JSX. UserActiveBenefits is stubbed to a
// probe so the subscription content block's presence is observable.
vi.mock("./UserActiveBenefits", () => ({
  default: () => <div data-testid="user-active-benefits" />,
}));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawDetailLazyGrids", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({
  default: ({
    setUserDraft,
  }: {
    setUserDraft: Dispatch<SetStateAction<WithdrawUserEditDraft>>;
  }) => (
    <>
      <button
        type="button"
        onClick={() =>
          setUserDraft((draft) => ({
            ...draft,
            emailRows: [
              {
                clientId: "pending-email",
                value: "new@example.com",
                otpVerified: false,
                otpInput: "",
                otpBusy: "idle",
                contactMsg: null,
              },
            ],
          }))
        }
      >
        Add pending email
      </button>
      <button
        type="button"
        onClick={() => setUserDraft((draft) => ({ ...draft, emailRows: [] }))}
      >
        Remove email
      </button>
    </>
  ),
}));
// A plain input for the flatpickr birth date, so a test can change it.
vi.mock("@/components/form/date-picker", () => ({
  default: ({
    id,
    value,
    onValueChange,
  }: {
    id?: string;
    value?: string;
    onValueChange?: (value: string) => void;
  }) => (
    <input
      id={id}
      value={value ?? ""}
      onChange={(event) => onValueChange?.(event.target.value)}
    />
  ),
}));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

// #4359: the page reads the signed-in admin's role; this file has no session.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import WithdrawDetail from "./WithdrawDetail";

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

const setFlags = (creditScore?: string, gogopass?: string) => {
  vi.stubEnv("NEXT_PUBLIC_ENABLE_CREDIT_SCORE", creditScore);
  vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", gogopass);
};

beforeEach(() => {
  mocks.searchParams = new URLSearchParams();
  USER.fullName = "Ada Lovelace";
  USER.username = "ada";
  USER.gender = "female";
  USER.birthdate = "1990-01-01";
  mocks.updateWithdrawUserProfile.mockClear();
  // As the API does (#5314): a saved `fullName` becomes the username, and a
  // sent gender or birth date is written (#5361).
  mocks.updateWithdrawUserProfile.mockImplementation(async (body: unknown) => {
    if (typeof body !== "object" || body === null) return;
    if ("fullName" in body && typeof body.fullName === "string") {
      USER.username = body.fullName;
    }
    if ("gender" in body && typeof body.gender === "string") {
      USER.gender = body.gender.trim();
    }
    if ("birthdate" in body && typeof body.birthdate === "string") {
      USER.birthdate = body.birthdate.trim();
    }
  });
  mocks.toastSuccess.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('WithdrawDetail > "Benefits & Scoring" tab gating', () => {
  it("given both flags default-on > then the tab is shown", async () => {
    setFlags(undefined, undefined);
    renderDetail();
    expect(
      await screen.findByRole("button", { name: "Benefits & Scoring" }),
    ).toBeInTheDocument();
  });

  it('given both flags "0" > then the tab is hidden', async () => {
    setFlags("0", "0");
    renderDetail();
    // Wait for the User Info tab to populate (unique identity row), then assert
    // the tab button is gone. ("User Info" itself is ambiguous — it is both a
    // tab label and the section heading.)
    await screen.findByText("First name:");
    expect(
      screen.queryByRole("button", { name: "Benefits & Scoring" }),
    ).toBeNull();
  });

  it("given only credit-score on > then the tab is still shown", async () => {
    setFlags(undefined, "0");
    renderDetail();
    expect(
      await screen.findByRole("button", { name: "Benefits & Scoring" }),
    ).toBeInTheDocument();
  });
});

describe("WithdrawDetail > subscription content block gating", () => {
  it("given ?tab=subscription with GoGoPass on > then the content renders", async () => {
    setFlags("0", undefined);
    mocks.searchParams = new URLSearchParams("tab=subscription");
    renderDetail();
    expect(
      await screen.findByTestId("user-active-benefits"),
    ).toBeInTheDocument();
  });

  it('given ?tab=subscription with both flags "0" > then activeTab falls back to User Info and no subscription content leaks', async () => {
    setFlags("0", "0");
    mocks.searchParams = new URLSearchParams("tab=subscription");
    renderDetail();
    // Fallback: the User Info tab is active (its Part-1 identity row renders).
    await screen.findByText("First name:");
    expect(screen.queryByTestId("user-active-benefits")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Benefits & Scoring" }),
    ).toBeNull();
  });
});

describe("WithdrawDetail > inline standing rows gating", () => {
  it("given credit-score on > then Credit Score and Credit Tier rows are shown", async () => {
    setFlags(undefined, "0");
    renderDetail();
    expect(await screen.findByText("Credit Score:")).toBeInTheDocument();
    expect(screen.getByText("Credit Tier:")).toBeInTheDocument();
  });

  it('given credit-score "0" > then Credit Score and Credit Tier rows are hidden', async () => {
    setFlags("0", undefined);
    renderDetail();
    await screen.findByText("First name:");
    expect(screen.queryByText("Credit Score:")).toBeNull();
    expect(screen.queryByText("Credit Tier:")).toBeNull();
  });

  it("given GoGoPass on > then Membership and Subscription rows are shown", async () => {
    setFlags("0", undefined);
    renderDetail();
    expect(await screen.findByText("Membership:")).toBeInTheDocument();
    expect(screen.getByText("Subscription:")).toBeInTheDocument();
  });

  it('given GoGoPass "0" > then Membership and Subscription rows are hidden', async () => {
    setFlags(undefined, "0");
    renderDetail();
    await screen.findByText("First name:");
    expect(screen.queryByText("Membership:")).toBeNull();
    expect(screen.queryByText("Subscription:")).toBeNull();
  });
});

describe("WithdrawDetail > profile save with pending contact OTP", () => {
  it("saves profile fields while omitting the unverified contact channel", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("editUser=1");
    renderDetail();

    const username = await screen.findByLabelText("Username");
    await user.click(screen.getByRole("button", { name: "Add pending email" }));
    expect(
      screen.getByText(/Unverified email changes will not be saved/),
    ).toBeInTheDocument();

    await user.clear(username);
    await user.type(username, "ada.byron");
    const saveButton = screen.getByRole("button", { name: "Save changes" });
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);

    await waitFor(() =>
      expect(mocks.updateWithdrawUserProfile).toHaveBeenCalledTimes(1),
    );
    const payload = mocks.updateWithdrawUserProfile.mock.calls[0][0];
    expect(payload).toMatchObject({
      userId: "u-1",
      fullName: "ada.byron",
      mobiles: ["+66810000000"],
    });
    expect(payload).not.toHaveProperty("emails");
    // #5361: untouched, so not sent.
    expect(payload).not.toHaveProperty("gender");
    expect(payload).not.toHaveProperty("birthdate");
    expect(payload).not.toHaveProperty("wallet");
    expect(payload).not.toHaveProperty("gogopassActive");
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "Changes saved. Unverified email changes were not saved.",
    );
    expect(await screen.findByText("ada.byron")).toBeInTheDocument();
  });
});

// #5314: the API sends a member's `username`, never `fullName`, and stores a
// saved `fullName` as the username. The box started from `fullName` (always
// empty) and was always sent, so every save erased the username.
async function saveAndReadBody(
  user: ReturnType<typeof userEvent.setup>,
): Promise<Record<string, unknown>> {
  const save = screen.getByRole("button", { name: "Save changes" });
  expect(save).toBeEnabled();
  await user.click(save);
  await waitFor(() =>
    expect(mocks.updateWithdrawUserProfile).toHaveBeenCalledTimes(1),
  );
  return mocks.updateWithdrawUserProfile.mock.calls[0][0] as Record<
    string,
    unknown
  >;
}

describe("WithdrawDetail > the username box (#5314)", () => {
  beforeEach(() => {
    // The member as the API sends it: a username, no full name.
    Reflect.deleteProperty(USER, "fullName");
    mocks.searchParams = new URLSearchParams("editUser=1");
  });

  it("is labelled Username and starts from the member's username", async () => {
    renderDetail();
    const box = await screen.findByLabelText("Username");
    expect(box).toHaveValue("ada");
    // No browser fill of the admin's own name, and the API's 200 limit.
    expect(box).toHaveAttribute("autocomplete", "off");
    expect(box).toHaveAttribute("maxlength", "200");
    expect(screen.queryByLabelText("Full name")).toBeNull();
  });

  it("a gender-only save > sends no username", async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.selectOptions(await screen.findByLabelText("Gender"), "Male");
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ gender: "Male" });
    expect(body).not.toHaveProperty("fullName");
  });

  it("a birth-date-only save > sends no username", async () => {
    const user = userEvent.setup();
    renderDetail();
    fireEvent.change(await screen.findByLabelText("Birth date"), {
      target: { value: "1990-01-02" },
    });
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ birthdate: "1990-01-02" });
    expect(body).not.toHaveProperty("fullName");
  });

  it("a contact-only save > sends no username", async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole("button", { name: "Remove email" }),
    );
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ emails: [], mobiles: ["+66810000000"] });
    expect(body).not.toHaveProperty("fullName");
  });

  it("an emptied box > Save stays off, and a later save sends no username", async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.clear(await screen.findByLabelText("Username"));
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Gender"), "Male");
    const body = await saveAndReadBody(user);
    expect(body).not.toHaveProperty("fullName");
    expect(USER.username).toBe("ada");
  });
});

// #5361: the editor opens the stored birth date as yyyy-mm-dd, a lossy copy
// (a stored "12/05/1994" opens as a December date, one it cannot read opens
// empty), and every save sent it and the gender back. A save sends either one
// only when the admin changed it.
describe("WithdrawDetail > gender and birth date only when changed (#5361)", () => {
  beforeEach(() => {
    mocks.searchParams = new URLSearchParams("editUser=1");
  });

  it("a username-only save > sends no gender and no birth date", async () => {
    const user = userEvent.setup();
    renderDetail();
    const username = await screen.findByLabelText("Username");
    await user.clear(username);
    await user.type(username, "ada.byron");
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ fullName: "ada.byron" });
    expect(body).not.toHaveProperty("gender");
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a contact-only save > sends no gender and no birth date", async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole("button", { name: "Remove email" }),
    );
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ emails: [] });
    expect(body).not.toHaveProperty("gender");
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a gender-only save > sends no birth date", async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.selectOptions(await screen.findByLabelText("Gender"), "Male");
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ gender: "Male" });
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a birth-date-only save > sends no gender", async () => {
    const user = userEvent.setup();
    renderDetail();
    fireEvent.change(await screen.findByLabelText("Birth date"), {
      target: { value: "1990-01-02" },
    });
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ birthdate: "1990-01-02" });
    expect(body).not.toHaveProperty("gender");
  });

  it("a stored 12/05/1994 > survives a gender-only save", async () => {
    USER.birthdate = "12/05/1994";
    const user = userEvent.setup();
    renderDetail();
    await user.selectOptions(await screen.findByLabelText("Gender"), "Male");
    const body = await saveAndReadBody(user);
    expect(body).not.toHaveProperty("birthdate");
    expect(USER.birthdate).toBe("12/05/1994");
    expect(USER.gender).toBe("Male");
  });

  it("a stored birth date the editor cannot read > survives a username-only save", async () => {
    USER.birthdate = "31/12/1994";
    const user = userEvent.setup();
    renderDetail();
    const username = await screen.findByLabelText("Username");
    await user.clear(username);
    await user.type(username, "ada.byron");
    const body = await saveAndReadBody(user);
    expect(body).not.toHaveProperty("birthdate");
    expect(USER.birthdate).toBe("31/12/1994");
  });

  it("a cleared birth date > is sent empty, with no gender", async () => {
    const user = userEvent.setup();
    renderDetail();
    fireEvent.change(await screen.findByLabelText("Birth date"), {
      target: { value: "" },
    });
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ birthdate: "" });
    expect(body).not.toHaveProperty("gender");
    expect(USER.birthdate).toBe("");
  });
});

// #5361: the customer app stores gender lower case ("male", "unspecified"),
// which matched no option, so the select showed "Select gender" and an admin
// who went back to it cleared the member's gender.
describe("WithdrawDetail > a stored gender the options do not spell (#5361)", () => {
  beforeEach(() => {
    mocks.searchParams = new URLSearchParams("editUser=1");
  });

  async function changeUsername(user: ReturnType<typeof userEvent.setup>) {
    const username = await screen.findByLabelText("Username");
    await user.clear(username);
    await user.type(username, "ada.byron");
  }

  it("a stored lower-case gender > opens as its option, and untouched is not sent", async () => {
    USER.gender = "male";
    const user = userEvent.setup();
    renderDetail();
    expect(await screen.findByLabelText("Gender")).toHaveValue("Male");
    await changeUsername(user);
    const body = await saveAndReadBody(user);
    expect(body).not.toHaveProperty("gender");
    expect(USER.gender).toBe("male");
  });

  it("another gender picked, then the stored one again > sends no gender", async () => {
    USER.gender = "male";
    const user = userEvent.setup();
    renderDetail();
    const gender = await screen.findByLabelText("Gender");
    await user.selectOptions(gender, "Female");
    await user.selectOptions(gender, "Male");
    await changeUsername(user);
    const body = await saveAndReadBody(user);
    expect(body).not.toHaveProperty("gender");
    expect(USER.gender).toBe("male");
  });

  it("a stored gender no option matches > offered as Current, and going back to it sends nothing", async () => {
    USER.gender = "unspecified";
    const user = userEvent.setup();
    renderDetail();
    const gender = await screen.findByLabelText("Gender");
    expect(gender).toHaveValue("unspecified");
    expect(
      screen.getByRole("option", { name: "Current: unspecified" }),
    ).toBeInTheDocument();
    await user.selectOptions(gender, "Female");
    await user.selectOptions(gender, "Current: unspecified");
    await changeUsername(user);
    const body = await saveAndReadBody(user);
    expect(body).not.toHaveProperty("gender");
    expect(USER.gender).toBe("unspecified");
  });

  it("a deliberate clear > sends an empty gender", async () => {
    USER.gender = "male";
    const user = userEvent.setup();
    renderDetail();
    await user.selectOptions(
      await screen.findByLabelText("Gender"),
      "Select gender",
    );
    const body = await saveAndReadBody(user);
    expect(body).toMatchObject({ gender: "" });
    expect(body).not.toHaveProperty("birthdate");
    expect(USER.gender).toBe("");
  });
});
