import { NativeModules } from "react-native";

type NativeFacebookLoginResult = {
  declinedPermissions?: string[];
  grantedPermissions?: string[];
  isCancelled: boolean;
};

type NativeFacebookAccessToken = {
  accessToken?: string;
};

type FacebookSdkNativeModules = {
  FBAccessToken?: {
    getCurrentAccessToken(
      callback: (token: NativeFacebookAccessToken | null) => void,
    ): void;
  };
  FBLoginManager?: {
    logInWithPermissions(
      permissions: string[],
    ): Promise<NativeFacebookLoginResult>;
  };
};

const FACEBOOK_SDK_UNAVAILABLE_MESSAGE =
  "Native Facebook sign-in is unavailable on this build.";

function facebookSdkNativeModules(): FacebookSdkNativeModules {
  return NativeModules as unknown as FacebookSdkNativeModules;
}

/**
 * Call only the two Android login modules after GoGoCash's deferred initializer.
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
