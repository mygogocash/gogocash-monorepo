import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useProfileInfoEditDraft } from "@mobile/screens/guide/profileInfo/profileInfoEditDraft";

/*
 * D3 (the founder, 12 Dec 2026): "Above the layout switch, keep typing." The
 * open Personal Information edit the screen keeps above its desktop-line
 * switch: which card is open, and only the fields the member changed, so a
 * page that takes the edit over can never send a field the member did not
 * change. Switching cards keeps the other card's typing; a new account or a
 * sign-out starts with no open edit.
 */
const SAVED_INFO = { birthdate: "12-05-1994", gender: "female" as const, username: "Somchai Jaidee" };
const SAVED_ADDRESS = { address: "99 Rama 1 Road", city: "Pathum Wan", country: "Thailand", state: "Bangkok", zip: "10330" };

function renderDraft(account: string | null = "account-a") {
  return renderHook(({ scope }) => useProfileInfoEditDraft(scope), { initialProps: { scope: account } });
}

describe("useProfileInfoEditDraft (D3)", () => {
  it("open > given no open edit > the card opens with nothing typed", () => {
    const { result } = renderDraft();
    expect(result.current.draft).toBeNull();
    act(() => result.current.open("info"));
    expect(result.current.draft).toEqual({ card: "info", changes: {} });
  });

  it("change > given a new name > only the name is held, not the untouched birthday and gender", () => {
    const { result } = renderDraft();
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { username: "Somchai J." }));
    expect(result.current.draft).toEqual({ card: "info", changes: { username: "Somchai J." } });
  });

  it("change > given a field typed back to its saved value > it leaves the draft", () => {
    const { result } = renderDraft();
    act(() => result.current.open("address"));
    act(() => result.current.change("address", SAVED_ADDRESS, { address: "1 New Road" }));
    act(() => result.current.change("address", SAVED_ADDRESS, { address: "99 Rama 1 Road" }));
    expect(result.current.draft).toEqual({ card: "address", changes: {} });
  });

  it("change > given two changes in one press (a postcode and the province it fills) > both are held", () => {
    const { result } = renderDraft();
    act(() => result.current.open("address"));
    act(() => {
      result.current.change("address", SAVED_ADDRESS, { zip: "50000" });
      result.current.change("address", SAVED_ADDRESS, { city: "Mueang Chiang Mai", state: "Chiang Mai" });
    });
    expect(result.current.draft?.changes).toEqual({ city: "Mueang Chiang Mai", state: "Chiang Mai", zip: "50000" });
  });

  it("change > given no open edit (a postcode list arriving after Cancel) > nothing is held", () => {
    const { result } = renderDraft();
    act(() => result.current.change("address", SAVED_ADDRESS, { city: "Pathum Wan", state: "Bangkok", zip: "10330" }));
    expect(result.current.draft).toBeNull();
  });

  it("open > given typing in My info and Address opened instead > the name stays for when My info opens again", () => {
    const { result } = renderDraft();
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { username: "Somchai J." }));
    act(() => result.current.open("address"));
    expect(result.current.draft).toEqual({ card: "address", changes: { username: "Somchai J." } });
    act(() => result.current.open("info"));
    expect(result.current.draft).toEqual({ card: "info", changes: { username: "Somchai J." } });
  });

  it("settle > given the open card saved or cancelled, and nothing typed in the other > the edit ends", () => {
    const { result } = renderDraft();
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { gender: "male" }));
    act(() => result.current.settle("info"));
    expect(result.current.draft).toBeNull();
  });

  it("settle > given typing still in the other card > that card opens with it", () => {
    const { result } = renderDraft();
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { username: "Somchai J." }));
    act(() => result.current.open("address"));
    act(() => result.current.change("address", SAVED_ADDRESS, { address: "1 New Road" }));
    act(() => result.current.settle("address"));
    expect(result.current.draft).toEqual({ card: "info", changes: { username: "Somchai J." } });
  });

  it("settle > given a save that lands after the member opened the other card > that card stays open and only the saved card's typing goes", () => {
    const { result } = renderDraft();
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { username: "Somchai J." }));
    act(() => result.current.open("address"));
    act(() => result.current.change("address", SAVED_ADDRESS, { address: "1 New Road" }));
    act(() => result.current.settle("info"));
    expect(result.current.draft).toEqual({ card: "address", changes: { address: "1 New Road" } });
  });

  it("account > given a switch to another account > the open edit goes, and does not come back for the first", () => {
    const { rerender, result } = renderDraft("account-a");
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { username: "Somchai J." }));
    rerender({ scope: "account-b" });
    expect(result.current.draft).toBeNull();
    rerender({ scope: "account-a" });
    expect(result.current.draft).toBeNull();
  });

  it("account > given a sign-out > the open edit goes", () => {
    const { rerender, result } = renderDraft("account-a");
    act(() => result.current.open("address"));
    act(() => result.current.change("address", SAVED_ADDRESS, { address: "1 New Road" }));
    rerender({ scope: null });
    expect(result.current.draft).toBeNull();
  });

  it("account > given the same account (a refreshed token) > the open edit stays", () => {
    const { rerender, result } = renderDraft("account-a");
    act(() => result.current.open("info"));
    act(() => result.current.change("info", SAVED_INFO, { username: "Somchai J." }));
    rerender({ scope: "account-a" });
    expect(result.current.draft).toEqual({ card: "info", changes: { username: "Somchai J." } });
  });
});
