import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * With EXPO_PUBLIC_ENABLE_HOME_WIDGETS off, the bridge must not mount the
 * writer at all: the writer keeps the wallet queries (balance, full history)
 * mounted for the whole session, and with no way to tell whether a widget is
 * placed, every signed-in member would pay those requests at start.
 */

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "android" } };
});

const walletMetrics = vi.fn(() => null);
const accountResource = vi.fn(() => ({ data: undefined, source: "backend" }));

vi.mock("@mobile/screens/guide/guideWalletMetrics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/screens/guide/guideWalletMetrics")>();
  return { ...actual, useGuideWalletMetrics: () => walletMetrics() };
});

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return { ...actual, useCustomerAccountResource: () => accountResource() };
});

const { render } = await vi.importActual<typeof import("@testing-library/react")>(
  "@testing-library/react",
);
const { HomeWidgetBridge } = await import("@mobile/widgets/HomeWidgetBridge");

afterEach(() => {
  vi.unstubAllEnvs();
  walletMetrics.mockClear();
  accountResource.mockClear();
});

describe("HomeWidgetBridge behind EXPO_PUBLIC_ENABLE_HOME_WIDGETS", () => {
  it("given an Android build with the flag unset > then nothing mounts and no wallet query starts", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_HOME_WIDGETS", "");
    const { container } = render(<HomeWidgetBridge />);

    expect(container.innerHTML).toBe("");
    expect(walletMetrics).not.toHaveBeenCalled();
    expect(accountResource).not.toHaveBeenCalled();
  });

  it('given an Android build with the flag "0" > then nothing mounts and no wallet query starts', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_HOME_WIDGETS", "0");
    render(<HomeWidgetBridge />);

    expect(walletMetrics).not.toHaveBeenCalled();
    expect(accountResource).not.toHaveBeenCalled();
  });
});
