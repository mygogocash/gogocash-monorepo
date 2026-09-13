// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RegularUser } from "@/types/api";

import ProductAccessGrantPicker from "./ProductAccessGrantPicker";

const SAMPLE_ID = "507f1f77bcf86cd799439011";

const apiClientMock = vi.hoisted(() => ({
  getUsers: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: apiClientMock,
  default: apiClientMock,
}));

vi.mock("react-hot-toast", () => ({
  default: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@mui/material/Autocomplete", () => ({
  default: ({
    disabled,
    options,
    inputValue,
    loading,
    noOptionsText,
    onChange,
    onInputChange,
    getOptionLabel,
  }: {
    disabled?: boolean;
    options: RegularUser[];
    inputValue?: string;
    loading?: boolean;
    noOptionsText?: string;
    onChange: (_event: unknown, user: RegularUser | null) => void;
    onInputChange: (_event: unknown, value: string, reason: string) => void;
    getOptionLabel: (user: RegularUser) => string;
  }) => (
    <div>
      <input
        aria-label="Search email, phone, or name"
        disabled={disabled}
        value={inputValue ?? ""}
        onChange={(event) =>
          onInputChange?.(event, event.currentTarget.value, "input")
        }
      />
      {loading ? <span>Searching…</span> : null}
      {options.length === 0 ? <span>{noOptionsText}</span> : null}
      <select
        aria-label="Select user to grant"
        disabled={disabled}
        onChange={(event) => {
          const user =
            options.find((row) => row._id === event.currentTarget.value) ??
            null;
          onChange?.(event, user);
        }}
      >
        <option value="">Select a user…</option>
        {options.map((user) => (
          <option key={user._id} value={user._id}>
            {getOptionLabel(user)}
          </option>
        ))}
      </select>
    </div>
  ),
}));

function sampleUser(): RegularUser {
  return {
    _id: SAMPLE_ID,
    address: "",
    __v: 0,
    email: "user@gogocash.co",
    id_crossmint: "",
    id_twitter: "",
    username: "user",
    id_firebase: "",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    birthdate: null,
    country: null,
    gender: null,
    market: "TH",
  };
}

function renderPicker(
  onAdd: (userId: string) => boolean | Promise<boolean> = vi
    .fn()
    .mockResolvedValue(true),
) {
  return render(
    <ThemeProvider theme={createTheme()}>
      <ProductAccessGrantPicker onAdd={onAdd} />
    </ThemeProvider>,
  );
}

describe("ProductAccessGrantPicker", () => {
  beforeEach(() => {
    apiClientMock.getUsers.mockResolvedValue({
      data: [sampleUser()],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("searches getUsers, select, then Add posts resolved _id once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onAdd = vi.fn().mockResolvedValue(true);
    renderPicker(onAdd);

    const input = screen.getByRole("textbox", {
      name: "Search email, phone, or name",
    });
    await user.type(input, "user@");

    await vi.advanceTimersByTimeAsync(350);

    await waitFor(() => {
      expect(apiClientMock.getUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          search: "user@",
          page: 1,
          limit: 10,
        }),
      );
    });
    expect(apiClientMock.getUsers.mock.calls[0][0]).not.toHaveProperty(
      "market",
    );

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Select user to grant" }),
      SAMPLE_ID,
    );

    const add = screen.getByRole("button", { name: "Add grant" });
    await waitFor(() => {
      expect(add).not.toBeDisabled();
    });
    await user.click(add);

    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
      expect(onAdd).toHaveBeenCalledWith(SAMPLE_ID);
    });
  });

  it("keeps Add disabled for short free text with no selection", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPicker();

    await user.type(
      screen.getByRole("textbox", { name: "Search email, phone, or name" }),
      "a",
    );

    expect(screen.getByRole("button", { name: "Add grant" })).toBeDisabled();
    expect(apiClientMock.getUsers).not.toHaveBeenCalled();
  });

  it("ObjectId paste without selection still enables Add with that id", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onAdd = vi.fn().mockResolvedValue(true);
    renderPicker(onAdd);

    await user.type(
      screen.getByRole("textbox", { name: "Search email, phone, or name" }),
      SAMPLE_ID,
    );
    await vi.advanceTimersByTimeAsync(350);

    const add = screen.getByRole("button", { name: "Add grant" });
    await waitFor(() => {
      expect(add).not.toBeDisabled();
    });

    await user.click(add);
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledWith(SAMPLE_ID);
    });
  });

  it("shows No users found when search returns empty", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    apiClientMock.getUsers.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
    });
    renderPicker();

    await user.type(
      screen.getByRole("textbox", { name: "Search email, phone, or name" }),
      "nobody@",
    );
    await vi.advanceTimersByTimeAsync(350);

    await waitFor(() => {
      expect(screen.getByText("No users found")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Add grant" })).toBeDisabled();
  });
});
