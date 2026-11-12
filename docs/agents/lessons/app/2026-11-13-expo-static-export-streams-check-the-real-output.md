# Expo's static web export now streams, so check a real export before trusting the October spike

- Lesson: With `@expo/cli` 58.1.19 the static export (`EXPO_WEB_OUTPUT=static`) renders each page through `@expo/router-server`'s `getStreamingContent` (React `renderToReadableStream` plus `resolveMetadata`), not the `getStaticContent` path the 24 Oct spike measured on 58.1.6. So `app/+html.tsx` must render `headNodes` and `bodyNodes` from `useServerDocumentContext()` (they carry the react-native-web styles and every script tag), and the hydrate flag is React's bootstrap script, `<script id="_R_">globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>` at the end of the body. Find it by script text, not by tag, and re-check how head tags reach the HTML against a real export.
- Why: A check written for the spike's `<script type="module">` tag failed the first real static export; the script text, and so its CSP hash, did not change.
- Source: #6285 (#4020 slice 0)
