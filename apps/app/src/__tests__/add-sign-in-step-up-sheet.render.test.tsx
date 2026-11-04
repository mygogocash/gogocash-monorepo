import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * #4417 step 1: the "Confirm it's you" sheet, every state: loading, the ways,
 * each way, each refusal, support, not here, a failed read, and "again".
 */

const recaptcha = vi.hoisted(() => ({ send: vi.fn() }));
const external = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: recaptcha.send,
  }),
}));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: external.open,
}));

import type { StepUpProofRequest } from "@mobile/auth/addSignInProof";
import type {
  AddSignInStepUpFlow,
  StepUpMethods,
  StepUpOutcome,
} from "@mobile/screens/guide/profileInfo/addSignInStepUpFlow";
import {
  type AddSignInStepUpActions,
  AddSignInStepUpSheet,
} from "@mobile/screens/guide/profileInfo/AddSignInStepUpSheet";

const PROOF = "proof-secret-1";
const LINK: StepUpProofRequest = {
  again: false,
  purpose: "social_link",
  support: false,
};
const LINK_BODY =
  "To keep your account safe, confirm it's you before you add a new way to sign in.";
const LINK_SUPPORT =
  "For your safety, our support team will confirm it's you before you add a new way to sign in.";
const NOT_AVAILABLE =
  "This way can't confirm it's you right now. Choose another way.";
const proven = async (): Promise<StepUpOutcome> => ({ ok: true, proof: PROOF });
const sent = async (): Promise<StepUpOutcome> => ({ ok: true });

function fakeFlow(
  methods: StepUpMethods | Promise<StepUpMethods>,
  overrides: Partial<AddSignInStepUpFlow> = {},
) {
  const flow: AddSignInStepUpFlow = {
    confirmWithEmailCode: vi.fn(proven),
    confirmWithFacebook: vi.fn(proven),
    confirmWithLine: vi.fn(proven),
    confirmWithMiniPay: vi.fn(proven),
    confirmWithPassword: vi.fn(proven),
    confirmWithPhoneCode: vi.fn(proven),
    confirmWithTelegram: vi.fn(proven),
    loadMethods: vi.fn(async () => methods),
    sendEmailCode: vi.fn(sent),
    sendPhoneCode: vi.fn(sent),
    ...overrides,
  };
  return flow;
}

function renderSheet(
  flow: AddSignInStepUpFlow,
  request: StepUpProofRequest = LINK,
) {
  const actions: AddSignInStepUpActions = {
    email: "somchai@example.com",
    phone: "+66812346789",
    start: vi.fn(() => flow),
  };
  const onClose = vi.fn();
  const onProven = vi.fn();
  render(
    createElement(AddSignInStepUpSheet, {
      actions,
      onClose,
      onProven,
      request,
    }),
  );
  return { actions, onClose, onProven };
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function settle() {
  await act(async () => {});
}
async function press(testID: string) {
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}
function type(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}

describe("Confirm it's you sheet (#4417)", () => {
  it("loading > the title, this add's line and a spinner, with this sheet's code sender", () => {
    const { actions } = renderSheet(
      fakeFlow(new Promise<StepUpMethods>(() => {})),
    );
    expect(screen.getByText("Confirm it's you")).toBeTruthy();
    expect(screen.getByText(LINK_BODY)).toBeTruthy();
    expect(screen.getByTestId("step-up-loading")).toBeTruthy();
    expect(actions.start).toHaveBeenCalledWith(recaptcha.send);
  });

  it("the ways > only those listed, each by its own button", async () => {
    renderSheet(
      fakeFlow({ kind: "methods", methods: ["password", "email_code"] }),
    );
    await settle();
    expect(screen.getByTestId("step-up-method-password")).toBeTruthy();
    expect(screen.getByTestId("step-up-method-email_code")).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-facebook")).toBeNull();
    expect(screen.queryByTestId("step-up-method-phone_code")).toBeNull();
  });

  it("the password > the proof goes back once and is never shown", async () => {
    const flow = fakeFlow({ kind: "methods", methods: ["password"] });
    const { onProven } = renderSheet(flow);
    await press("step-up-method-password");
    type("step-up-password", "secret12");
    await press("step-up-password-confirm");
    expect(flow.confirmWithPassword).toHaveBeenCalledWith("secret12");
    expect(onProven).toHaveBeenCalledTimes(1);
    expect(onProven).toHaveBeenCalledWith(PROOF);
    expect(screen.queryByText(PROOF)).toBeNull();
  });

  it("a wrong password > Incorrect password, no proof", async () => {
    const flow = fakeFlow(
      { kind: "methods", methods: ["password"] },
      {
        confirmWithPassword: vi.fn(async () => ({
          message: "Incorrect password",
          ok: false as const,
          wrongPassword: true,
        })),
      },
    );
    const { onProven } = renderSheet(flow);
    await press("step-up-method-password");
    type("step-up-password", "nope");
    await press("step-up-password-confirm");
    expect(screen.getByText("Incorrect password")).toBeTruthy();
    expect(onProven).not.toHaveBeenCalled();
  });

  it("the email code > sent, six digits, confirmed", async () => {
    const flow = fakeFlow({ kind: "methods", methods: ["email_code"] });
    const { onProven } = renderSheet(flow);
    await press("step-up-method-email_code");
    expect(flow.sendEmailCode).toHaveBeenCalledTimes(1);
    type("step-up-email-code", "123456");
    await press("step-up-email-confirm");
    expect(flow.confirmWithEmailCode).toHaveBeenCalledWith("123456");
    expect(onProven).toHaveBeenCalledWith(PROOF);
  });

  it("the phone code > sent, six digits, confirmed", async () => {
    const flow = fakeFlow({ kind: "methods", methods: ["phone_code"] });
    const { onProven } = renderSheet(flow);
    await press("step-up-method-phone_code");
    expect(flow.sendPhoneCode).toHaveBeenCalledTimes(1);
    type("step-up-phone-code", "654321");
    await press("step-up-phone-confirm");
    expect(flow.confirmWithPhoneCode).toHaveBeenCalledWith("654321");
    expect(onProven).toHaveBeenCalledWith(PROOF);
  });

  it("Facebook closed by the member > nothing shows, the ways stay", async () => {
    const flow = fakeFlow(
      { kind: "methods", methods: ["facebook"] },
      {
        confirmWithFacebook: vi.fn(async () => ({
          cancelled: true,
          message: "",
          ok: false as const,
        })),
      },
    );
    const { onProven } = renderSheet(flow);
    await press("step-up-method-facebook");
    expect(onProven).not.toHaveBeenCalled();
    expect(screen.getByTestId("step-up-method-facebook")).toBeTruthy();
  });

  it("a way that does not count now > back to the ways, read again, with the words", async () => {
    const flow = fakeFlow(
      { kind: "methods", methods: ["password", "email_code"] },
      {
        confirmWithPassword: vi.fn(async () => ({
          message: NOT_AVAILABLE,
          ok: false as const,
          otherWay: true,
        })),
      },
    );
    renderSheet(flow);
    await press("step-up-method-password");
    type("step-up-password", "secret12");
    await press("step-up-password-confirm");
    await settle();
    expect(screen.getByText(NOT_AVAILABLE)).toBeTruthy();
    expect(flow.loadMethods).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("step-up-method-email_code")).toBeTruthy();
  });

  it("no way counts > the support words and the LINE path", async () => {
    renderSheet(fakeFlow({ kind: "support" }));
    await settle();
    expect(screen.getByTestId("step-up-support")).toBeTruthy();
    expect(screen.getByText(LINK_SUPPORT)).toBeTruthy();
    await press("step-up-contact-support");
    expect(external.open).toHaveBeenCalledWith("https://lin.ee/7om5sAr");
  });

  it("the add already said support > straight to support, no read", async () => {
    const flow = fakeFlow({ kind: "methods", methods: ["password"] });
    renderSheet(flow, { ...LINK, support: true });
    await settle();
    expect(screen.getByTestId("step-up-support")).toBeTruthy();
    expect(flow.loadMethods).not.toHaveBeenCalled();
  });

  it("step 1 answers support > support", async () => {
    const flow = fakeFlow(
      { kind: "methods", methods: ["facebook"] },
      {
        confirmWithFacebook: vi.fn(async () => ({
          message: LINK_SUPPORT,
          ok: false as const,
          support: true,
        })),
      },
    );
    renderSheet(flow);
    await press("step-up-method-facebook");
    expect(screen.getByTestId("step-up-support")).toBeTruthy();
  });

  it("ways count but none runs here > the website words", async () => {
    renderSheet(fakeFlow({ kind: "notHere" }));
    await settle();
    expect(
      screen.getByText(
        "Account linking is available on the GoGoCash website for now. Open your profile there to link this account.",
      ),
    ).toBeTruthy();
  });

  it("the read failed > the words, and Try again reads again", async () => {
    const flow = fakeFlow({
      kind: "failed",
      message: "We couldn't finish that just now. Please try again.",
    });
    renderSheet(flow);
    await settle();
    expect(
      screen.getByText("We couldn't finish that just now. Please try again."),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText("Try again"));
    });
    await settle();
    expect(flow.loadMethods).toHaveBeenCalledTimes(2);
  });

  it("again > the expired line shows above the ways", async () => {
    renderSheet(fakeFlow({ kind: "methods", methods: ["password"] }), {
      ...LINK,
      again: true,
    });
    await settle();
    expect(
      screen.getByText(
        "Your last confirmation has expired. Confirm it's you again.",
      ),
    ).toBeTruthy();
  });

  it("a first phone > its own line", async () => {
    renderSheet(fakeFlow({ kind: "methods", methods: ["password"] }), {
      ...LINK,
      purpose: "phone_add",
    });
    await settle();
    expect(
      screen.getByText(
        "To keep your account safe, confirm it's you before you add a phone number.",
      ),
    ).toBeTruthy();
  });

  it("a fast double tap > one call only", async () => {
    const flow = fakeFlow({ kind: "methods", methods: ["password"] });
    renderSheet(flow);
    await press("step-up-method-password");
    type("step-up-password", "secret12");
    await settle();
    // Both taps land before the first one re-renders the button as busy.
    await act(async () => {
      fireEvent.click(screen.getByTestId("step-up-password-confirm"));
      fireEvent.click(screen.getByTestId("step-up-password-confirm"));
    });
    expect(flow.confirmWithPassword).toHaveBeenCalledTimes(1);
  });

  it("the member closes while the check runs > its proof is not handed back", async () => {
    let finish: (outcome: StepUpOutcome) => void = () => {};
    const flow = fakeFlow(
      { kind: "methods", methods: ["password"] },
      {
        confirmWithPassword: vi.fn(
          () =>
            new Promise<StepUpOutcome>((resolve) => {
              finish = resolve;
            }),
        ),
      },
    );
    const { onClose, onProven } = renderSheet(flow);
    await press("step-up-method-password");
    type("step-up-password", "secret12");
    await press("step-up-password-confirm");
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Close"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish({ ok: true, proof: PROOF });
    });
    expect(onProven).not.toHaveBeenCalled();
  });
});
