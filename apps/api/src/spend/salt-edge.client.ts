const SALT_EDGE_API = 'https://www.saltedge.com/api/v6';

export type SaltEdgeConnectResult = {
  connect_url: string;
  customer_id: string;
  expires_at?: string;
};

export type SaltEdgeTransaction = {
  id: string;
  amount: number;
  currency_code?: string;
  description?: string;
  made_on?: string;
  extra?: { merchant?: string; payee?: string };
};

export function saltEdgeConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(env.SALT_EDGE_APP_ID?.trim() && env.SALT_EDGE_SECRET?.trim());
}

export class SaltEdgeClient {
  constructor(
    private readonly appId = process.env.SALT_EDGE_APP_ID?.trim() ?? '',
    private readonly secret = process.env.SALT_EDGE_SECRET?.trim() ?? '',
  ) {}

  isConfigured(): boolean {
    return Boolean(this.appId && this.secret);
  }

  async createCustomer(identifier: string): Promise<string> {
    const body = await this.request<{ data: { id: string | number } }>(
      'POST',
      '/customers',
      { data: { identifier } },
    );
    return String(body.data.id);
  }

  async createConnectSession(input: {
    customerId: string;
    userId: string;
    returnTo: string;
  }): Promise<SaltEdgeConnectResult> {
    const body = await this.request<{
      data: { connect_url: string; customer_id: string; expires_at?: string };
    }>('POST', '/connections/connect', {
      data: {
        customer_id: input.customerId,
        consent: {
          scopes: ['accounts', 'transactions'],
          period_days: 90,
        },
        attempt: {
          fetch_scopes: ['accounts', 'transactions'],
          locale: 'th',
          store_credentials: false,
          return_to: input.returnTo,
          custom_fields: { user_id: input.userId },
        },
        widget: {
          allowed_countries: ['TH'],
          popular_providers_country: 'TH',
        },
        automatic_refresh: false,
        return_connection_id: true,
      },
    });
    return {
      connect_url: body.data.connect_url,
      customer_id: String(body.data.customer_id),
      expires_at: body.data.expires_at,
    };
  }

  async getConnection(connectionId: string): Promise<{
    id: string;
    customer_id: string;
    provider_code?: string;
    status?: string;
  } | null> {
    try {
      const body = await this.request<{
        data: {
          id: string | number;
          customer_id: string | number;
          provider_code?: string;
          status?: string;
        };
      }>('GET', `/connections/${encodeURIComponent(connectionId)}`);
      return {
        id: String(body.data.id),
        customer_id: String(body.data.customer_id),
        provider_code: body.data.provider_code,
        status: body.data.status,
      };
    } catch {
      return null;
    }
  }

  async listTransactions(connectionId: string): Promise<SaltEdgeTransaction[]> {
    const body = await this.request<{ data: SaltEdgeTransaction[] }>(
      'GET',
      `/transactions?connection_id=${encodeURIComponent(connectionId)}&per_page=250`,
    );
    return Array.isArray(body.data) ? body.data : [];
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    payload?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'App-id': this.appId,
      Secret: this.secret,
    };
    const init: RequestInit = { method, headers };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload ?? {});
    }
    const response = await fetch(`${SALT_EDGE_API}${path}`, init);
    if (!response.ok) {
      throw new Error(`saltedge_${response.status}`);
    }
    return (await response.json()) as T;
  }
}
