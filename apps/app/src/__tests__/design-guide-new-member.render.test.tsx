import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * New member page, design A (owner picked 2026-10-09, canvas "สมาชิกใหม่ ·
 * หน้าแรกหลังสมัคร" NewMember1–2): photo with a + (none yet) or pencil (set)
 * badge and no text link, a username that saves itself, one row to the real
 * add-payout page, Start shopping and Skip. Every item is optional.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { NewMemberGuide } from "@mobile/screens/guide/newMember/NewMemberGuide";

type Props = Parameters<typeof NewMemberGuide>[0];

function renderPage(overrides: Partial<Props> = {}) {
  const props: Props = {
    avatarUrl: null,
    photoBusy: false,
    onPickPhoto: vi.fn(),
    savedUsername: "",
    onSaveUsername: vi.fn().mockResolvedValue(undefined),
    onAddPayout: vi.fn(),
    onStart: vi.fn(),
    ...overrides,
  };
  render(createElement(NewMemberGuide, props));
  return props;
}

function nameField() {
  return screen.getByRole("textbox", { name: "Username" });
}

describe("New member · design A", () => {
  it("page > given a new member > shows the drawn page with a + on the photo and no text link", () => {
    renderPage();

    expect(screen.getByText("Set up your profile")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add profile photo" }),
    ).toBeTruthy();
    expect(screen.getByTestId("new-member-photo-add")).toBeTruthy();
    expect(screen.queryByTestId("new-member-photo-edit")).toBeNull();
    expect(screen.queryByText("Change photo")).toBeNull();
    expect(
      screen.getByText("Friends you invite will see this name and photo"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Add a payout method/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start shopping" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Skip" })).toBeTruthy();
  });

  it("photo > given a saved photo > the badge is a pencil", () => {
    renderPage({ avatarUrl: "https://cdn.example.com/a.jpg" });

    expect(screen.getByRole("button", { name: "Change photo" })).toBeTruthy();
    expect(screen.getByTestId("new-member-photo-edit")).toBeTruthy();
    expect(screen.queryByTestId("new-member-photo-add")).toBeNull();
  });

  it("photo > given a tap > picks and saves a photo straight away", () => {
    const props = renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Add profile photo" }));

    expect(props.onPickPhoto).toHaveBeenCalledTimes(1);
  });

  it("username > given a new name and leaving the field > saves it once, trimmed", async () => {
    const props = renderPage();

    fireEvent.change(nameField(), { target: { value: " มะลิ " } });
    await act(async () => {
      fireEvent.blur(nameField());
    });
    await act(async () => {
      fireEvent.blur(nameField());
    });

    expect(props.onSaveUsername).toHaveBeenCalledTimes(1);
    expect(props.onSaveUsername).toHaveBeenCalledWith("มะลิ");
  });

  it("username > given a name under 3 letters > says so and saves nothing", async () => {
    const props = renderPage();

    fireEvent.change(nameField(), { target: { value: "ab" } });
    await act(async () => {
      fireEvent.blur(nameField());
    });

    expect(
      screen.getByText("Username must be at least 3 characters."),
    ).toBeTruthy();
    expect(props.onSaveUsername).not.toHaveBeenCalled();
  });

  it("payout row > given a typed name not saved yet > saves the name first, then opens the payout page", async () => {
    const order: string[] = [];
    const props = renderPage({
      onSaveUsername: vi.fn(async () => {
        order.push("save");
      }),
      onAddPayout: vi.fn(() => {
        order.push("payout");
      }),
    });

    fireEvent.change(nameField(), { target: { value: "มะลิ" } });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Add a payout method/ }),
      );
    });

    expect(order).toEqual(["save", "payout"]);
    expect(props.onAddPayout).toHaveBeenCalledTimes(1);
  });

  it("start > given nothing typed > goes straight on without saving", async () => {
    const props = renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start shopping" }));
    });

    expect(props.onSaveUsername).not.toHaveBeenCalled();
    expect(props.onStart).toHaveBeenCalledTimes(1);
  });

  it("skip > given a typed name > saves it, then leaves", async () => {
    const props = renderPage();

    fireEvent.change(nameField(), { target: { value: "มะลิ" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Skip" }));
    });

    expect(props.onSaveUsername).toHaveBeenCalledWith("มะลิ");
    expect(props.onStart).toHaveBeenCalledTimes(1);
  });

  it("start > given a too-short name > stays and says why", async () => {
    const props = renderPage();

    fireEvent.change(nameField(), { target: { value: "ab" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start shopping" }));
    });

    expect(props.onStart).not.toHaveBeenCalled();
    expect(
      screen.getByText("Username must be at least 3 characters."),
    ).toBeTruthy();
  });

  it("username > given the save fails > shows an error and stays", async () => {
    const props = renderPage({
      onSaveUsername: vi.fn().mockRejectedValue(new Error("offline")),
    });

    fireEvent.change(nameField(), { target: { value: "มะลิ" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start shopping" }));
    });

    expect(props.onStart).not.toHaveBeenCalled();
    expect(
      screen.getByText("Something went wrong. Please try again."),
    ).toBeTruthy();
  });
});
