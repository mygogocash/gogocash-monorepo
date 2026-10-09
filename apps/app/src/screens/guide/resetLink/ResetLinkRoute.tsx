import { useRouter, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";

import {
  emailAuthErrorCopy,
  toEmailAuthErrorKind,
} from "@mobile/auth/emailAuthErrorKind";
import { loadEmailPasswordAuth } from "@mobile/auth/loadFirebaseAuth";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";

import { ResetLinkGuide } from "./ResetLinkGuide";
import {
  DEMO_DEAD_CODE,
  DEMO_RESET_EMAIL,
  isDeadLinkError,
  isLongEnough,
  readResetLink,
} from "./resetLinkModel";
import { handOverToSignIn, type SignInHandoff } from "./signInHandoff";

type Step = "checking" | "form" | "done" | "dead";

const DEAD_LINK = Object.assign(new Error("Demo dead link"), {
  code: "auth/expired-action-code",
});

/**
 * /auth/action in the local design mix: the page a reset email's button opens
 * once Firebase's action URL points here (a Firebase setting, the team's to
 * change). Checks the link's code, saves the new password with it and hands
 * the address to sign-in; nothing signs anyone in here.
 */
export function ResetLinkRoute() {
  const tc = useCopy();
  const router = useRouter();
  const code = readResetLink(useLocalSearchParams());
  const live = getMobileEnv().accountDataSource === "backend";
  const [step, setStep] = useState<Step>(code ? "checking" : "dead");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    void (async () => {
      try {
        const address = live
          ? await (await loadEmailPasswordAuth()).checkPasswordResetCode(code)
          : await demoCheck(code);
        if (cancelled) return;
        setEmail(address);
        setStep("form");
      } catch {
        // Expired, used, or unreachable: a new link is the way on either way.
        if (!cancelled) setStep("dead");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, live]);

  const save = async () => {
    if (!code || busy || !isLongEnough(password)) return;
    setBusy(true);
    setErrorText(null);
    try {
      if (live) {
        await (await loadEmailPasswordAuth()).setPasswordFromResetCode(
          code,
          password,
        );
      }
      setPassword("");
      setStep("done");
    } catch (error) {
      if (isDeadLinkError(error)) setStep("dead");
      else setErrorText(tc(emailAuthErrorCopy[toEmailAuthErrorKind(error)]));
    } finally {
      setBusy(false);
    }
  };

  const goToSignIn = (then: SignInHandoff["then"]) => {
    handOverToSignIn({ email: email.trim(), then });
    router.replace("/login");
  };

  return (
    <ResetLinkGuide
      view={
        step === "checking"
          ? { state: "checking" }
          : step === "form"
            ? {
                state: "form",
                email,
                password,
                onPasswordChange: setPassword,
                errorText,
                busy,
                onSubmit: () => void save(),
              }
            : step === "done"
              ? { state: "done", onSignIn: () => goToSignIn("signIn") }
              : {
                  state: "dead",
                  email,
                  onEmailChange: setEmail,
                  onAskAgain: () => goToSignIn("newLink"),
                }
      }
    />
  );
}

async function demoCheck(code: string): Promise<string> {
  if (code === DEMO_DEAD_CODE) throw DEAD_LINK;
  return DEMO_RESET_EMAIL;
}
