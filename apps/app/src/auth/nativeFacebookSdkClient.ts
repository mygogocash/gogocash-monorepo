import { NativeModules } from "react-native";

type NativeFacebookLoginResult = {
  declinedPermissions?: string[];
  grantedPermissions?: string[];
  isCancelled: boolean;
};

type NativeFacebookAccessToken = {
  accessToken?: string;
};

/** iOS Limited Login: an OIDC token carrying the hashed nonce we sent. */
type NativeFacebookAuthenticationToken = {
  authenticationToken?: string;
  nonce?: string;
};

type FacebookSdkNativeModules = {
  FBAccessToken?: {
    getCurrentAccessToken(
      callback: (token: NativeFacebookAccessToken | null) => void,
    ): void;
  };
  FBAuthenticationToken?: {
    getAuthenticationToken(
      callback: (token: NativeFacebookAuthenticationToken | null) => void,
    ): void;
  };
  FBLoginManager?: {
    // Android takes the permissions alone; iOS adds the tracking mode and nonce.
    logInWithPermissions(
      permissions: string[],
      loginTracking?: "enabled" | "limited",
      nonce?: string,
    ): Promise<NativeFacebookLoginResult>;
  };
};

const FACEBOOK_SDK_UNAVAILABLE_MESSAGE =
  "Native Facebook sign-in is unavailable on this build.";

function facebookSdkNativeModules(): FacebookSdkNativeModules {
  return NativeModules as unknown as FacebookSdkNativeModules;
}

/** iOS only needs the probe: binaries up to 1.0.10 excluded the Meta SDK from iOS autolinking. */
export function isNativeFacebookSdkLinked(): boolean {
  return typeof facebookSdkNativeModules().FBLoginManager?.logInWithPermissions === "function";
}

/**
 * Call only the login modules after GoGoCash's deferred initializer.
 *
 * Importing react-native-fbsdk-next's package root also resolves its App Events
 * module. Keeping this adapter at the native-module boundary prevents an auth
 * attempt from initializing analytics or advertising-ID lookup code.
 */
export function openNativeFacebookLogin(
  permissions: string[],
): Promise<NativeFacebookLoginResult> {
  const loginManager = facebookSdkNativeModules().FBLoginManager;
  if (typeof loginManager?.logInWithPermissions !== "function") {
    throw new Error(FACEBOOK_SDK_UNAVAILABLE_MESSAGE);
  }
  return loginManager.logInWithPermissions(permissions);
}

export function readNativeFacebookAccessToken(): Promise<NativeFacebookAccessToken | null> {
  const accessTokenModule = facebookSdkNativeModules().FBAccessToken;
  if (typeof accessTokenModule?.getCurrentAccessToken !== "function") {
    throw new Error(FACEBOOK_SDK_UNAVAILABLE_MESSAGE);
  }

  return new Promise((resolve, reject) => {
    try {
      accessTokenModule.getCurrentAccessToken(resolve);
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * iOS Limited Login (owner, 2026-10-19). No tracking and no Graph access token:
 * Meta returns an OIDC authentication token whose `nonce` claim is the SHA-256
 * we pass here; Firebase gets the raw nonce and checks the pair.
 */
export function openNativeFacebookLimitedLogin(
  permissions: string[],
  hashedNonce: string,
): Promise<NativeFacebookLoginResult> {
  const loginManager = facebookSdkNativeModules().FBLoginManager;
  if (typeof loginManager?.logInWithPermissions !== "function") {
    throw new Error(FACEBOOK_SDK_UNAVAILABLE_MESSAGE);
  }
  return loginManager.logInWithPermissions(permissions, "limited", hashedNonce);
}

export function readNativeFacebookAuthenticationToken(): Promise<NativeFacebookAuthenticationToken | null> {
  const tokenModule = facebookSdkNativeModules().FBAuthenticationToken;
  if (typeof tokenModule?.getAuthenticationToken !== "function") {
    throw new Error(FACEBOOK_SDK_UNAVAILABLE_MESSAGE);
  }

  return new Promise((resolve, reject) => {
    try {
      tokenModule.getAuthenticationToken(resolve);
    } catch (error) {
      reject(error);
    }
  });
}
