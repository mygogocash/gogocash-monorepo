// Shared by the web (firebasePhoneAuth) and native (nativePhoneAuth) phone OTP
// paths. Kept free of the Firebase JS SDK so nativePhoneAuth does not pull it in.
export const PHONE_OTP_NO_CREDENTIAL_MESSAGE =
  "Phone sign-in did not return a credential.";
