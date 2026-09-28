// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import toast from "react-hot-toast";

import type { FloatingWidgetAdmin } from "@gogocash/contracts";
import {
  fetchAdminFloatingWidgets,
  saveAdminFloatingWidgets,
  uploadFloatingWidgetMedia,
} from "@/lib/floatingWidgetApi";
import FloatingWidgetSetForm from "./FloatingWidgetSetForm";

vi.mock("@/lib/floatingWidgetApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/floatingWidgetApi")>()),
  fetchAdminFloatingWidgets: vi.fn(),
  saveAdminFloatingWidgets: vi.fn(),
  uploadFloatingWidgetMedia: vi.fn(),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  usePathname: () => "/banner/floating-widget",
  useSearchParams: () => searchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

let canManage = true;
let canMutateGlobal = true;
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "banner:manage" ? canManage : true,
    canMutateGlobal,
    countrySet: "all",
    ready: true,
    role: "editor",
    rolesLoaded: true,
  }),
}));

vi.mock("@/components/market/CmsMarketScopeBar", () => ({
  default: ({ market }: { market: string }) => (
    <div data-testid="market-scope">{market}</div>
  ),
}));

// flatpickr is exercised by its own tests; here the field only has to report
// the wall-time string the real picker emits (`Y-m-d\TH:i`).
vi.mock("@/components/form/date-picker", () => ({
  default: ({
    id,
    ariaLabel,
    value,
    disabled,
    onValueChange,
  }: {
    id: string;
    ariaLabel?: string;
    value?: string;
    disabled?: boolean;
    onValueChange?: (next: string) => void;
  }) => (
    <input
      id={id}
      aria-label={ariaLabel}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onValueChange?.(event.target.value)}
    />
  ),
}));

vi.mock("@/components/banner/BannerDestinationIdPicker", () => ({
  default: ({
    value,
    disabled,
    onChange,
  }: {
    value: string;
    disabled?: boolean;
    onChange: (id: string) => void;
  }) => (
    <input
      aria-label="Destination id"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

const fetchMock = vi.mocked(fetchAdminFloatingWidgets);
const saveMock = vi.mocked(saveAdminFloatingWidgets);
const uploadMock = vi.mocked(uploadFloatingWidgetMedia);

function admin(patch: Partial<FloatingWidgetAdmin> = {}): FloatingWidgetAdmin {
  return {
    widgetId: "fw_1",
    enabled: true,
    priority: 40,
    label: "Shop Lazada",
    imageStaticUrl: "https://media.gogocash.co/floating-widget/a.png",
    imageAnimatedUrl: null,
    motion: "bob",
    link: { kind: "app", destination: "quest" },
    startsAt: "2026-10-01T02:00:00.000Z",
    endsAt: "2026-10-08T02:00:00.000Z",
    ...patch,
  };
}

const card = (n: number) =>
  screen.getByRole("group", { name: new RegExp(`^Widget ${n} of 3`) });

const saveButton = () => screen.getByRole("button", { name: /save widgets/i });

async function renderLoaded() {
  render(<FloatingWidgetSetForm />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.queryByText(/loading floating widgets/i)).toBeNull(),
  );
}

beforeEach(() => {
  searchParams = new URLSearchParams();
  canManage = true;
  canMutateGlobal = true;
  fetchMock.mockReset();
  saveMock.mockReset();
  uploadMock.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  fetchMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe("FloatingWidgetSetForm > load", () => {
  it("given ?market=VN > then loads that market's set and shows its timezone", async () => {
    searchParams = new URLSearchParams("market=VN");
    fetchMock.mockResolvedValue([admin()]);

    await renderLoaded();

    expect(fetchMock).toHaveBeenCalledWith("VN");
    expect(screen.getByTestId("market-scope")).toHaveTextContent("VN");
    expect(within(card(1)).getByLabelText(/^label/i)).toHaveValue(
      "Shop Lazada",
    );
    // 02:00Z is 09:00 in Ho Chi Minh (UTC+7).
    expect(within(card(1)).getByLabelText(/starts at/i)).toHaveValue(
      "2026-10-01T09:00",
    );
    expect(
      screen.getAllByText(/Asia\/Ho_Chi_Minh \(UTC\+7\)/).length,
    ).toBeGreaterThan(0);
  });

  it("given the load fails > then shows the server message instead of an empty set a save would wipe", async () => {
    fetchMock.mockRejectedValue({ data: { message: "Session expired." } });

    render(<FloatingWidgetSetForm />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Session expired.");
    expect(screen.queryByRole("button", { name: /save widgets/i })).toBeNull();
    fetchMock.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("given an empty set > then says nothing shows and Save stays off until something changes", async () => {
    await renderLoaded();

    expect(
      screen.getByText(/no floating widget for this market/i),
    ).toBeTruthy();
    expect(saveButton()).toBeDisabled();
  });
});

describe("FloatingWidgetSetForm > the 3-widget cap", () => {
  it("adds at most 3 widgets", async () => {
    await renderLoaded();
    const add = screen.getByRole("button", { name: /add widget/i });

    fireEvent.click(add);
    fireEvent.click(add);
    fireEvent.click(add);

    expect(card(3)).toBeTruthy();
    expect(add).toBeDisabled();
    expect(add).toHaveTextContent(/max 3/i);
    fireEvent.click(add);
    expect(screen.queryByRole("group", { name: /^Widget 4/ })).toBeNull();
  });
});

describe("FloatingWidgetSetForm > save", () => {
  it("given a complete draft > then PUTs the exact contract input for the market and applies the confirmed set", async () => {
    uploadMock.mockResolvedValue(
      "https://media.gogocash.co/floating-widget/new.png",
    );
    saveMock.mockResolvedValue([admin({ widgetId: "srv-1" })]);
    await renderLoaded();

    fireEvent.click(screen.getByRole("button", { name: /add widget/i }));
    const widget = card(1);
    fireEvent.change(within(widget).getByLabelText(/^label/i), {
      target: { value: "Daily rewards" },
    });
    fireEvent.change(within(widget).getByLabelText(/^priority/i), {
      target: { value: "25" },
    });
    const staticFile = new File(["png"], "a.png", { type: "image/png" });
    fireEvent.change(within(widget).getByLabelText(/static image/i), {
      target: { files: [staticFile] },
    });
    await waitFor(() =>
      expect(uploadMock).toHaveBeenCalledWith(staticFile, "static"),
    );
    fireEvent.click(within(widget).getByRole("radio", { name: /pulse/i }));
    fireEvent.change(within(widget).getByLabelText(/^app page/i), {
      target: { value: "shop" },
    });
    fireEvent.change(within(widget).getByLabelText(/destination id/i), {
      target: { value: "6512ab" },
    });
    fireEvent.change(within(widget).getByLabelText(/starts at/i), {
      target: { value: "2026-10-01T09:00" },
    });
    fireEvent.change(within(widget).getByLabelText(/ends at/i), {
      target: { value: "2026-10-08T21:30" },
    });

    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock).toHaveBeenCalledWith("TH", [
      {
        enabled: true,
        priority: 25,
        label: "Daily rewards",
        imageStaticUrl: "https://media.gogocash.co/floating-widget/new.png",
        imageAnimatedUrl: null,
        motion: "pulse",
        link: { kind: "app", destination: "shop:6512ab" },
        startsAt: "2026-10-01T09:00:00+07:00",
        endsAt: "2026-10-08T21:30:00+07:00",
      },
    ]);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/saved 1 floating widget/i),
      ),
    );
    expect(within(card(1)).getByLabelText(/^label/i)).toHaveValue(
      "Shop Lazada",
    );
  });

  it("given an external link that is not https > then shows the problem and never sends the request", async () => {
    fetchMock.mockResolvedValue([admin()]);
    await renderLoaded();
    const widget = card(1);

    fireEvent.click(
      within(widget).getByRole("radio", { name: /external https link/i }),
    );
    fireEvent.change(within(widget).getByLabelText(/^https link/i), {
      target: { value: "http://promo.example.com" },
    });

    expect(
      within(widget).getByText(/must start with https:\/\//i),
    ).toBeTruthy();
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/^Widget 1: .*https/i),
      ),
    );
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("switching destination kind clears the other kind's value", async () => {
    fetchMock.mockResolvedValue([admin()]);
    await renderLoaded();
    const widget = card(1);

    fireEvent.click(
      within(widget).getByRole("radio", { name: /external https link/i }),
    );
    expect(within(widget).getByLabelText(/^https link/i)).toHaveValue("");
    fireEvent.click(
      within(widget).getByRole("radio", { name: /in-app page/i }),
    );
    expect(within(widget).getByLabelText(/^app page/i)).toHaveValue("");
  });

  it("given the server rejects the set > then shows its message verbatim and keeps the draft", async () => {
    fetchMock.mockResolvedValue([admin()]);
    saveMock.mockRejectedValue({
      data: { message: "imageStaticUrl must be on the media host" },
    });
    await renderLoaded();
    fireEvent.change(within(card(1)).getByLabelText(/^label/i), {
      target: { value: "Edited" },
    });

    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "imageStaticUrl must be on the media host",
      ),
    );
    expect(within(card(1)).getByLabelText(/^label/i)).toHaveValue("Edited");
  });

  it("removing every widget saves [] to clear the market", async () => {
    fetchMock.mockResolvedValue([admin()]);
    saveMock.mockResolvedValue([]);
    await renderLoaded();

    fireEvent.click(screen.getByRole("button", { name: /remove widget 1/i }));
    fireEvent.click(saveButton());

    await waitFor(() => expect(saveMock).toHaveBeenCalledWith("TH", []));
  });
});

describe("FloatingWidgetSetForm > uploads", () => {
  it("uploads the animated file as the animated variant and surfaces a refusal verbatim", async () => {
    fetchMock.mockResolvedValue([admin()]);
    uploadMock.mockRejectedValue(
      new Error(
        "The animated image is over 300 KB. Compress it, then try again.",
      ),
    );
    await renderLoaded();
    const gif = new File(["gif"], "a.gif", { type: "image/gif" });

    fireEvent.change(within(card(1)).getByLabelText(/animated image/i), {
      target: { files: [gif] },
    });

    await waitFor(() =>
      expect(uploadMock).toHaveBeenCalledWith(gif, "animated"),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The animated image is over 300 KB. Compress it, then try again.",
      ),
    );
  });
});

describe("FloatingWidgetSetForm > motion preview", () => {
  it("keeps appearance drafts independent and preserves them through save and upload failures", async () => {
    fetchMock.mockResolvedValue([
      admin(),
      admin({ widgetId: "fw_2", label: "Second" }),
    ]);
    saveMock.mockRejectedValue({
      data: { message: "This market is read only." },
    });
    uploadMock.mockRejectedValue({ data: { message: "PNG upload rejected." } });
    await renderLoaded();
    fireEvent.click(within(card(1)).getByRole("button", { name: "Dark" }));
    expect(saveButton()).toBeDisabled();
    fireEvent.change(within(card(1)).getByLabelText("Size"), {
      target: { value: "48" },
    });
    fireEvent.change(within(card(1)).getByLabelText("Shape"), {
      target: { value: "rounded-square" },
    });
    fireEvent.change(within(card(1)).getByLabelText("Starting corner"), {
      target: { value: "bottom-left" },
    });
    expect(
      within(card(1)).getByTestId("floating-widget-bubble-preview"),
    ).toHaveStyle({
      width: "48px",
      height: "48px",
      borderRadius: "12px",
      bottom: "16px",
      left: "16px",
    });
    expect(within(card(2)).getByLabelText("Size")).toHaveValue("64");
    expect(
      within(card(2)).getByTestId("engagement-phone-preview"),
    ).toHaveAttribute("data-theme", "light");
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("This market is read only."),
    );
    const file = new File(["png"], "a.png", { type: "image/png" });
    fireEvent.change(within(card(1)).getByLabelText(/static image/i), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("PNG upload rejected."),
    );
    expect(within(card(1)).getByLabelText("Size")).toHaveValue("48");
    expect(within(card(1)).getByLabelText("Shape")).toHaveValue(
      "rounded-square",
    );
    expect(
      within(card(1))
        .getByTestId("floating-widget-bubble-preview")
        .querySelector("img"),
    ).toHaveAttribute("src", "https://media.gogocash.co/floating-widget/a.png");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("previews size, shape and corner locally, reloads a saved appearance and resets it without changing id", async () => {
    let stored = admin();
    fetchMock.mockImplementation(async () => [stored]);
    saveMock.mockImplementation(async (_market, inputs) => {
      stored = { ...stored, ...inputs[0] };
      return [stored];
    });
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Size"), {
      target: { value: "80" },
    });
    fireEvent.change(screen.getByLabelText("Shape"), {
      target: { value: "artwork" },
    });
    fireEvent.change(screen.getByLabelText("Starting corner"), {
      target: { value: "top-left" },
    });
    const bubble = screen.getByTestId("floating-widget-bubble-preview");
    expect(bubble).toHaveStyle({
      width: "80px",
      height: "80px",
      borderRadius: "0px",
      top: "16px",
      left: "16px",
      background: "transparent",
    });
    expect(bubble.querySelector("img")).toHaveStyle({ objectFit: "contain" });
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.getByTestId("engagement-phone-preview")).toHaveAttribute(
      "data-theme",
      "dark",
    );
    expect(saveMock).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith("TH", [
        expect.objectContaining({
          widgetId: "fw_1",
          appearance: { size: 80, shape: "artwork", corner: "top-left" },
        }),
      ]),
    );
    await waitFor(() => expect(saveButton()).toBeDisabled());
    cleanup();
    await renderLoaded();
    expect(screen.getByLabelText("Size")).toHaveValue("80");
    expect(screen.getByLabelText("Shape")).toHaveValue("artwork");
    expect(screen.getByLabelText("Starting corner")).toHaveValue("top-left");
    fireEvent.click(screen.getByRole("button", { name: "Reset appearance" }));
    expect(screen.getByLabelText("Size")).toHaveValue("64");
    expect(screen.getByTestId("floating-widget-bubble-preview")).toHaveStyle({
      borderRadius: "32px",
      bottom: "16px",
      right: "16px",
    });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(saveMock).toHaveBeenLastCalledWith("TH", [
        expect.objectContaining({ widgetId: "fw_1", appearance: null }),
      ]),
    );
  });

  it("previews the chosen preset", async () => {
    fetchMock.mockResolvedValue([admin({ motion: "bob" })]);
    await renderLoaded();
    const widget = card(1);
    const preview = () =>
      within(widget).getByTestId("floating-widget-motion-preview");

    expect(preview()).toHaveAttribute("data-motion", "bob");
    fireEvent.click(within(widget).getByRole("radio", { name: /wiggle/i }));
    expect(preview()).toHaveAttribute("data-motion", "wiggle");
  });
});

describe("FloatingWidgetSetForm > permissions", () => {
  it("keeps country teams read-only while allowing a local preview theme toggle", async () => {
    canMutateGlobal = false;
    fetchMock.mockResolvedValue([
      admin({
        appearance: { size: 80, shape: "artwork", corner: "top-right" },
      }),
    ]);
    await renderLoaded();
    for (const label of ["Size", "Shape", "Starting corner"])
      expect(screen.getByLabelText(label)).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Reset appearance" }),
    ).toBeDisabled();
    expect(screen.getByTestId("floating-widget-bubble-preview")).toHaveStyle({
      top: "16px",
      right: "16px",
    });
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.getByTestId("engagement-phone-preview")).toHaveAttribute(
      "data-theme",
      "dark",
    );
    expect(saveButton()).toBeDisabled();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("without banner:manage > then the set is read-only", async () => {
    canManage = false;
    fetchMock.mockResolvedValue([admin()]);
    await renderLoaded();

    expect(within(card(1)).getByLabelText(/^label/i)).toBeDisabled();
    for (const label of ["Size", "Shape", "Starting corner"])
      expect(screen.getByLabelText(label)).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Reset appearance" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /add widget/i })).toBeDisabled();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText(/banner:manage/)).toBeTruthy();
  });
});
