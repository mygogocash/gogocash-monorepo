import { Redirect } from "expo-router";

import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { SignInScreen } from "@admin/screens/SignInScreen";

export default function SignInRoute() {
  const { state, signIn } = useSharedAdminSession();

  // Sign-in previously left the operator on this screen: nothing navigated on
  // success, so a correct password looked like nothing happening.
  if (state.status === "signed-in") return <Redirect href="/" />;

  return <SignInScreen state={state} onSubmit={(e, p) => void signIn(e, p)} />;
}
