import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Admin on Cloudflare Workers (migration track F, preview lane).
//
// No persistent incremental cache, tag cache or revalidation queue: every
// admin page and the BFF are dynamic and session-bound, and the program says
// not to add an R2/KV/DO binding merely to make a sample configuration match.
// Revisit only if a build shows ISR/static pages that need storage.
export default defineCloudflareConfig({
  incrementalCache: "dummy",
  tagCache: "dummy",
  queue: "dummy",
  enableCacheInterception: false,
});
