// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));
let writesEnabled = true;
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role: "superadmin", writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  InvalidBrandError,
  assertBrandCreatable,
  createBrand,
  describeBrandCreate,
} from "@admin/api/brandCreateApi";
import {
  MAX_MEDIA_BYTES,
  MediaPermissionDeniedError,
  MediaTooLargeError,
  type ImagePickerLike,
  pickImage,
} from "@admin/media/pickImage";
import { BrandCreateScreen } from "@admin/screens/BrandCreateScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const LOGO = { uri: "file:///logo.png", name: "logo.png", type: "image/png" };

function fakePicker(over: Partial<ImagePickerLike> = {}): ImagePickerLike {
  return {
    requestMediaLibraryPermissionsAsync: vi.fn(async () => ({ granted: true })),
    launchImageLibraryAsync: vi.fn(async () => ({
      canceled: false,
      assets: [
        {
          uri: "file:///logo.png",
          fileName: "logo.png",
          mimeType: "image/png",
          fileSize: 1024,
        },
      ],
    })),
    ...over,
  };
}

beforeEach(() => request.mockReset());

describe("pickImage", () => {
  it("THROWS on denied permission rather than returning null", async () => {
    // Null means "operator cancelled" — a choice. Denied permission is a
    // problem the operator has to fix in settings, and it must say so.
    const picker = fakePicker({
      requestMediaLibraryPermissionsAsync: vi.fn(async () => ({
        granted: false,
      })),
    });
    await expect(pickImage(picker)).rejects.toBeInstanceOf(
      MediaPermissionDeniedError,
    );
  });

  it("returns null on cancel — a choice, not an error", async () => {
    const picker = fakePicker({
      launchImageLibraryAsync: vi.fn(async () => ({
        canceled: true,
        assets: null,
      })),
    });
    await expect(pickImage(picker)).resolves.toBeNull();
  });

  it("refuses an oversize image BEFORE any upload", async () => {
    const picker = fakePicker({
      launchImageLibraryAsync: vi.fn(async () => ({
        canceled: false,
        assets: [
          {
            uri: "f",
            fileName: "big.png",
            mimeType: "image/png",
            fileSize: MAX_MEDIA_BYTES + 1,
          },
        ],
      })),
    });
    // A local refusal names the actual problem instead of a server 413.
    await expect(pickImage(picker)).rejects.toBeInstanceOf(MediaTooLargeError);
  });

  it("fills in a name and type when the library omits them", async () => {
    const picker = fakePicker({
      launchImageLibraryAsync: vi.fn(async () => ({
        canceled: false,
        assets: [{ uri: "file:///x" }],
      })),
    });
    await expect(pickImage(picker)).resolves.toEqual({
      uri: "file:///x",
      name: "upload.jpg",
      type: "image/jpeg",
    });
  });
});

describe("assertBrandCreatable", () => {
  it("requires a name and the square logo", () => {
    expect(() => assertBrandCreatable({ name: " ", logo: LOGO })).toThrow(
      InvalidBrandError,
    );
    // Server would accept a logoless brand; the product would not.
    expect(() =>
      assertBrandCreatable({ name: "Starbucks", logo: null }),
    ).toThrow(/square logo/i);
    expect(() =>
      assertBrandCreatable({ name: "Starbucks", logo: LOGO }),
    ).not.toThrow();
  });
});

describe("createBrand", () => {
  it("POSTs multipart to /brand with the web form's exact field names", async () => {
    request.mockResolvedValueOnce({ _id: "b1", brand_slug: "starbucks" });
    await createBrand(client, {
      name: " Starbucks ",
      country: "Thailand",
      isGlobal: false,
      categories: [" coffee ", "", "food"],
      shopSlug: "",
      shopVisible: true,
      logo: LOGO,
    });

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/brand");
    expect(init.method).toBe("POST");
    const form = init.body as FormData;
    expect(form.get("brand_name")).toBe("Starbucks");
    expect(form.get("default_country")).toBe("Thailand");
    expect(form.get("is_global")).toBe("false");
    // JSON string[] on the wire, trimmed, empties dropped — the DTO
    // Transform JSON.parses it back.
    expect(form.get("categories")).toBe('["coffee","food"]');
    // Empty slug is OMITTED, not sent as "" — matches the web form.
    expect(form.has("shop_slug")).toBe(false);
    expect(form.has("logo")).toBe(true);
    expect(form.has("logo_circle")).toBe(false);
    // No Content-Type: fetch must set the multipart boundary itself.
    expect(init.headers?.["Content-Type"]).toBeUndefined();
  });
});

describe("describeBrandCreate", () => {
  it("names the brand and its scope, and says routing is not set up", () => {
    const { effect, consequences } = describeBrandCreate({
      name: "Starbucks",
      country: "Thailand",
      isGlobal: false,
    });
    expect(effect).toBe('Create brand "Starbucks" in Thailand');
    expect(consequences.join(" ")).toMatch(/Affiliate routing is NOT set up/);
  });
});

describe("BrandCreateScreen", () => {
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it("is ported", () => {
    expect(
      SCREEN_REGISTRY.find((e) => e.route === "/brands/create-brand")?.status,
    ).toBe("ported");
  });

  it("refuses to review without the square logo", async () => {
    render(<BrandCreateScreen picker={fakePicker()} />);
    fireEvent.change(screen.getByLabelText("Brand name"), {
      target: { value: "Starbucks" },
    });
    press("Review brand");

    // getByRole("alert"), not text match: the slot label also says "square
    // logo", so a text query finds the label instead of the refusal.
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/square logo/i),
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("confirms with the brand name and scope before sending", async () => {
    render(<BrandCreateScreen picker={fakePicker()} />);
    fireEvent.change(screen.getByLabelText("Brand name"), {
      target: { value: "Starbucks" },
    });
    press("Pick Square logo (required)");
    await waitFor(() => expect(screen.getByText(/logo\.png/)).toBeTruthy());

    press("Review brand");
    await waitFor(() =>
      expect(
        screen.getByText('Create brand "Starbucks" in Thailand'),
      ).toBeTruthy(),
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("shows the DERIVED slug after the server answers", async () => {
    render(<BrandCreateScreen picker={fakePicker()} />);
    fireEvent.change(screen.getByLabelText("Brand name"), {
      target: { value: "Starbucks" },
    });
    press("Pick Square logo (required)");
    await waitFor(() => expect(screen.getByText(/logo\.png/)).toBeTruthy());
    press("Review brand");
    await waitFor(() => expect(screen.getByText("Save")).toBeTruthy());

    request.mockResolvedValueOnce({ _id: "b1", brand_slug: "starbucks" });
    press("Save");

    // The slug is the thing the operator did NOT type and most needs to see.
    await waitFor(() =>
      expect(screen.getByText("Created: starbucks")).toBeTruthy(),
    );
  });

  it("surfaces a permission denial as its own message", async () => {
    const picker = fakePicker({
      requestMediaLibraryPermissionsAsync: vi.fn(async () => ({
        granted: false,
      })),
    });
    render(<BrandCreateScreen picker={picker} />);
    press("Pick Square logo (required)");

    await waitFor(() => expect(screen.getByText(/denied/i)).toBeTruthy());
  });
});
