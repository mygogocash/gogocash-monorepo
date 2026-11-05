// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import toast from "react-hot-toast";

import type { AppOpenPopup } from "@gogocash/contracts";
import {
  fetchAdminAppOpenPopups,
  saveAdminAppOpenPopups,
  uploadAppOpenPopupMedia,
} from "@/lib/appOpenPopupApi";
import AppOpenPopupSettingsForm from "./AppOpenPopupSettingsForm";

vi.mock("@/lib/appOpenPopupApi", () => ({
  ADMIN_APP_OPEN_POPUPS_PATH: "/admin/app-open-popups",
  ADMIN_APP_OPEN_POPUP_MEDIA_PATH: "/admin/app-open-popups/media",
  APP_OPEN_POPUP_MEDIA_FIELD: "file",
  fetchAdminAppOpenPopups: vi.fn(),
  saveAdminAppOpenPopups: vi.fn(),
  uploadAppOpenPopupMedia: vi.fn(),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/banner/modal-popups",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: true,
    countrySet: "all",
    ready: true,
    role: "editor",
    rolesLoaded: true,
  }),
}));

const fetchMock = vi.mocked(fetchAdminAppOpenPopups);
const saveMock = vi.mocked(saveAdminAppOpenPopups);
const uploadMock = vi.mocked(uploadAppOpenPopupMedia);

function popup(patch: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "srv-1",
    order: 1,
    imageDesktop: "",
    imageMobile: "",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
    ...patch,
  };
}

/** Deferred promise so a test can assert the in-flight UI before resolving. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const desktopInput = () =>
  document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];

// The file inputs render only once the load resolves, so waiting for the fetch
// call alone races that render under load ("please provide a DOM element").
const loadedDesktopInput = async () => {
  await waitFor(() => expect(desktopInput()).toBeDefined());
  return desktopInput();
};

const saveButton = () =>
  screen.getByRole("button", { name: /save configuration/i });

beforeEach(() => {
  fetchMock.mockReset();
  saveMock.mockReset();
  uploadMock.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  fetchMock.mockResolvedValue([]);
  saveMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe("AppOpenPopupSettingsForm > load", () => {
  it("given the admin set endpoint returns popups > then hydrates the form from the server, not localStorage", async () => {
    fetchMock.mockResolvedValue([
      popup({ id: "srv-1", order: 1, link: "https://app.gogocash.co/quest" }),
    ]);

    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        (document.querySelector('input[type="url"]') as HTMLInputElement).value,
      ).toBe("https://app.gogocash.co/quest"),
    );
    expect(localStorage.getItem("gogocash_app_open_popup")).toBeNull();
  });

  it("given the load fails > then shows the server error instead of a blank happy form", async () => {
    fetchMock.mockRejectedValue({ data: { message: "Session expired." } });

    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() =>
      expect(screen.getByText(/session expired/i)).toBeInTheDocument(),
    );
  });
});

describe("AppOpenPopupSettingsForm > artwork upload", () => {
  it("given the artwork fields render > then tells the operator to keep the close-button corner clear, and points both file inputs at that guidance", async () => {
    fetchMock.mockResolvedValue([popup()]);

    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const guidance = await screen.findByText(/top-right corner/i);
    expect(guidance.textContent).toMatch(/1080/);

    for (const label of [/image \(desktop\)/i, /image \(mobile\)/i]) {
      const input = screen.getByLabelText(label);
      expect(input.getAttribute("aria-describedby")).toBe(guidance.id);
    }
    expect(guidance.id).not.toBe("");
  });

  it("given a picked desktop image > then uploads it and sends the returned URL in the PUT payload", async () => {
    fetchMock.mockResolvedValue([popup()]);
    uploadMock.mockResolvedValue("https://cdn.example.com/popup/hero.png");
    saveMock.mockResolvedValue([
      popup({ imageDesktop: "https://cdn.example.com/popup/hero.png" }),
    ]);
    const file = new File(["art"], "hero.png", { type: "image/png" });

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(await loadedDesktopInput(), { target: { files: [file] } });

    await waitFor(() => expect(uploadMock).toHaveBeenCalledWith(file));
    await waitFor(() => expect(saveButton()).toBeEnabled());

    fireEvent.click(saveButton());

    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    const [sent] = saveMock.mock.calls[0] ?? [];
    expect(sent?.[0]?.imageDesktop).toBe(
      "https://cdn.example.com/popup/hero.png",
    );
    // The File object itself must never reach the payload — that is the bug.
    expect(sent?.[0]?.imageDesktop).not.toBeInstanceOf(File);
  });

  it("given an upload in flight > then shows progress and blocks save until it settles", async () => {
    fetchMock.mockResolvedValue([popup()]);
    const pending = deferred<string>();
    uploadMock.mockReturnValue(pending.promise);
    const file = new File(["art"], "hero.png", { type: "image/png" });

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(await loadedDesktopInput(), { target: { files: [file] } });

    await waitFor(() =>
      expect(screen.getByText(/uploading/i)).toBeInTheDocument(),
    );
    expect(saveButton()).toBeDisabled();

    pending.resolve("https://cdn.example.com/popup/hero.png");

    await waitFor(() =>
      expect(screen.queryByText(/uploading/i)).not.toBeInTheDocument(),
    );
  });

  it("given the upload fails > then surfaces the server error and stores no image", async () => {
    fetchMock.mockResolvedValue([popup()]);
    uploadMock.mockRejectedValue({
      data: { message: "Unsupported image format" },
    });
    const file = new File(["art"], "hero.gif", { type: "image/gif" });

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(await loadedDesktopInput(), { target: { files: [file] } });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("Unsupported image format"),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("AppOpenPopupSettingsForm > save", () => {
  it("given enabled without artwork > then blocks Save and does not call the API", async () => {
    fetchMock.mockResolvedValue([popup({ enabled: true })]);

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(document.querySelector('input[type="url"]')!, {
      target: { value: "https://a.co" },
    });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/upload desktop or mobile artwork/i),
      ),
    );
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("given the server confirms the write > then toasts success once", async () => {
    fetchMock.mockResolvedValue([
      popup({
        imageDesktop: "https://cdn.example.com/a.webp",
        imageMobile: "https://cdn.example.com/b.webp",
      }),
    ]);
    saveMock.mockResolvedValue([
      popup({
        link: "https://a.co",
        imageDesktop: "https://cdn.example.com/a.webp",
        imageMobile: "https://cdn.example.com/b.webp",
      }),
    ]);

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(document.querySelector('input[type="url"]')!, {
      target: { value: "https://a.co" },
    });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });

  it("given the server rejects the write > then shows the real error and NO success toast", async () => {
    fetchMock.mockResolvedValue([
      popup({
        imageDesktop: "https://cdn.example.com/a.webp",
        imageMobile: "https://cdn.example.com/b.webp",
      }),
    ]);
    saveMock.mockRejectedValue({
      data: { message: "endDate must not precede startDate" },
    });

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(document.querySelector('input[type="url"]')!, {
      target: { value: "https://a.co" },
    });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("endDate must not precede startDate"),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the max-3 cap in the UI", async () => {
    fetchMock.mockResolvedValue([
      popup({ id: "a", order: 1 }),
      popup({ id: "b", order: 2 }),
      popup({ id: "c", order: 3 }),
    ]);

    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /add popup/i })).toBeDisabled(),
    );
  });
});

// #5117: a web-only "download the app" popup showed inside the iOS app and App
// Review rejected the build. The operator now picks where each popup shows.
describe("AppOpenPopupSettingsForm > platforms (#5117)", () => {
  // A switched-off draft needs no artwork, so these tests load no images.
  const ART = { enabled: false };
  const box = (name: string) => screen.getByRole("checkbox", { name });

  async function editLinkAndSave() {
    fireEvent.change(document.querySelector('input[type="url"]')!, {
      target: { value: "https://a.co" },
    });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());
  }

  it("given a web-only popup from the server > then only Web is ticked, and Save sends web only", async () => {
    fetchMock.mockResolvedValue([popup({ ...ART, platforms: ["web"] })]);

    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() => expect(box("Web")).toBeChecked());
    expect(box("iOS")).not.toBeChecked();
    expect(box("Android")).not.toBeChecked();

    await editLinkAndSave();
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][0][0].platforms).toEqual(["web"]);
  });

  it("given a popup saved before platforms existed > then every platform is ticked", async () => {
    const legacy = popup(ART) as Partial<AppOpenPopup>;
    delete legacy.platforms;
    fetchMock.mockResolvedValue([legacy as AppOpenPopup]);

    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() => expect(box("Web")).toBeChecked());
    expect(box("iOS")).toBeChecked();
    expect(box("Android")).toBeChecked();
  });

  it("given a new popup > then it starts on every platform", async () => {
    render(<AppOpenPopupSettingsForm isActive />);

    await waitFor(() => expect(box("Web")).toBeChecked());
    expect(box("iOS")).toBeChecked();
    expect(box("Android")).toBeChecked();
  });

  it("given the operator unticks iOS and Android > then Save sends web only", async () => {
    fetchMock.mockResolvedValue([popup(ART)]);

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(box("iOS")).toBeChecked());

    fireEvent.click(box("iOS"));
    fireEvent.click(box("Android"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][0][0].platforms).toEqual(["web"]);
  });

  it("given every platform unticked > then blocks Save with a reason and does not call the API", async () => {
    fetchMock.mockResolvedValue([popup(ART)]);

    render(<AppOpenPopupSettingsForm isActive />);
    await waitFor(() => expect(box("Web")).toBeChecked());

    fireEvent.click(box("Web"));
    fireEvent.click(box("iOS"));
    fireEvent.click(box("Android"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/Popup 1: choose at least one platform/),
      ),
    );
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("warns that older app versions show every popup, so store campaigns stay off until they are retired", async () => {
    render(<AppOpenPopupSettingsForm isActive />);

    const hint = await screen.findByText(
      /App versions released before this setting ignore it and show every popup/,
    );
    expect(hint.textContent).toMatch(
      /keep App Store, Google Play and download-the-app popups switched off until those versions are retired/,
    );
    // Ticking Web only is not enough while those versions are in use.
    expect(screen.queryByText(/tick Web only/i)).toBeNull();
  });
});
