/** Framework-neutral presentation and boundary validation for Home promotions. */
export const FLASH_SALE_APPEARANCE_PRESETS = [
  "coral",
  "green",
  "blue",
  "custom",
] as const;
export type FlashSalePalette = {
  background: string;
  text: string;
  accent: string;
};
export type FlashSaleAppearance =
  | { preset: "coral" | "green" | "blue" }
  | { preset: "custom"; light: FlashSalePalette; dark: FlashSalePalette };
export const FLOATING_WIDGET_SIZES = [48, 64, 80] as const;
export const FLOATING_WIDGET_SHAPES = [
  "circle",
  "rounded-square",
  "artwork",
] as const;
export const FLOATING_WIDGET_CORNERS = [
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;
export type FloatingWidgetAppearance = {
  size: (typeof FLOATING_WIDGET_SIZES)[number];
  shape: (typeof FLOATING_WIDGET_SHAPES)[number];
  corner: (typeof FLOATING_WIDGET_CORNERS)[number];
};
export type AppearanceValidation =
  { ok: true } | { ok: false; message: string };
const OK = { ok: true } as const;
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
export const isOpaqueHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

/** WCAG relative luminance; invalid colors are never credited with contrast. */
export function opaqueHexContrast(a: string, b: string): number {
  if (!isOpaqueHexColor(a) || !isOpaqueHexColor(b)) return 0;
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((i) => {
      const s = parseInt(hex.slice(i, i + 2), 16) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function validateFlashSaleAppearance(
  value: unknown,
): AppearanceValidation {
  if (value === undefined || value === null) return OK;
  if (!isObject(value))
    return {
      ok: false,
      message: "Flash Sale appearance must be an object or null.",
    };
  if (
    value.preset === "coral" ||
    value.preset === "green" ||
    value.preset === "blue"
  ) {
    return onlyKeys(value, ["preset"])
      ? OK
      : { ok: false, message: "Preset appearance accepts only preset." };
  }
  if (
    value.preset !== "custom" ||
    !onlyKeys(value, ["preset", "light", "dark"])
  ) {
    return {
      ok: false,
      message: "Choose Current coral, GoGoCash green, Blue or Custom.",
    };
  }
  for (const mode of ["light", "dark"] as const) {
    const palette = value[mode];
    if (
      !isObject(palette) ||
      !onlyKeys(palette, ["background", "text", "accent"]) ||
      !isOpaqueHexColor(palette.background) ||
      !isOpaqueHexColor(palette.text) ||
      !isOpaqueHexColor(palette.accent)
    ) {
      return {
        ok: false,
        message: `${mode} colors must be opaque #RRGGBB hex values for background, text and accent.`,
      };
    }
    if (opaqueHexContrast(palette.text, palette.background) < 4.5) {
      return {
        ok: false,
        message: `${mode} text must have at least 4.5:1 contrast against the background.`,
      };
    }
    if (opaqueHexContrast(palette.accent, palette.background) < 3) {
      return {
        ok: false,
        message: `${mode} accent must have at least 3:1 contrast against the background.`,
      };
    }
  }
  return OK;
}

export function validateFloatingWidgetAppearance(
  value: unknown,
): AppearanceValidation {
  if (value === undefined || value === null) return OK;
  if (
    !isObject(value) ||
    !onlyKeys(value, ["size", "shape", "corner"]) ||
    !(FLOATING_WIDGET_SIZES as readonly unknown[]).includes(value.size) ||
    !(FLOATING_WIDGET_SHAPES as readonly unknown[]).includes(value.shape) ||
    !(FLOATING_WIDGET_CORNERS as readonly unknown[]).includes(value.corner)
  ) {
    return {
      ok: false,
      message:
        "Widget appearance requires a 48, 64 or 80 dp size, a supported shape and a starting corner.",
    };
  }
  return OK;
}

export function normalizeFlashSaleAppearance(
  value: unknown,
): FlashSaleAppearance | null {
  return value != null && validateFlashSaleAppearance(value).ok
    ? (value as FlashSaleAppearance)
    : null;
}
export function normalizeFloatingWidgetAppearance(
  value: unknown,
): FloatingWidgetAppearance | null {
  return value != null && validateFloatingWidgetAppearance(value).ok
    ? (value as FloatingWidgetAppearance)
    : null;
}
export function resolveFloatingWidgetAppearance(
  value: unknown,
): FloatingWidgetAppearance {
  return (
    normalizeFloatingWidgetAppearance(value) ?? {
      size: 64,
      shape: "circle",
      corner: "bottom-right",
    }
  );
}
export function floatingWidgetBorderRadius(
  appearance: FloatingWidgetAppearance,
): number {
  return appearance.shape === "circle"
    ? appearance.size / 2
    : appearance.shape === "rounded-square"
      ? appearance.size / 4
      : 0;
}

export type FlashSalePresentation = FlashSalePalette & {
  backgroundEnd: string;
  onAccent: string;
  solid: boolean;
};
const PALETTES = {
  coral: {
    light: {
      background: "#FDE6E8",
      backgroundEnd: "#FEC6C8",
      text: "#222822",
      accent: "#B71938",
    },
    dark: {
      background: "#471A1E",
      backgroundEnd: "#351416",
      text: "#FFF4F4",
      accent: "#FF7A82",
    },
  },
  green: {
    light: {
      background: "#D2FAEF",
      backgroundEnd: "#A6EFD9",
      text: "#172D25",
      accent: "#006B52",
    },
    dark: {
      background: "#073A2E",
      backgroundEnd: "#052C23",
      text: "#F1FFF9",
      accent: "#52D9AC",
    },
  },
  blue: {
    light: {
      background: "#E0EFFF",
      backgroundEnd: "#BEDAFF",
      text: "#172940",
      accent: "#174FA0",
    },
    dark: {
      background: "#142C48",
      backgroundEnd: "#0F2136",
      text: "#F1F7FF",
      accent: "#8ABFFF",
    },
  },
} as const;

export function resolveFlashSaleAppearance(
  value: unknown,
  isDark: boolean,
): FlashSalePresentation {
  const appearance = normalizeFlashSaleAppearance(value) ?? { preset: "coral" };
  const mode = isDark ? "dark" : "light";
  const palette =
    appearance.preset === "custom"
      ? appearance[mode]
      : PALETTES[appearance.preset][mode];
  return {
    ...palette,
    backgroundEnd:
      "backgroundEnd" in palette ? palette.backgroundEnd : palette.background,
    solid: appearance.preset === "custom",
    onAccent:
      opaqueHexContrast("#FFFFFF", palette.accent) >=
      opaqueHexContrast("#000000", palette.accent)
        ? "#FFFFFF"
        : "#000000",
  };
}
