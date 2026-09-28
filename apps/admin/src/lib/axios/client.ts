import { resolveAdminApiBaseURL } from "@/lib/backendProxy";
import { isAdminApiConfigured, normalizeAdminApiUrl } from "@/lib/adminApiMode";
import { stripDefaultJsonContentTypeForFormData } from "@/lib/multipartFormHeaders";
import axios, {
  AxiosRequestConfig,
  type AxiosAdapter,
  type InternalAxiosRequestConfig,
} from "axios";
import xhrAdapter from "axios/lib/adapters/xhr.js";
import {
  type AdminRequestContext,
  runStaticMockRequest,
  sendAdminRequest,
  shouldUseStaticMock,
  stripAuthorizationHeader,
} from "./requestCore";

// Real API in the browser goes through the same-origin BFF so the Nest JWT
// never reaches client JS. Mock mode is unchanged.
const publicApiUrl = normalizeAdminApiUrl(process.env.NEXT_PUBLIC_API_URL);
const isRealApi = isAdminApiConfigured(publicApiUrl);
const baseURL = resolveAdminApiBaseURL({
  realApiUrl: publicApiUrl,
  isBrowser: true,
});

// Session recovery (refresh-once-and-retry, sign-in redirect) and the static
// mock live in the request core shared with lib/api.ts.
const requestContext: AdminRequestContext = {
  realApi: isRealApi,
  apiOrigin: isRealApi ? publicApiUrl : undefined,
};

const firebaseStaticMockAdapter: AxiosAdapter = async (
  config: InternalAxiosRequestConfig,
) => {
  const u = new URL(axios.getUri(config), window.location.origin);
  let body: unknown = config.data;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      /* non-JSON body */
    }
  }
  const result = await runStaticMockRequest({
    method: config.method || "get",
    url: u,
    body,
    requireMockPrefix: true,
  });
  return {
    data: result.body,
    status: result.status,
    statusText: result.status >= 400 ? "Error" : "OK",
    headers: {},
    config,
    request: {},
  };
};

const transportAdapter: AxiosAdapter = (config) => {
  if (isRealApi) {
    if (typeof xhrAdapter !== "function") {
      return Promise.reject(new Error("XHR adapter unavailable"));
    }
    return xhrAdapter(config);
  }
  if (shouldUseStaticMock(isRealApi)) {
    return firebaseStaticMockAdapter(config);
  }
  if (typeof xhrAdapter !== "function") {
    return Promise.reject(new Error("XHR adapter unavailable"));
  }
  return xhrAdapter(config);
};

// The retry goes back through the adapter, so interceptors run exactly once.
const hybridAdapter: AxiosAdapter = (config) =>
  sendAdminRequest(config, transportAdapter, requestContext);

const client = axios.create({
  baseURL,
  headers: {
    "Content-Type": "application/json",
  },
});

if (typeof window !== "undefined") {
  client.defaults.adapter = hybridAdapter;
}

client.interceptors.request.use(
  async (config) => {
    // Auth is attached by `/api/backend` from the NextAuth JWT cookie.
    if (isRealApi) stripAuthorizationHeader(config.headers);
    stripDefaultJsonContentTypeForFormData(
      config.headers as Record<string, unknown>,
      config.data,
    );
    return config;
  },
  (error) => Promise.reject(error),
);

/** Shared with lib/api.ts — see sessionRedirect.ts for the extraction note. */
export {
  SIGN_IN_PATH,
  shouldRedirectToSignInOn401,
  signInHrefFor,
} from "./sessionRedirect";

client.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response) {
      // The request core already sent an expired session to sign-in.
      return Promise.reject(error.response);
    }
    if (error.code === "ECONNABORTED") {
      throw new Error(
        "Request timed out. The server may still be processing the upload — try again or check API connectivity.",
      );
    }
    if (error.request) {
      throw new Error(
        "Couldn't reach the server. Check your connection and try again.",
      );
    }
    throw new Error(
      "Something went wrong sending your request. Please try again.",
    );
  },
);

export default client;

export const fetcher = async (args: string | [string, AxiosRequestConfig]) => {
  const [url, config] = Array.isArray(args) ? args : [args];
  const res = await client.get(url, { ...config });
  return res.data;
};

export const fetcherPost = async (
  args: string | [string, AxiosRequestConfig],
) => {
  const [url, config] = Array.isArray(args) ? args : [args];
  const res = await client.post(url, { ...config });
  return res.data;
};

export const fetcherPut = async (
  args: string | [string, AxiosRequestConfig],
) => {
  const [url, config] = Array.isArray(args) ? args : [args];
  const res = await client.put(url, { ...config });
  return res.data;
};
