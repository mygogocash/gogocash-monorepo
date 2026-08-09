import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Same seam mock customer-auth.render.test.tsx uses: CustomerDesktopHeader reaches
// expo-localization -> expo-modules-core, which needs the native `expo` global.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";

const COMBINED_LEGAL_CONSENT_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL =
  "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.";

/**
 * `/register` is the surface that shows BOTH consent rows (the age attestation is
 * gated on `requiresAgeAttestation = mode === "register" || emailMode === "signup"`),
 * so it is where the two rows can be compared against each other.
 */
function renderRegister() {
  return render(createElement(CustomerAuthScreen, { mode: "register" }));
}

function consentRows() {
  const privacy = screen.getByRole("checkbox", {
    name: COMBINED_LEGAL_CONSENT_LABEL,
  });
  const privacyRow = screen.getByTestId("legal-consent-row");
  const age = screen.getByRole("checkbox", { name: AGE_LABEL });
  return { age, privacy, privacyRow };
}

describe("Auth consent rows — alignment + focus ring", () => {
  it("toggles legal consent when the member taps the privacy card", () => {
    renderRegister();
    const { privacy, privacyRow } = consentRows();

    expect(privacy.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(privacyRow);
    expect(privacy.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(privacyRow);
    expect(privacy.getAttribute("aria-checked")).toBe("false");
  });

  it("uses one checkbox to acknowledge both canonical legal documents", () => {
    renderRegister();

    const consent = screen.getByRole("checkbox", {
      name: COMBINED_LEGAL_CONSENT_LABEL,
    });
    const privacyNoticeLink = screen.getByRole("link", {
      name: "Privacy Notice",
    });
    const termsOfServiceLink = screen.getByRole("link", {
      name: "Terms of Service",
    });
    const checkboxMark = screen.getByTestId("legal-consent-checkbox-mark");
    const uncheckedColor = getComputedStyle(checkboxMark).backgroundColor;

    expect(privacyNoticeLink.getAttribute("href")).toBe("/privacy-notice");
    expect(termsOfServiceLink.getAttribute("href")).toBe("/terms-of-service");
    expect(consent.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(privacyNoticeLink);
    fireEvent.click(termsOfServiceLink);
    expect(getComputedStyle(checkboxMark).backgroundColor).toBe(uncheckedColor);
    expect(consent.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(consent);
    expect(getComputedStyle(checkboxMark).backgroundColor).not.toBe(
      uncheckedColor,
    );
    expect(consent.getAttribute("aria-checked")).toBe("true");
  });

  it("uses a brand focus indicator for keyboard users", () => {
    renderRegister();
    const { privacy } = consentRows();
    const checkboxMark = screen.getByTestId("legal-consent-checkbox-mark");
    const restingBorderColor = getComputedStyle(checkboxMark).borderColor;

    fireEvent.focus(privacy);

    expect(getComputedStyle(checkboxMark).borderColor).not.toBe(
      restingBorderColor,
    );
    expect(getComputedStyle(checkboxMark).boxShadow).not.toBe("none");
  });

  it("renders both consent rows on the register surface", () => {
    renderRegister();
    const { age, privacy } = consentRows();
    expect(privacy).toBeTruthy();
    expect(age).toBeTruthy();
  });

  it("left-aligns both rows so the 1-line and 3-line rows share a text origin", () => {
    renderRegister();
    const { age, privacyRow } = consentRows();

    for (const [name, row] of [
      ["privacy", privacyRow],
      ["age", age],
    ] as const) {
      const computed = getComputedStyle(row);
      // `justify-content: center` makes the left inset depend on content width, so a
      // 1-line row and a 3-line row start at different x positions.
      expect(computed.justifyContent, `${name} row justifyContent`).toBe("flex-start");
      // The checkbox must sit against the FIRST line of a wrapping label, not the
      // vertical centre of a 3-line block.
      expect(computed.alignItems, `${name} row alignItems`).toBe("flex-start");
    }
  });

  it("gives both rows identical box metrics so they read as one control group", () => {
    renderRegister();
    const { age, privacyRow } = consentRows();
    const p = getComputedStyle(privacyRow);
    const a = getComputedStyle(age);

    for (const prop of [
      "paddingLeft",
      "paddingRight",
      "paddingTop",
      "paddingBottom",
      "columnGap",
      "borderTopWidth",
    ] as const) {
      expect(a[prop], `age row ${prop} should match privacy row`).toBe(p[prop]);
    }

    // Vertical breathing room: the 3-line row must not be flush against its border.
    expect(parseFloat(p.paddingTop), "consent row paddingTop").toBeGreaterThan(0);
    expect(parseFloat(p.paddingBottom), "consent row paddingBottom").toBeGreaterThan(0);
    // Explicit spacing between the box and the copy, not incidental hit-area slack.
    expect(parseFloat(p.columnGap), "consent row columnGap").toBeGreaterThan(0);
  });

  it("suppresses the UA focus ring that renders as an orange box on the focused row", () => {
    renderRegister();
    const { age, privacy } = consentRows();

    // Every other interactive surface in this app kills the OS-accent-tinted outline
    // (see CustomerAuthScreen's other pressables, CustomerWalletScreen, etc.).
    // Without it the last-tapped consent row keeps an amber ring, which reads as a
    // validation error on a legal-consent control.
    for (const [name, row] of [
      ["privacy", privacy],
      ["age", age],
    ] as const) {
      const computed = getComputedStyle(row);
      const suppressed =
        computed.outlineWidth === "0px" ||
        computed.outlineColor === "transparent" ||
        computed.outlineStyle === "none";
      expect(suppressed, `${name} row must suppress the UA focus ring`).toBe(true);
    }
  });
});
