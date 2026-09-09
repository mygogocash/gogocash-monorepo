export type AdminMcpClient = {
  request<T = unknown>(path: string, init?: RequestInit): Promise<T>;
};

export class AdminMcpApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AdminMcpApiError";
    this.status = status;
  }
}

export function createAdminMcpClient(options: {
  apiUrl: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}): AdminMcpClient {
  const baseUrl = options.apiUrl.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async request<T>(path: string, init: RequestInit = {}): Promise<T> {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.accessToken}`,
          ...(init.headers ?? {}),
        },
      });
      const body = await response.text();
      if (!response.ok) {
        throw new AdminMcpApiError(response.status, `HTTP ${response.status}`);
      }
      if (!body) return undefined as T;
      try {
        return JSON.parse(body) as T;
      } catch {
        throw new AdminMcpApiError(502, "Admin API returned invalid JSON.");
      }
    },
  };
}

export async function exchangeMcpSession(options: {
  apiUrl: string;
  accessJwt: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${options.apiUrl.replace(/\/$/, "")}/admin/session/mcp/exchange`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ accessToken: options.accessJwt }),
    },
  );
  if (!response.ok) {
    throw new AdminMcpApiError(
      response.status,
      `MCP exchange HTTP ${response.status}`,
    );
  }
  const body = await response.text();
  let parsed: { token?: unknown };
  try {
    parsed = JSON.parse(body) as { token?: unknown };
  } catch {
    throw new AdminMcpApiError(502, "MCP exchange returned invalid JSON.");
  }
  if (typeof parsed.token !== "string" || !parsed.token) {
    throw new AdminMcpApiError(502, "MCP exchange returned no access token.");
  }
  return parsed.token;
}
