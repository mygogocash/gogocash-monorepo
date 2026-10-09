// The synthetic API Worker's entry. workerd allows only handlers as exports
// of the main module, so everything else lives in ./handler.
import { handleSyntheticRequest, type SyntheticApiEnv } from "./handler";

export default {
  fetch(request: Request, env: SyntheticApiEnv): Promise<Response> {
    return handleSyntheticRequest(request, env);
  },
};
