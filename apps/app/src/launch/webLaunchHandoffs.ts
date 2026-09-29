// TypeScript/node fallback. Expo's resolver selects `.native.ts` on iOS/Android
// and `.web.ts` on web before this base file.
export { startWebLaunchHandoffs } from "./webLaunchHandoffs.web";
