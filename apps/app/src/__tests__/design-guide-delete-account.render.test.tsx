import { createElement, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { DeleteAccountGuide, type DeleteAccountGuideProps } from "@mobile/screens/guide/settings/DeleteAccountGuide";

/*
 * Delete account steps (SetDel1–5, owner 2026-10-17, typed DELETE kept): what
 * will happen, download first, type DELETE, then the red button; GoGoPass
 * members see one more box.
 */
type Overrides = Partial<Omit<DeleteAccountGuideProps, "text" | "onText">>;

function Harness(overrides: Overrides) {
  const [text, setText] = useState("");
  return createElement(DeleteAccountGuide, {
    onBack: vi.fn(),
    onCancel: vi.fn(),
    onDelete: vi.fn(),
    onDownload: vi.fn(),
    onText: setText,
    pass: null,
    pending: false,
    text,
    ...overrides,
  });
}

const typeWord = (word: string) => fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: word } });
const deleteButton = () => screen.getByRole("button", { name: "Delete account permanently" });

describe("Delete account steps", () => {
  it("facts > given the page > says what will happen, as drawn", () => {
    render(createElement(Harness, {}));
    expect(screen.getByRole("heading", { name: "Delete account" })).toBeTruthy();
    expect(screen.getByText("Permanently deleted in 30 days")).toBeTruthy();
    expect(screen.getByText("You can change your mind before then")).toBeTruthy();
    expect(screen.getByText("You'll be signed out right away")).toBeTruthy();
    expect(screen.getByText("Some data must be kept by law")).toBeTruthy();
    expect(screen.getByText("Such as tax and fraud prevention")).toBeTruthy();
  });

  it("button > given nothing typed > it is not ready and a tap does nothing", () => {
    const onDelete = vi.fn();
    render(createElement(Harness, { onDelete }));
    expect(deleteButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(deleteButton());
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("button > given delete in small letters > it stays not ready", () => {
    render(createElement(Harness, {}));
    typeWord("delete");
    expect(deleteButton().getAttribute("aria-disabled")).toBe("true");
  });

  it("button > given DELETE typed > it is ready and a tap deletes", () => {
    const onDelete = vi.fn();
    render(createElement(Harness, { onDelete }));
    typeWord("DELETE");
    expect(deleteButton().getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(deleteButton());
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("working > given the request running > shows Deleting… and cannot be tapped again", () => {
    render(createElement(Harness, { pending: true }));
    expect(screen.getByText("Deleting…")).toBeTruthy();
    expect(deleteButton().getAttribute("aria-disabled")).toBe("true");
  });

  it("ways out > given Cancel, Back or Download my data first > each does its own thing", () => {
    const onBack = vi.fn();
    const onCancel = vi.fn();
    const onDownload = vi.fn();
    render(createElement(Harness, { onBack, onCancel, onDownload }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Download my data first" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it("GoGoPass > given no membership > no extra box", () => {
    render(createElement(Harness, {}));
    expect(screen.queryByText("Deleting your account doesn't cancel GoGoPass")).toBeNull();
  });

  it("GoGoPass > given a member with GoGoPass > the box shows and Manage membership opens it", () => {
    const onManage = vi.fn();
    render(createElement(Harness, { pass: { elsewhere: false, onManage } }));
    expect(screen.getByText("Deleting your account doesn't cancel GoGoPass")).toBeTruthy();
    expect(screen.getByText("Cancel your membership first, or you'll still be charged")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Manage membership" }));
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("GoGoPass > given a membership bought on another platform > says to manage it there", () => {
    render(createElement(Harness, { pass: { elsewhere: true, onManage: null } }));
    expect(screen.getByText("You're already subscribed on another platform. Manage it there.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Manage membership" })).toBeNull();
  });
});
