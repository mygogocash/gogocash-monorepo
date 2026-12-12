/**
 * Cloudflare Worker entry for Admin MCP.
 *
 * When Access-for-SaaS secrets are set, this Worker is the MCP OAuth server
 * (Cursor talks to /authorize /token /register /mcp) and an OAuth client of
 * Access. After login, OAuthProvider calls the MCP handler with the Access JWT
 * in ctx.props — never JWT_ADMIN_SECRET.
 *
 * Every POST /mcp verifies that Access JWT (RS256, iss, aud, exp/nbf) before
 * the Railway session cache or exchange. Until those secrets exist, POST /mcp
 * still accepts a presented Access JWT Bearer for local wrangler dev and
 * Railway JWKS remains the live gate.
 */
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import {
  handleAccessOAuthRequest,
  hasAccessOAuthConfig,
  type AccessOAuthEnv,
} from "./access-oauth.js";
import { checkClientRegistration } from "./client-registration.js";
import { handleAdminMcpHttp, type AdminMcpWorkerEnv } from "./http.js";

export type AdminMcpCloudflareEnv = AdminMcpWorkerEnv & AccessOAuthEnv;

type OauthExecutionContext = ExecutionContext & {
  props?: { accessToken?: string; email?: string };
};

const mcpApiHandler = {
  fetch(
    request: Request,
    env: AdminMcpCloudflareEnv,
    ctx: OauthExecutionContext,
  ): Promise<Response> {
    return handleAdminMcpHttp(request, {
      env,
      accessJwt: ctx.props?.accessToken,
      operatorEmail: ctx.props?.email,
    });
  },
};

const accessOAuthHandler = {
  fetch(request: Request, env: AdminMcpCloudflareEnv): Promise<Response> {
    return handleAccessOAuthRequest(request, env);
  },
};

function oauthProvider() {
  return new OAuthProvider({
    apiRoute: "/mcp",
    apiHandler: mcpApiHandler,
    defaultHandler: accessOAuthHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    // No consent screen sits in front of Access, so only redirects that cannot
    // reach a third-party web origin may register (client-registration.ts).
    clientRegistrationCallback: checkClientRegistration,
    // Since 1.2.0 the provider refuses private-use redirect schemes unless this
    // is set. It keeps the native-app schemes checkClientRegistration accepts
    // (cursor:, vscode:, vscode-insiders:, reverse-DNS) usable; that callback
    // and the /authorize check in access-oauth.ts stay the allowlist.
    allowPrivateUseRedirectUris: true,
    accessTokenTTL: 900,
    refreshTokenTTL: 0,
    resourceMetadata: {
      resource: "https://mcp-admin-preview.gogocash.co/mcp",
      resource_name: "GoGoCash Admin MCP",
    },
  });
}

export default {
  fetch(
    request: Request,
    env: AdminMcpCloudflareEnv,
    ctx: OauthExecutionContext,
  ): Promise<Response> {
    if (hasAccessOAuthConfig(env)) {
      return oauthProvider().fetch(request, env, ctx);
    }
    return handleAdminMcpHttp(request, { env });
  },
};
