import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: the text box on Personal Information is the DEFAULT box shape
 * for the mobile app. Every form box takes its size and shape from that one.
 *
 * This is the same call already made for Withdraw on 2026-08-13 (see
 * `withdraw-field-height-parity`), widened from one screen to the whole app. That earlier
 * suite pins Withdraw's HEIGHT only; this one pins the full shape — height, corner radius,
 * edge thickness and side padding — for every screen as it adopts the default.
 *
 * Deliberately NOT pinned: fill and edge COLOUR. The design system is locked on shapes,
 * not colour, so a screen keeps its own surface treatment (and its dark-mode variant).
 *
 * Rollout is one screen at a time, by founder decision — a screen only moves from
 * `NOT_YET_ADOPTED` to `ADOPTED` after its new look has been checked in the browser.
 * Both registries are exhaustive on purpose: a screen that introduces a text box without
 * appearing in either fails `every screen with a text box is accounted for`, so a NEW box
 * cannot quietly ship at some other size.
 *
 * Source-read suite — the repo idiom for layout parity, paired with browser verification.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const REFERENCE_FILE = "src/components/ProfileInfoPanel.tsx";
const REFERENCE_STYLE = "inputBox";

/** The four properties that make the box's shape. Colour is intentionally absent. */
const SHAPE_PROPERTIES = [
  "minHeight",
  "borderRadius",
  "borderWidth",
  "paddingHorizontal",
] as const;

/** Pull one `StyleSheet.create` entry's body, comments stripped. */
function styleBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`\\n\\s{2,6}${name}: \\{([\\s\\S]*?)\\n\\s{2,6}\\},`),
  );
  if (!match) {
    throw new Error(`style "${name}" not found`);
  }
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("//") &&
        !line.startsWith("*") &&
        !line.startsWith("/*"),
    )
    .join(" ");
}

/** The one declaration under test, e.g. "minHeight: 44,". */
function declaration(body: string, property: string): string {
  const match = body.match(new RegExp(`\\b${property}: ([^,]+),`));
  if (!match) {
    throw new Error(`"${property}" not declared in: ${body}`);
  }
  return match[1].trim();
}

const referenceBody = styleBody(read(REFERENCE_FILE), REFERENCE_STYLE);

/** Read from the reference rather than re-typed, so retuning it retunes every adopter. */
const REFERENCE_SHAPE = Object.fromEntries(
  SHAPE_PROPERTIES.map((property) => [
    property,
    declaration(referenceBody, property),
  ]),
);

/**
 * Screens whose form box carries the default shape. A screen joins this list only when
 * its conversion has been looked at in the browser.
 */
const ADOPTED: ReadonlyArray<{ file: string; styles: readonly string[] }> = [
  {
    // Born adopted (2026-08-31): the sheet is new, so there was never an older
    // shape to migrate from. Its emoji box shares the same edge and corner at
    // one mark wide, which the shape pin does not measure.
    file: "src/components/SpendNewCategorySheet.tsx",
    styles: ["input"],
  },
  {
    file: "src/screens/CustomerMissingOrdersScreen.tsx",
    styles: ["inputBox"],
  },
  {
    file: "src/components/PayoutDetailCorrectionPanel.tsx",
    styles: ["input"],
  },
  {
    file: "src/screens/CustomerWalletCouponsScreen.tsx",
    styles: ["inputRow"],
  },
  {
    // Born adopted (2026-09-16): the missing-inviter claim card is new, so
    // there was never an older shape to migrate from.
    file: "src/components/MissingInviterClaimCard.tsx",
    styles: ["input"],
  },
  {
    // Born adopted (2026-09-29): "Did a friend invite you?" after sign-up and
    // on the Referral page replaced the sign-in invite field (and its
    // NOT_YET_ADOPTED entries). New, so there was never an older shape.
    file: "src/referral/NameInviterCard.tsx",
    styles: ["input"],
  },
  {
    // Born adopted (2026-09-27): the v2 support-thread composer (in-app
    // support chat plan §10.5) is new, so there was never an older shape. It
    // is the second v2 text box, beside SearchPillV2; it grows to five lines
    // inside the default box. Browser check rides the main-thread chat e2e.
    file: "src/components/v2/chat/ChatComposerV2.tsx",
    styles: ["inputBox"],
  },
];

/**
 * Screens that still carry their own box size, listed so the omission is a decision on
 * the record rather than an oversight. Each is a separate, deliberate conversion step.
 */
const NOT_YET_ADOPTED: ReadonlyArray<{ file: string; why: string }> = [
  // Sign-in's text boxes live in the sections split out of CustomerAuthScreen.
  {
    file: "src/screens/customerAuth/AuthPhoneStep.tsx",
    why: "Sign-in: 48 (54 on phone). First screen a new member sees; own design-parity suite.",
  },
  {
    file: "src/screens/customerAuth/AuthEmailStep.tsx",
    why: "Sign-in email form: same 48 (54 on phone) box as the phone step; own design-parity suite.",
  },
  {
    file: "src/screens/customerAuth/AuthOtpStep.tsx",
    why: "Sign-in code step: hidden code field behind the six OTP cells; own design-parity suite.",
  },
  {
    file: "src/screens/CustomerMyCashbackSignInScreen.tsx",
    why: "MyCashback sign-in: 56 at 1px.",
  },
  {
    file: "src/screens/CustomerAccountSetupScreen.tsx",
    why: "Create account: 56 at 1px.",
  },
  {
    file: "src/screens/CustomerProfilePhoneScreen.tsx",
    why: "Phone number 52, OTP 58.",
  },
  {
    file: "src/screens/CustomerProfileLinkEmailScreen.tsx",
    why: "Email/OTP/password fields at 48; matches the auth email form, not Personal Information.",
  },
  {
    file: "src/screens/CustomerAccountSettingsScreen.tsx",
    why: "Password field is already 44 but at radius 12 / 1px.",
  },
  {
    file: "src/screens/CustomerGoLinkScreen.tsx",
    why: "Paste box at 1px.",
  },
  {
    file: "src/screens/CustomerSpendScreen.tsx",
    why: "GoGoSpend amount/note boxes; unlaunched surface, not yet signed off against Personal Information.",
  },
  {
    file: "src/screens/CustomerSpendAllScreen.tsx",
    why: "The edit-a-row boxes added 2026-08-30 follow the GoGoSpend front page, which is itself unsigned-off — both move together when that surface is.",
  },
  {
    file: "src/screens/home/DesktopGoLinkBanner.tsx",
    why: "Desktop-only banner field; the default is a mobile call.",
  },
  // Withdraw and payout-method text boxes live in the sections split out of
  // CustomerMoneyActionScreen.
  {
    file: "src/screens/customerMoneyAction/WithdrawAmountSection.tsx",
    why: "Withdraw amount: the large centered money field, not a default box.",
  },
  {
    file: "src/screens/customerMoneyAction/WithdrawMethodField.tsx",
    why: "Withdraw MiniPay address: shares the amount field's style; heights pinned by withdraw-field-height-parity.",
  },
  {
    file: "src/screens/customerMoneyAction/WithdrawCouponCard.tsx",
    why: "Withdraw: heights already pinned to this same reference by withdraw-field-height-parity.",
  },
  {
    file: "src/screens/customerMoneyAction/PayoutMethodForms.tsx",
    why: "Add/Edit payout method: heights already pinned to this same reference by withdraw-field-height-parity.",
  },
  // v2 sign-in (Gojek pattern, 2026-09-27): underline fields rather than boxes,
  // so there is no box shape to match. Listed until the browser check lands.
  {
    file: "src/screens/v2/auth/AuthPhoneStepV2.tsx",
    why: "v2 sign-in (Gojek pattern): 48dp underline phone field, no box; browser check pending.",
  },
  {
    file: "src/screens/v2/auth/AuthOtpStepV2.tsx",
    why: "v2 sign-in (Gojek pattern): hidden code field over 48x56 slots, no box; browser check pending.",
  },
  {
    file: "src/screens/v2/auth/AuthEmailStepV2.tsx",
    why: "v2 sign-in (Gojek pattern): 48dp underline email/password fields, no box; browser check pending.",
  },
  // Local design mix (owner picked sign-in design B, 2026-10-09): the guide's
  // phone field, drawn on the canvas and applied exactly as shown.
  {
    file: "src/screens/guide/signin/SignInGuide.tsx",
    why: "Guide sign-in (design mix only): 52 phone field with the flag inside, radius 12 at 1px, as drawn.",
  },
  {
    file: "src/screens/guide/signin/SignInCodeStep.tsx",
    why: "Guide code step (design mix only): one hidden code field over six 56-tall boxes, as drawn.",
  },
  {
    file: "src/screens/guide/signin/SignInEmailFields.tsx",
    why: "Guide email sign-in (design mix only): 52 email and password fields, radius 12 at 1px, as drawn.",
  },
  {
    file: "src/screens/guide/newMember/NewMemberGuide.tsx",
    why: "Guide new-member page (design mix only): 52 username field, radius 12 at 1px, as drawn.",
  },
  {
    file: "src/screens/guide/method/MethodFields.tsx",
    why: "Guide add-payout page (design mix only): 52 account fields, radius 12 at 1px, as drawn.",
  },
  {
    file: "src/screens/guide/invite/InviteInfoSheets.tsx",
    why: "Guide invite page (design mix only): the invite-code sheet's 48 Surface box, radius 12 at 1px, matching the pop-up's copy fields.",
  },
  {
    file: "src/screens/guide/withdraw/WithdrawGuide.tsx",
    why: "Guide withdraw page (design mix only): 44 borderless amount box and a 42 coupon field, radius 12 at 1px, as drawn.",
  },
  {
    file: "src/screens/guide/missing/MissingFillGuide.tsx",
    why: "Guide missing-orders page (design mix only): the Payout form's 52 boxes and an 88 note box, radius 12 at 1px, green edge once filled, as drawn.",
  },
  {
    file: "src/screens/guide/profileInfo/ProfileInfoGuideParts.tsx",
    why: "Guide Personal Information page (design mix only): 52 name, postcode and street boxes, radius 12 at 1px, green edge once filled, 2 red for an unknown postcode, as drawn.",
  },
  {
    file: "src/screens/guide/profileInfo/ProfileInfoPasswordSheet.tsx",
    why: "Guide change-password pop-up (design mix only): 52 password boxes with an eye, radius 12 at 1px, 2 red for a wrong password, as drawn.",
  },
];

/**
 * Search controls, not form boxes. These are a 48-tall pill by design and are outside the
 * default — founder call 2026-08-14, made when the default was set.
 */
/** Shared TextInput wrapper — not a form screen. */
const TEXT_INPUT_INFRASTRUCTURE: readonly string[] = [
  "src/theme/AppText.tsx",
];

const SEARCH_CONTROLS: readonly string[] = [
  "src/screens/CustomerHomeScreen.tsx",
  // The wallet's search box moved here on 2026-08-14 when the Missing Orders claim list
  // adopted the same toolbar; the wallet screen itself no longer mounts a text box.
  "src/components/ListFilterBar.tsx",
  "src/screens/search/SearchScreenHeader.tsx",
  "src/screens/discovery/DirectorySearchPanel.tsx",
  "src/screens/discovery/CustomerCategoryDirectoryScreen.tsx",
  "src/screens/discovery/CustomerShopDirectoryScreen.tsx",
  // Guide all-shops page (design mix only, 2026-10-10): the drawn 44-tall Surface search pill.
  "src/screens/guide/shops/ShopsGuide.tsx",
  // Guide categories page (design mix only, 2026-10-10): the same Surface search pill.
  "src/screens/guide/categories/CategoriesGuide.tsx",
  // Guide search page (design mix only, 2026-10-11): the same Surface search pill.
  "src/screens/guide/search/SearchGuide.tsx",
  "src/screens/discovery/CustomerProductDiscoveryScreen.tsx",
  "src/components/DesktopHeaderSearch.tsx",
  "src/components/RegionPickerList.tsx",
  // v2 shop pages (Gojek GoFood pattern, 2026-09-27): the shared 44-tall search
  // pill in the pinned header. The one v2 shop-kit file that mounts a text box;
  // /shops, /category, /search and /favorite all reuse it.
  "src/components/v2/shops/SearchPillV2.tsx",
  // Style-guide kit (2026-10-08): GuideSearch, the 44-tall round search pill the
  // guide Wallet page uses (owner: "Search box on Wallet - keep").
  "src/design/guide/GuideBlocks.tsx",
];

/** Every non-test source file that mounts a text box. */
function filesWithTextInput(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(mobileRoot, dir), {
      withFileTypes: true,
    })) {
      const relative = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") walk(relative);
        continue;
      }
      if (!entry.name.endsWith(".tsx")) continue;
      if (/\.(test|spec)\.tsx$/.test(entry.name)) continue;
      if (/\bTextInput\b/.test(read(relative))) found.push(relative);
    }
  };
  walk("src");
  return found.sort();
}

describe("Mobile default text box — Personal Information sets the shape", () => {
  it("the reference is the box on the locked page, not numbers I chose", () => {
    // Locked with the founder on 2026-08-14, measured in the browser at 434pt.
    expect(REFERENCE_SHAPE).toEqual({
      minHeight: "44",
      borderRadius: "16",
      borderWidth: "1.5",
      paddingHorizontal: "16",
    });
  });

  it("colour is not part of the default", () => {
    // The box keeps its own fill per screen; only the shape is shared. Asserted so a
    // later edit cannot quietly widen this rule into a colour rule.
    expect(SHAPE_PROPERTIES).not.toContain("backgroundColor");
    expect(SHAPE_PROPERTIES).not.toContain("borderColor");
  });

  it.each(ADOPTED)(
    "$file > given it has adopted the default > then its box matches the reference shape",
    ({ file, styles }) => {
      const source = read(file);

      for (const style of styles) {
        const body = styleBody(source, style);

        for (const property of SHAPE_PROPERTIES) {
          expect(
            declaration(body, property),
            `${file} > ${style} > ${property}`,
          ).toBe(REFERENCE_SHAPE[property]);
        }
      }
    },
  );

  it("every screen with a text box is accounted for", () => {
    // The catch for a NEW box: an unlisted file fails here, so it cannot ship at some
    // other size without someone deciding which list it belongs in.
    const accounted = new Set([
      REFERENCE_FILE,
      ...ADOPTED.map((entry) => entry.file),
      ...NOT_YET_ADOPTED.map((entry) => entry.file),
      ...SEARCH_CONTROLS,
      ...TEXT_INPUT_INFRASTRUCTURE,
    ]);
    const unaccounted = filesWithTextInput().filter(
      (file) => !accounted.has(file),
    );

    expect(unaccounted).toEqual([]);
  });

  it("no screen is on two lists at once", () => {
    const all = [
      REFERENCE_FILE,
      ...ADOPTED.map((entry) => entry.file),
      ...NOT_YET_ADOPTED.map((entry) => entry.file),
      ...SEARCH_CONTROLS,
      ...TEXT_INPUT_INFRASTRUCTURE,
    ];

    expect(all).toHaveLength(new Set(all).size);
  });

  it("every listed screen still exists", () => {
    // A rename would otherwise silently drop a screen out of the rule.
    for (const file of [
      REFERENCE_FILE,
      ...ADOPTED.map((entry) => entry.file),
      ...NOT_YET_ADOPTED.map((entry) => entry.file),
      ...SEARCH_CONTROLS,
      ...TEXT_INPUT_INFRASTRUCTURE,
    ]) {
      expect(
        fs.existsSync(path.join(mobileRoot, file)),
        `${file} is listed but missing`,
      ).toBe(true);
    }
  });
});
