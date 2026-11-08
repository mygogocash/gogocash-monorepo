import axios from "axios";

import {
  attachCallLog,
  installConsoleErrorLog,
  problemLogWanted,
} from "./problemLog";

/**
 * Starts the two logs "Copy for AI" reads (#5710 E3), once per tab, in the
 * browser only and only with a redesign piece on (`problemLogWanted`):
 * console errors, and the calls `apiClient` (`lib/api.ts`) makes through
 * axios's default instance. The shared admin client (`lib/axios/client.ts`)
 * attaches its own log where it is created, ahead of its response handling.
 * Nothing is sent anywhere.
 */
if (problemLogWanted()) {
  installConsoleErrorLog();
  attachCallLog(axios);
}
