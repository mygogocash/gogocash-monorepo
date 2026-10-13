// GET /admin/app-chrome (W1 S2 op 3): the golden replay. Every recorded
// exchange of the two suites (the data and auth suite, and the native, MCP and
// maintenance suite) must be answered by the Worker route byte for byte. The
// recordings are generated from their suites; never edit them.
import { adminAppChromeReadRoute } from "../src/w1/app-chrome.ts";
import suite from "./golden/app-chrome.suite.ts";
import sessions from "./golden/app-chrome-sessions.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/app-chrome.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/app-chrome-sessions.golden.json", import.meta.url) },
  ],
  [adminAppChromeReadRoute],
);
