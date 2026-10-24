import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  REMEMBERED_SIGN_IN_STORAGE_KEY,
  firstNameForWelcome,
  forgetRememberedSignIn,
  hydrateRememberedSignIn,
  parseRememberedSignIn,
  readRememberedSignIn,
  rememberSignIn,
  resetRememberedSignInForTests,
  setRememberedSignInStoreForTests,
  toRememberedSignInMethod,
} from "@mobile/auth/rememberedSignIn";
import { translateCopy } from "@mobile/i18n/messages";
import {
  SIGNIN_B1_FLAG_DEFAULT,
  SIGNIN_B1_FLAG_KEY,
  SIGNIN_B1_FLAG_VARIANTS,
  orderSignInProviders,
  welcomeInitial,
} from "@mobile/screens/guide/signin/signInB1";
import { SIGN_IN_B1_COPY } from "@mobile/screens/guide/signin/signInB1Copy";

/*
 * B1 on top of sign-in design B (owner, 2026-10-24: "B use the current design
 * + B1"): LINE first in Thailand, and Welcome back for a member who last signed
 * in on this phone. These are the pure rules and the device memory behind them.
 */

const PROVIDERS = [
  { id: "facebook", label: "Facebook" },
  { id: "google", label: "Google" },
  { id: "line", label: "LINE" },
  { id: "apple", label: "Apple" },
] as const;

const ids = (list: readonly { id: string }[]) => list.map((provider) => provider.id);

describe("sign-in B1 · flag", () => {
  it("flag > is one off/on UI flag that defaults to off", () => {
    expect(SIGNIN_B1_FLAG_KEY).toBe("signin-b1-v1");
    expect(SIGNIN_B1_FLAG_VARIANTS).toEqual(["off", "on"]);
    expect(SIGNIN_B1_FLAG_DEFAULT).toBe("off");
  });
});

describe("sign-in B1 · provider order", () => {
  it("order > given Thailand > LINE moves to the front and the rest keep their order", () => {
    expect(ids(orderSignInProviders(PROVIDERS, "TH"))).toEqual(["line", "facebook", "google", "apple"]);
  });

  it.each(["VN", "SG", "MY", "ID", "PH", "TW", "JP", "CN", "MM", "LA", "SEA"])(
    "order > given %s > today's order is kept as it is",
    (region) => {
      expect(orderSignInProviders(PROVIDERS, region)).toBe(PROVIDERS);
    },
  );

  it("order > given Thailand with no LINE on this device > today's order is kept", () => {
    const noLine = PROVIDERS.filter((provider) => provider.id !== "line");
    expect(orderSignInProviders(noLine, "TH")).toBe(noLine);
  });

  it("order > given Thailand with LINE already first > the same list comes back", () => {
    const lineFirst = [PROVIDERS[2], PROVIDERS[0], PROVIDERS[1]];
    expect(orderSignInProviders(lineFirst, "TH")).toBe(lineFirst);
  });
});

describe("sign-in B1 · the first name kept on the phone", () => {
  it.each([
    ["Nida Somchai", "Nida"],
    ["  Nida  ", "Nida"],
    ["นิดา ใจดี", "นิดา"],
    ["เอกชัย", "เอกชัย"],
    // Vietnamese typed in decomposed form: the combining marks must not reject it.
    ["Nguye\u0302\u0303n Van An", "Nguyễn"],
    ["Anne-Marie Dubois", "Anne-Marie"],
  ])("name > given %j > keeps %j", (username, expected) => {
    expect(firstNameForWelcome(username)).toBe(expected);
  });

  it.each([
    ["an empty name", ""],
    ["spaces only", "   "],
    ["the LINE placeholder", "LINE User"],
    ["a MiniPay wallet name", "MiniPay 0x1234…abcd"],
    ["an email prefix with digits", "nida1990"],
    ["an email prefix with a dot", "nida.s"],
    ["a whole email address", "nida@example.com"],
    ["a phone number", "0812345678"],
    ["a handle with an underscore", "nida_s"],
    ["a name longer than 30 letters", "A".repeat(31)],
  ])("name > given %s > keeps no name", (_label, username) => {
    expect(firstNameForWelcome(username)).toBeNull();
  });

  it.each([
    ["Nida", "N"],
    ["nida", "N"],
    ["นิดา", "น"],
    // A Thai vowel written before its consonant is never the initial.
    ["เอกชัย", "อ"],
    ["ไพลิน", "พ"],
  ])("avatar > given %j > shows %j", (name, initial) => {
    expect(welcomeInitial(name)).toBe(initial);
  });

  it("name > given no username at all > keeps no name", () => {
    expect(firstNameForWelcome(undefined)).toBeNull();
    expect(firstNameForWelcome(null)).toBeNull();
    expect(firstNameForWelcome(42)).toBeNull();
  });
});

describe("sign-in B1 · the method kept on the phone", () => {
  it.each(["line", "google", "apple", "facebook", "phone", "email"])(
    "method > given %s > is remembered",
    (method) => {
      expect(toRememberedSignInMethod(method)).toBe(method);
    },
  );

  it.each(["telegram", "wallet", "x", "microsoft", "", "LINE"])(
    "method > given %j > is not one Welcome back can offer",
    (method) => {
      expect(toRememberedSignInMethod(method)).toBeNull();
    },
  );

  it("parse > given what this module writes > reads it back", () => {
    expect(parseRememberedSignIn('{"name":"Nida","method":"line"}')).toEqual({ method: "line", name: "Nida" });
    expect(parseRememberedSignIn('{"name":null,"method":"phone"}')).toEqual({ method: "phone", name: null });
  });

  it.each([
    ["nothing", null],
    ["broken JSON", "{"],
    ["an unknown method", '{"name":"Nida","method":"telegram"}'],
    ["a list", "[]"],
  ])("parse > given %s > reads as nothing remembered", (_label, raw) => {
    expect(parseRememberedSignIn(raw)).toBeNull();
  });

  it("parse > given a stored name that is not a first name > the name is dropped, the method kept", () => {
    expect(parseRememberedSignIn('{"name":"0812345678","method":"email"}')).toEqual({ method: "email", name: null });
  });
});

describe("sign-in B1 · device memory", () => {
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    removeItem: (key: string) => void memory.delete(key),
    setItem: (key: string, value: string) => void memory.set(key, value),
  };

  beforeEach(() => {
    memory.clear();
    setRememberedSignInStoreForTests(store);
    resetRememberedSignInForTests();
  });

  afterEach(() => {
    resetRememberedSignInForTests();
    setRememberedSignInStoreForTests(null);
  });

  it("remember > given a sign-in > only the first name and the method are written", async () => {
    await rememberSignIn({ method: "line", username: "Nida Somchai" });

    const stored = JSON.parse(memory.get(REMEMBERED_SIGN_IN_STORAGE_KEY) ?? "null") as Record<string, unknown>;
    expect(stored).toEqual({ method: "line", name: "Nida" });
    expect(Object.keys(stored).sort()).toEqual(["method", "name"]);
    expect(await readRememberedSignIn()).toEqual({ method: "line", name: "Nida" });
  });

  it("remember > given a method Welcome back cannot offer > what was remembered is forgotten", async () => {
    await rememberSignIn({ method: "phone", username: "Nida" });

    await rememberSignIn({ method: "telegram", username: "Somchai" });

    expect(memory.has(REMEMBERED_SIGN_IN_STORAGE_KEY)).toBe(false);
    expect(await readRememberedSignIn()).toBeNull();
  });

  it("forget > removes it from the phone", async () => {
    await rememberSignIn({ method: "google", username: "Nida" });

    await forgetRememberedSignIn();

    expect(memory.has(REMEMBERED_SIGN_IN_STORAGE_KEY)).toBe(false);
    expect(await readRememberedSignIn()).toBeNull();
  });

  it("read > given a cold start > reads what an earlier launch wrote", async () => {
    memory.set(REMEMBERED_SIGN_IN_STORAGE_KEY, '{"name":"Nida","method":"apple"}');

    await hydrateRememberedSignIn();

    expect(await readRememberedSignIn()).toEqual({ method: "apple", name: "Nida" });
  });

  it("forget > given a read still in flight > the stored value does not come back", async () => {
    memory.set(REMEMBERED_SIGN_IN_STORAGE_KEY, '{"name":"Nida","method":"line"}');
    const slowStore = {
      ...store,
      getItem: (key: string) => new Promise<string | null>((resolve) => setTimeout(() => resolve(memory.get(key) ?? null), 5)),
    };
    setRememberedSignInStoreForTests(slowStore);
    resetRememberedSignInForTests();

    const hydration = hydrateRememberedSignIn();
    await forgetRememberedSignIn();
    memory.set(REMEMBERED_SIGN_IN_STORAGE_KEY, '{"name":"Nida","method":"line"}');
    await hydration;

    expect(await readRememberedSignIn()).toBeNull();
  });

  it("store > given a phone that cannot write > the sign-in is still remembered for this session", async () => {
    setRememberedSignInStoreForTests({
      getItem: () => null,
      removeItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    resetRememberedSignInForTests();

    await expect(rememberSignIn({ method: "email", username: "Nida" })).resolves.toBeUndefined();
    expect(await readRememberedSignIn()).toEqual({ method: "email", name: "Nida" });
    await expect(forgetRememberedSignIn()).resolves.toBeUndefined();
    expect(await readRememberedSignIn()).toBeNull();
  });
});

describe("sign-in B1 · words", () => {
  const COPY = Object.values(SIGN_IN_B1_COPY);

  it("words > every new line is sentence case", () => {
    for (const english of COPY) {
      // Each sentence may start with a capital; no other word may.
      for (const sentence of english.replace(/\{[a-z]+\}/g, "").split(/[.?!]\s*/)) {
        const later = sentence.split(/\s+/).filter(Boolean).slice(1);
        for (const word of later) {
          expect(/^[A-Z][a-z]/.test(word), `${english}: "${word}" is Title Case`).toBe(false);
        }
      }
    }
  });

  it("words > given Thai or Vietnamese > none of them falls back to English", () => {
    for (const english of COPY) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });

  it("words > given Thai > Welcome back reads naturally", () => {
    const thai = (english: string) => translateCopy(english, "th");
    expect(thai(SIGN_IN_B1_COPY.welcomeNamed)).toBe("ยินดีต้อนรับกลับมา {name}");
    expect(thai(SIGN_IN_B1_COPY.lastProvider)).toBe("ครั้งก่อนคุณเข้าสู่ระบบด้วย {provider}");
    expect(thai(SIGN_IN_B1_COPY.lastPhone)).toBe("ครั้งก่อนคุณเข้าสู่ระบบด้วยเบอร์โทรศัพท์");
    expect(thai(SIGN_IN_B1_COPY.lastEmail)).toBe("ครั้งก่อนคุณเข้าสู่ระบบด้วยอีเมล");
    expect(thai(SIGN_IN_B1_COPY.continuePhone)).toBe("ดำเนินการต่อด้วยเบอร์โทรศัพท์");
    expect(thai(SIGN_IN_B1_COPY.continueEmail)).toBe("ดำเนินการต่อด้วยอีเมล");
    expect(thai(SIGN_IN_B1_COPY.anotherWay)).toBe("เข้าสู่ระบบด้วยวิธีอื่น");
    expect(thai(SIGN_IN_B1_COPY.notYouNamed)).toBe("ไม่ใช่ {name} ใช่ไหม? ใช้บัญชีอื่น");
    expect(thai(SIGN_IN_B1_COPY.notYou)).toBe("ไม่ใช่คุณใช่ไหม? ใช้บัญชีอื่น");
    expect(thai(SIGN_IN_B1_COPY.keptOnPhone)).toBe("เครื่องนี้จำไว้เฉพาะชื่อและวิธีเข้าสู่ระบบของคุณ");
    expect(thai(SIGN_IN_B1_COPY.selectCountry)).toBe("เลือกประเทศ");
  });

  it("words > given the existing lines Welcome back reuses > they keep their reviewed Thai", () => {
    expect(translateCopy("Welcome back", "th")).toBe("ยินดีต้อนรับกลับ");
    expect(translateCopy("Continue with {provider}", "th")).toBe("ดำเนินการต่อด้วย {provider}");
    expect(translateCopy("Phone number", "th")).toBe("เบอร์โทรศัพท์");
  });
});
