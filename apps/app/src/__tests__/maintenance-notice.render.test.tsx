import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ locale: "en" as "en" | "th" | "vi" }));

// The render harness stubs useCopy to English only. Here the REAL catalogue
// lookup runs, so the three languages are proven end to end.
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await import("@mobile/i18n/messages");
  return {
    useCopy:
      () => (english: string, values?: Record<string, string | number>) =>
        translateCopy(english, mocks.locale, values),
    useActiveLocale: () => mocks.locale,
  };
});

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import {
  MaintenanceNotice,
  MAINTENANCE_REOPEN_QUIET_MS,
} from "@mobile/maintenance/MaintenanceNotice";
import {
  signalMaintenanceWritesPaused,
  signalMaintenanceWritesResumed,
} from "@mobile/maintenance/maintenanceWrites";

const EN =
  "GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.";
const TH =
  "GoGoCash กำลังย้ายไปใช้ระบบที่เร็วขึ้น คุณยังเลือกดูได้ตามปกติ แต่การบันทึกการเปลี่ยนแปลงและการเข้าสู่ระบบจะหยุดชั่วคราว โปรดลองใหม่อีกครั้งในอีกสักครู่";
const VI =
  "GoGoCash đang chuyển sang một hệ thống nhanh hơn. Bạn vẫn có thể xem nội dung như bình thường. Việc lưu thay đổi và đăng nhập sẽ tạm dừng trong thời gian ngắn. Vui lòng thử lại sau.";

function mount(onReadTap = vi.fn()) {
  return render(
    createElement(
      "div",
      null,
      createElement(
        "button",
        { onClick: onReadTap, type: "button" },
        "Browse shops",
      ),
      createElement(MaintenanceNotice),
    ),
  );
}

const alerts = () => screen.queryAllByRole("alert");

describe("MaintenanceNotice", () => {
  beforeEach(() => {
    mocks.locale = "en";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-11-20T10:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("given no signal from the server > shows nothing", () => {
    mount();
    expect(alerts()).toHaveLength(0);
    expect(screen.queryByText(EN)).toBeNull();
  });

  it.each([
    ["en", EN],
    ["th", TH],
    ["vi", VI],
  ] as const)(
    "given the code and language %s > shows the approved text",
    (locale, text) => {
      mocks.locale = locale;
      mount();
      act(() => signalMaintenanceWritesPaused(60));
      expect(screen.getByText(text)).toBeTruthy();
      expect(alerts()).toHaveLength(1);
    },
  );

  it("shows no status code or error code to the member", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    const text = alerts()[0]?.textContent ?? "";
    expect(text).not.toMatch(/503|MAINTENANCE|HTTP/);
  });

  it("has an alert role and a dismiss button named in the member's language", () => {
    mocks.locale = "th";
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    const button = screen.getByRole("button", { name: "ปิด" });
    expect(alerts()[0]?.contains(button)).toBe(true);
  });

  it("given a burst of refused writes > shows one notice, not a stack", () => {
    mount();
    act(() => {
      for (let i = 0; i < 12; i += 1) signalMaintenanceWritesPaused(60);
    });
    expect(alerts()).toHaveLength(1);
    expect(screen.getAllByText(EN)).toHaveLength(1);
  });

  it("while it shows > reads stay usable: the page behind it still takes taps", () => {
    const onReadTap = vi.fn();
    mount(onReadTap);
    act(() => signalMaintenanceWritesPaused(60));
    expect(alerts()).toHaveLength(1);
    fireEvent.click(screen.getByText("Browse shops"));
    expect(onReadTap).toHaveBeenCalledTimes(1);
    // The notice never wraps or replaces the page.
    expect(screen.getByText("Browse shops")).toBeTruthy();
  });

  it("dismiss hides it, and a later refused write shows it again", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(alerts()).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(MAINTENANCE_REOPEN_QUIET_MS + 1);
    });
    act(() => signalMaintenanceWritesPaused(60));
    expect(alerts()).toHaveLength(1);
  });

  it("given refusals already in flight when the member dismisses > they do not pop it straight back", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    act(() => {
      vi.advanceTimersByTime(MAINTENANCE_REOPEN_QUIET_MS - 100);
      signalMaintenanceWritesPaused(60);
      signalMaintenanceWritesPaused(60);
    });
    expect(alerts()).toHaveLength(0);
  });

  it("clears when a later write succeeds", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    act(() => signalMaintenanceWritesResumed());
    expect(alerts()).toHaveLength(0);
  });

  it("a write that succeeds also lets a dismissed notice show at once on the next refusal", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    act(() => signalMaintenanceWritesResumed());
    act(() => signalMaintenanceWritesPaused(60));
    expect(alerts()).toHaveLength(1);
  });

  it("clears by itself once the server's Retry-After has passed", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(30));
    act(() => {
      vi.advanceTimersByTime(29_000);
    });
    expect(alerts()).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1_500);
    });
    expect(alerts()).toHaveLength(0);
  });

  it("a fresh refusal while it shows pushes the clear time out, without a second notice", () => {
    mount();
    act(() => signalMaintenanceWritesPaused(60));
    act(() => {
      vi.advanceTimersByTime(50_000);
      signalMaintenanceWritesPaused(60);
    });
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(alerts()).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(41_000);
    });
    expect(alerts()).toHaveLength(0);
  });

  it("on web, Escape dismisses it and puts focus back where the member was", () => {
    mount();
    const page = screen.getByText("Browse shops");
    page.focus();
    act(() => signalMaintenanceWritesPaused(60));
    const button = screen.getByRole("button", { name: "Dismiss" });
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(alerts()).toHaveLength(0);
    expect(document.activeElement).toBe(page);
  });

  it("does not take focus when it appears (it must not interrupt typing)", () => {
    mount();
    const page = screen.getByText("Browse shops");
    page.focus();
    act(() => signalMaintenanceWritesPaused(60));
    expect(document.activeElement).toBe(page);
  });

  it("leaves no timer or listener behind when it unmounts", () => {
    const view = mount();
    act(() => signalMaintenanceWritesPaused(60));
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(() => signalMaintenanceWritesPaused(60)).not.toThrow();
  });

  describe("end to end through the real client", () => {
    function clientFor(status: number, body: unknown) {
      return createMobileApiClient({
        baseUrl: "https://api.test",
        fetchImpl: (async () =>
          ({
            ok: false,
            status,
            headers: new Headers({ "Retry-After": "60" }),
            text: async () =>
              typeof body === "string" ? body : JSON.stringify(body),
          }) as Response) as unknown as typeof fetch,
        sessionStore: {
          clearSession: vi.fn(),
          getSession: vi.fn(async () => ({ access_token: "t" })),
          setSession: vi.fn(),
        },
      });
    }

    it("given a 503 with the code from a write > the member sees the notice", async () => {
      mount();
      await act(async () => {
        await clientFor(503, {
          statusCode: 503,
          code: "MAINTENANCE_WRITES_PAUSED",
          message: "x",
        })
          .post("/point/claim", {})
          .catch((error: unknown) => {
            expect(error).toBeInstanceOf(ApiError);
          });
      });
      expect(screen.getByText(EN)).toBeTruthy();
    });

    it.each([
      ["no body", ""],
      ["another code", { code: "SOMETHING_ELSE" }],
      ["an HTML page", "<html>Service Unavailable</html>"],
    ])("given any other 503 (%s) > nothing shows", async (_label, body) => {
      mount();
      await act(async () => {
        await clientFor(503, body)
          .post("/point/claim", {})
          .catch(() => undefined);
      });
      expect(alerts()).toHaveLength(0);
    });
  });
});
