// TypeScript/node fallback. Expo's resolver selects `.native.ts` on iOS/Android
// and `.web.ts` on web before this base file.
export {
  peekCurrentPlatformPushPermissionStatus,
  refreshCurrentPlatformPushRegistration,
  requestCurrentPlatformPushRegistration,
  unregisterCurrentPlatformPushDevice,
} from "./pushRegistration.web";
