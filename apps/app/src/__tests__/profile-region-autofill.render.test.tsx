import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// #6058: the moment each dropdown pick plays (pinned at the end of the file).
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import {
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";

const session = {
  _id: "user-1",
  access_token: "token",
  email: "member@example.test",
  username: "Member",
} as unknown as MobileSession;

function renderPanel(profileData?: Record<string, unknown>) {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(ProfileInfoPanel, {
        profileResource: profileData
          ? {
              data: profileData,
              requestIdentity: resolveMobileSessionIdentity(session) ?? undefined,
              status: "ready" as const,
            }
          : undefined,
        session,
      }),
    ),
  );
}

function enterEditMode() {
  const edit = screen.getByText("Edit");
  fireEvent.click(edit);
}

async function selectCountry(country = "Thailand") {
  fireEvent.click(screen.getByLabelText("Country"));
  fireEvent.click(await screen.findByText(country));
  await waitFor(() => {
    expect(screen.getByLabelText("Country").textContent).toContain(country);
  });
}

function typeZip(value: string) {
  const zip = screen.getByPlaceholderText("Zip Code");
  fireEvent.change(zip, { target: { value } });
  return zip;
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
});

/**
 * Country & region rework. Before this, country/state/city had no setters at
 * all — they were permanently empty, unpickable and unsaved. Zip now drives
 * province ("State") and district ("City") for Thailand.
 */
describe("Country & region — zip drives State and City", () => {
  it("given a Thai zip with one district > then State and City fill in", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("50000");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain(
        "Chiang Mai",
      );
    });
    expect(screen.getByLabelText("City").textContent).toContain(
      "Mueang Chiang Mai",
    );
  });

  it("given a zip covering several districts > then State fills but City waits for a choice", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("10120");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain("Bangkok");
    });
    // Bangkok 10120 covers Yannawa / Sathon / Bang Kho Laem — picking one for
    // the customer would put a wrong district on a legal address.
    expect(screen.getByLabelText("City").textContent).toContain("City");
  });

  it("given a zip spanning two provinces > then neither is guessed", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("83000");

    // 83000 = Mueang Phuket (Phuket) + Ko Yao (Phangnga).
    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain("State");
    });
    expect(screen.getByLabelText("City").textContent).toContain("City");
  });

  it("clears a previous region when the next postcode spans two provinces", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("50000");
    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain(
        "Chiang Mai",
      );
    });

    typeZip("83000");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toBe("State");
      expect(screen.getByLabelText("City").textContent).toBe("City");
    });
  });

  it("clears a previous region when the next postcode is unknown", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("50000");
    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain(
        "Chiang Mai",
      );
    });

    typeZip("99999");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toBe("State");
      expect(screen.getByLabelText("City").textContent).toBe("City");
    });
  });

  it("given an unknown zip > then nothing is filled in", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("99999");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain("State");
    });
  });

  it("City can still be re-selected after autofill", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("10120");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain("Bangkok");
    });

    fireEvent.click(screen.getByLabelText("City"));
    fireEvent.click(await screen.findByText("Sathon"));

    await waitFor(() => {
      expect(screen.getByLabelText("City").textContent).toContain("Sathon");
    });
  });

  it("the City list offers only districts served by the entered zip", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("10120");
    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain("Bangkok");
    });

    fireEvent.click(screen.getByLabelText("City"));

    expect(await screen.findByText("Sathon")).toBeTruthy();
    // Phra Nakhon is Bangkok but belongs to 10200, not 10120.
    expect(screen.queryByText("Phra Nakhon")).toBeNull();
  });

  it("a cross-province postcode filters City choices to the selected State", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
    typeZip("83000");

    fireEvent.click(screen.getByLabelText("State"));
    fireEvent.click(await screen.findByText("Phuket"));
    fireEvent.click(screen.getByLabelText("City"));

    expect(await screen.findByText("Mueang Phuket")).toBeTruthy();
    expect(screen.queryByText("Ko Yao")).toBeNull();
  });

  it("Cancel restores a manually selected district for an ambiguous postcode", async () => {
    renderPanel({
      _id: "user-1",
      city: "Mueang Phuket",
      country: "TH",
      provider: "phone",
      state: "Phuket",
      username: "Member",
      zip: "83000",
    });

    expect(await screen.findByText("Mueang Phuket")).toBeTruthy();
    enterEditMode();
    fireEvent.click(screen.getByLabelText("State"));
    fireEvent.click(await screen.findByText("Phangnga"));
    fireEvent.click(screen.getByLabelText("City"));
    fireEvent.click(await screen.findByText("Ko Yao"));
    fireEvent.click(screen.getByText("Cancel"));

    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    expect(screen.getByText("Mueang Phuket")).toBeTruthy();
    expect(screen.queryByText("Ko Yao")).toBeNull();
  });

  it("does not derive a Thai region after another country is selected", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry("Singapore");
    typeZip("50000");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toBe("State");
      expect(screen.getByLabelText("City").textContent).toBe("City");
    });
  });

  it("Country is selectable", async () => {
    renderPanel();
    enterEditMode();
    await selectCountry();
  });
});

/*
 * #6058 task 4: country, state and city share one dropdown. Choosing a
 * different option ticks `segmentChange`; choosing the one already chosen, or
 * opening the list, is silent.
 */
describe("Country & region: the dropdown ticks segmentChange", () => {
  it("given a country picked, picked again, then another > then only the real changes tick", async () => {
    playHaptic.mockClear();
    renderPanel();
    enterEditMode();

    fireEvent.click(screen.getByLabelText("Country"));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByText("Thailand"));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    // The same country again: nothing changes, so nothing is felt. The box now
    // shows "Thailand" as well as the list, so take the list's option (the later one).
    fireEvent.click(screen.getByLabelText("Country"));
    const thailands = await screen.findAllByText("Thailand");
    expect(thailands.length).toBeGreaterThan(1);
    fireEvent.click(thailands[thailands.length - 1] as HTMLElement);
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });
});
