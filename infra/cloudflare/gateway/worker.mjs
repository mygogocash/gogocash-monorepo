// Worker entry for gogocash-gateway. Only the default handler is exported: the
// Workers runtime treats every named export of the main module as an
// entrypoint and refuses to start on a plain value.
import { handleRequest } from "./gateway.mjs";

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};
