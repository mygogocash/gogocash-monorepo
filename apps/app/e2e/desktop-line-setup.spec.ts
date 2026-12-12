/**
 * The first thing the desktop-line project runs: it depends on the
 * desktop-line-setup project, which is this one test (see playwright.config.ts).
 * It checks the two settings of the web server the width checks need, once per
 * run, and fails with a message naming the wrong one. When it fails, the width
 * checks do not run.
 */
import {
  checkServerSettings,
  COLD_START_TIMEOUT_MS,
  test,
} from "./desktop-line-support";

test("the web server is on the shipped design and on account fixtures", async ({
  page,
}) => {
  // Longer than the two checks together: the first load of a cold dev server
  // bundles the app, and a test cut off mid-check would hide which setting is
  // wrong behind a plain timeout.
  test.setTimeout(COLD_START_TIMEOUT_MS + 60_000);
  await checkServerSettings(page);
});
