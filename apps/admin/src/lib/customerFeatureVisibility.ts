import type { ProductAccessMode } from "@/lib/api";

export type GatedFeatureVisibilityTone = "ok" | "warn" | "hidden";

export type GatedFeatureVisibility = {
  visible: boolean;
  tone: GatedFeatureVisibilityTone;
  message: string;
};

/**
 * Country chrome AND product-access. Admin On is not enough: Off / empty
 * allowlist still means nobody sees Spend or Compare.
 */
export function gatedFeatureCustomerCopy(input: {
  productLabel: string;
  countryLive: boolean;
  mode: ProductAccessMode;
  grantCount: number;
  apiBrakeClosed?: boolean;
}): GatedFeatureVisibility {
  const label = input.productLabel;
  if (!input.countryLive) {
    return {
      visible: false,
      tone: "hidden",
      message: `${label} is Off in this country.`,
    };
  }
  if (input.mode === "off") {
    return {
      visible: false,
      tone: "warn",
      message: `${label} is On here, but who can use it is Off — nobody sees it.`,
    };
  }
  if (input.mode === "allowlist" && input.grantCount <= 0) {
    return {
      visible: false,
      tone: "warn",
      message: `${label} is On here, but the allowlist is empty — nobody sees it.`,
    };
  }
  if (input.mode === "allowlist") {
    const people =
      input.grantCount === 1
        ? "1 allowlisted member"
        : `${input.grantCount} allowlisted members`;
    return withBrake(
      {
        visible: true,
        tone: "ok",
        message: `${label} shows for ${people} in this country.`,
      },
      input.apiBrakeClosed,
    );
  }
  return withBrake(
    {
      visible: true,
      tone: "ok",
      message: `${label} shows for everyone in this country.`,
    },
    input.apiBrakeClosed,
  );
}

function withBrake(
  result: GatedFeatureVisibility,
  apiBrakeClosed: boolean | undefined,
): GatedFeatureVisibility {
  if (!apiBrakeClosed) return result;
  return {
    visible: result.visible,
    tone: "warn",
    message: `${result.message} Ranking stays closed until COMPARE_ENABLED=1.`,
  };
}
