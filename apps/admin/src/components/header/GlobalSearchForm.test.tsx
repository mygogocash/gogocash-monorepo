// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import {
  readLinkedSearch,
  readMemberListSearch,
} from "@/lib/linkedSearchHandoff";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GlobalSearchForm } from "./GlobalSearchForm";

afterEach(cleanup);

describe("GlobalSearchForm", () => {
  it("given a MyCashback wallet hit > then shows that email instead of an empty state", () => {
    render(
      <GlobalSearchForm
        variant="desktop"
        inputRef={createRef<HTMLInputElement>()}
        searchQuery="mcb.member@example.com"
        onSearchQueryChange={vi.fn()}
        previewOpen={true}
        onPreviewOpenChange={vi.fn()}
        searchLoading={false}
        previewResults={{
          users: [],
          mycashbackUsers: [
            {
              _id: "652a3ed1d92d82000b8b5035",
              email: "mcb.member@example.com",
              firstName: "C",
              lastName: "P",
            },
          ],
          offers: [],
          withdraws: [],
          universal: null,
        }}
        onSubmit={vi.fn()}
      />,
    );

    expect(
      screen.queryByText('No results for "mcb.member@example.com"'),
    ).not.toBeInTheDocument();
    expect(screen.getByText("MyCashback")).toBeInTheDocument();
    expect(screen.getByText("mcb.member@example.com")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /mcb.member@example.com/i }),
    ).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/users\/mycashback\?ref=[0-9a-f]{16}$/),
    );
  });

  it("given a MyCashback wallet hit for a typed email > then the link keeps the email out of the address (#5862 P-L4)", () => {
    render(
      <GlobalSearchForm
        variant="desktop"
        inputRef={createRef<HTMLInputElement>()}
        searchQuery=" nok.s@example.com "
        onSearchQueryChange={vi.fn()}
        previewOpen={true}
        onPreviewOpenChange={vi.fn()}
        searchLoading={false}
        previewResults={{
          users: [],
          mycashbackUsers: [
            {
              _id: "652a3ed1d92d82000b8b5035",
              email: "nok.s@example.com",
              firstName: "Nok",
              lastName: "S",
            },
          ],
          offers: [],
          withdraws: [],
          universal: null,
        }}
        onSubmit={vi.fn()}
      />,
    );

    const href =
      screen
        .getByRole("link", { name: /nok\.s@example\.com/ })
        .getAttribute("href") ?? "";
    expect(href).toMatch(/^\/users\/mycashback\?ref=[0-9a-f]{16}$/);
    expect(href).not.toContain("nok");
    expect(
      readMemberListSearch(new URL(href, "http://admin.test").searchParams),
    ).toEqual({ search: "nok.s@example.com", lost: false });
  });

  it("given a GoGoCash user hit for a typed phone > then the Users link keeps the phone out of the address (#5862 P-L4)", () => {
    render(
      <GlobalSearchForm
        variant="desktop"
        inputRef={createRef<HTMLInputElement>()}
        searchQuery=" 0812345678 "
        onSearchQueryChange={vi.fn()}
        previewOpen={true}
        onPreviewOpenChange={vi.fn()}
        searchLoading={false}
        previewResults={{
          users: [
            {
              _id: "652a3ed1d92d82000b8b5035",
              username: "somchai.p",
              email: "somchai@example.com",
            } as never,
          ],
          mycashbackUsers: [],
          offers: [],
          withdraws: [],
          universal: null,
        }}
        onSubmit={vi.fn()}
      />,
    );

    const href =
      screen.getByRole("link", { name: /somchai\.p/ }).getAttribute("href") ??
      "";
    expect(href).toMatch(/^\/users\?ref=[0-9a-f]{16}$/);
    expect(href).not.toContain("0812345678");
    expect(
      readMemberListSearch(new URL(href, "http://admin.test").searchParams),
    ).toEqual({ search: "0812345678", lost: false });
  });

  it("given linked records (#3132) > then lists each member chain and opens the linked view", () => {
    render(
      <GlobalSearchForm
        variant="desktop"
        inputRef={createRef<HTMLInputElement>()}
        searchQuery="LZD-555"
        onSearchQueryChange={vi.fn()}
        previewOpen={true}
        onPreviewOpenChange={vi.fn()}
        searchLoading={false}
        previewResults={{
          users: [],
          mycashbackUsers: [],
          offers: [],
          withdraws: [],
          universal: {
            query: "LZD-555",
            searched_as: ["order_number"],
            chains: [
              {
                member: {
                  _id: "652a3ed1d92d82000b8b5035",
                  email: "s***@example.com",
                },
                member_missing: false,
                matched_by: ["order_number"],
                conversions: [{ conversion_id: "1001" }],
                claims: [{ _id: "652a3ed1d92d82000b8b5036" }],
                taps: [],
                payouts: [],
                compensations: [],
              },
            ],
            truncated: false,
            taps_unavailable: false,
            claims_unavailable: false,
            compensations_unavailable: false,
            compensations_hidden: false,
          },
        }}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByText("Linked records")).toBeInTheDocument();
    expect(screen.getByText("s***@example.com")).toBeInTheDocument();
    expect(screen.getByText("1 partner record · 1 claim")).toBeInTheDocument();
    // #5796 L4: the search stays in memory; the address names it.
    const href =
      screen
        .getByRole("link", { name: "Open linked view" })
        .getAttribute("href") ?? "";
    expect(href).toMatch(/^\/ops-search\?ref=[0-9a-f]{16}$/);
    expect(
      readLinkedSearch(new URL(href, "http://admin.test").searchParams),
    ).toEqual({ q: "LZD-555", lost: false });
  });

  it("given a compensation on a linked chain (#3132) > then counts it in the chain line", () => {
    render(
      <GlobalSearchForm
        variant="desktop"
        inputRef={createRef<HTMLInputElement>()}
        searchQuery="LZD-999"
        onSearchQueryChange={vi.fn()}
        previewOpen={true}
        onPreviewOpenChange={vi.fn()}
        searchLoading={false}
        previewResults={{
          users: [],
          mycashbackUsers: [],
          offers: [],
          withdraws: [],
          universal: {
            query: "LZD-999",
            searched_as: ["order_number"],
            chains: [
              {
                member: {
                  _id: "652a3ed1d92d82000b8b5035",
                  email: "s***@example.com",
                },
                member_missing: false,
                matched_by: ["order_number"],
                conversions: [{ conversion_id: "1001" }],
                claims: [{ _id: "652a3ed1d92d82000b8b5036" }],
                taps: [],
                payouts: [],
                compensations: [
                  {
                    _id: "652a3ed1d92d82000b8b5038",
                    amount: 50,
                    currency: "THB",
                  },
                ],
              },
            ],
            truncated: false,
            taps_unavailable: false,
            claims_unavailable: false,
            compensations_unavailable: false,
            compensations_hidden: false,
          },
        }}
        onSubmit={vi.fn()}
      />,
    );

    expect(
      screen.getByText("1 partner record · 1 claim · 1 compensation"),
    ).toBeInTheDocument();
  });
});

describe("GlobalSearchForm > placeholder", () => {
  const base = {
    variant: "desktop" as const,
    searchQuery: "",
    onSearchQueryChange: vi.fn(),
    previewOpen: false,
    onPreviewOpenChange: vi.fn(),
    searchLoading: false,
    previewResults: {
      users: [],
      mycashbackUsers: [],
      offers: [],
      withdraws: [],
      universal: null,
    },
    onSubmit: vi.fn(),
  };

  it("given no placeholder > then today's wording stays", () => {
    render(
      <GlobalSearchForm {...base} inputRef={createRef<HTMLInputElement>()} />,
    );
    expect(
      screen.getByPlaceholderText("Order, partner record, claim, or member…"),
    ).toBeInTheDocument();
  });

  it("given the frame's placeholder > then the box shows it", () => {
    render(
      <GlobalSearchForm
        {...base}
        inputRef={createRef<HTMLInputElement>()}
        placeholder="Search members, orders"
      />,
    );
    expect(
      screen.getByPlaceholderText("Search members, orders"),
    ).toBeInTheDocument();
  });
});
