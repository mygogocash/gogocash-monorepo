import 'reflect-metadata';
import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import {
  fakeMongoRateLimitStore,
  laterTickMemoryStore,
} from 'src/test-support/async-rate-limit-stores';
import {
  isThenable,
  MemoryRateLimitHitStore,
  type RateLimitHitStore,
  setSharedRateLimitStore,
} from './rate-limit.store';
import {
  WEBMCP_CALLS_PER_TOOL_PER_MINUTE,
  WebMcpBudgetGuard,
} from './webmcp-budget.guard';

/**
 * #5706 L1: the admin's browser agent spends one budget per admin and per
 * read route, held by the API, so it holds across tabs, page loads and API
 * replicas (the in-page budget only holds within one page load of one tab).
 * A request without `x-admin-agent` is a page read: it passes untouched and
 * spends nothing. The guard only ever lets a request through or refuses it.
 */

type Req = {
  route?: { path?: string };
  headers: Record<string, string | string[] | undefined>;
  user?: { sub?: unknown; role?: unknown; session_channel?: unknown };
};

const BUDGET = WEBMCP_CALLS_PER_TOOL_PER_MINUTE;
/** The in-page budget (`apps/admin/src/lib/webmcp/callBudget.ts`). */
const PAGE_BUDGET = 20;
const AGENT = { [ADMIN_AGENT_HEADER]: 'webmcp' };
const START = Date.UTC(2026, 10, 7, 3, 0, 0);

function ctx(req: Req, setHeader = jest.fn()): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader }),
    }),
    getHandler: () => function findAll() {},
    getClass: () => class MissingOrdersController {},
  } as unknown as ExecutionContext;
}

function agentCall(
  overrides: Partial<Req> = {},
  headers: Req['headers'] = AGENT,
): Req {
  return {
    route: { path: '/admin/missing-orders' },
    headers,
    user: { sub: 'admin-1', role: 'viewer' },
    ...overrides,
  };
}

/** A remote Admin MCP session's call: no header, the token's channel. */
function mcpSessionCall(sub = 'admin-1'): Req {
  return agentCall(
    { user: { sub, role: 'viewer', session_channel: 'mcp' } },
    {},
  );
}

async function passes(guard: WebMcpBudgetGuard, req: Req): Promise<boolean> {
  return Promise.resolve(guard.canActivate(ctx(req)));
}

async function refusal(
  guard: WebMcpBudgetGuard,
  req: Req,
  setHeader = jest.fn(),
): Promise<HttpException> {
  try {
    await Promise.resolve(guard.canActivate(ctx(req, setHeader)));
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('the call was let through');
}

describe('WebMcpBudgetGuard (#5706 L1)', () => {
  let now = START;
  const savedEnv = {
    E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
    NODE_ENV: process.env.NODE_ENV,
  };

  beforeEach(() => {
    now = START;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    delete process.env.E2E_DISABLE_RATE_LIMIT;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    setSharedRateLimitStore(undefined);
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const freshGuard = () => new WebMcpBudgetGuard(new Reflector());

  it("is the in-page budget's 20 calls a minute per tool, plus 2 calls of headroom", () => {
    expect(BUDGET).toBe(PAGE_BUDGET + 2);
  });

  it(`lets ${BUDGET} agent calls to a route through in a minute, and refuses the next with 429 RATE_LIMITED and the wait`, async () => {
    const guard = freshGuard();
    for (let call = 1; call <= BUDGET; call += 1) {
      now = START + call * 1_000;
      await expect(passes(guard, agentCall())).resolves.toBe(true);
    }

    now = START + 30_000;
    const setHeader = jest.fn();
    const refused = await refusal(guard, agentCall(), setHeader);

    expect(refused.getStatus()).toBe(429);
    expect(refused.getResponse()).toMatchObject({
      code: 'RATE_LIMITED',
      bucket: 'webmcp-admin',
      // The first call leaves the minute at START + 61 s.
      retry_after_seconds: 31,
    });
    expect(setHeader).toHaveBeenCalledWith('Retry-After', 31);
  });

  it('never refuses one tab that keeps the page budget when its first call reaches the API last (#5706 review r1 L3)', async () => {
    // The page counts a call when it sends it, the API when it arrives. One
    // tab sends a call a second (at most 2 run at once); call 1 takes 3 s to
    // arrive, the others 100 ms. Call 21 goes out the moment call 1's send
    // leaves the page's minute, and arrives while call 1 is still in the
    // API's.
    const sends = [
      ...Array.from({ length: PAGE_BUDGET }, (_, i) => i * 1_000),
      60_000,
      61_000,
      62_000,
      63_000,
    ];
    const arrivals = sends
      .map((sent, i) => sent + (i === 0 ? 3_000 : 100))
      .sort((a, b) => a - b);
    const guard = freshGuard();

    for (const arrived of arrivals) {
      now = START + arrived;
      await expect(passes(guard, agentCall())).resolves.toBe(true);
    }
  });

  it('frees a call when the oldest leaves the minute', async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      await passes(guard, agentCall());
    }
    await refusal(guard, agentCall());

    now = START + 60_000;
    await expect(passes(guard, agentCall())).resolves.toBe(true);
  });

  it('never touches a page read: no header passes even after the agent spent its budget, and spends nothing', async () => {
    const guard = freshGuard();
    for (let call = 0; call < 50; call += 1) {
      await expect(passes(guard, agentCall({}, {}))).resolves.toBe(true);
    }
    for (let call = 0; call < BUDGET; call += 1) {
      await expect(passes(guard, agentCall())).resolves.toBe(true);
    }
    await refusal(guard, agentCall());
    await expect(passes(guard, agentCall({}, {}))).resolves.toBe(true);
    await expect(
      passes(guard, agentCall({}, { [ADMIN_AGENT_HEADER]: '' })),
    ).resolves.toBe(true);
  });

  it('budgets any request that names an agent, in any spelling: the header can only cost, never buy', async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      const spelling = ['webmcp', 'WebMCP', 'other-agent'][call % 3];
      await passes(guard, agentCall({}, { [ADMIN_AGENT_HEADER]: spelling }));
    }
    await refusal(guard, agentCall({}, { [ADMIN_AGENT_HEADER]: ['webmcp'] }));
  });

  it('budgets a remote Admin MCP session that sends no header: the channel comes from the signed token (#5706 review r1 L2)', async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      await expect(passes(guard, mcpSessionCall())).resolves.toBe(true);
    }

    const refused = await refusal(guard, mcpSessionCall());

    expect(refused.getStatus()).toBe(429);
    expect(refused.getResponse()).toMatchObject({
      code: 'RATE_LIMITED',
      bucket: 'webmcp-admin',
    });
    // A web session without the header is still a page read.
    await expect(
      passes(
        guard,
        agentCall(
          { user: { sub: 'admin-1', role: 'viewer', session_channel: 'web' } },
          {},
        ),
      ),
    ).resolves.toBe(true);
    // Another admin's MCP session keeps its own budget.
    await expect(passes(guard, mcpSessionCall('admin-2'))).resolves.toBe(true);
  });

  it("spends one budget for all of an admin's agents: the in-page agent and a remote MCP session share it", async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      await passes(guard, call % 2 === 0 ? agentCall() : mcpSessionCall());
    }

    await refusal(guard, agentCall());
    await refusal(guard, mcpSessionCall());
  });

  it('keeps one budget per admin: another admin is not held up', async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      await passes(guard, agentCall());
    }
    await refusal(guard, agentCall());

    await expect(
      passes(guard, agentCall({ user: { sub: 'admin-2', role: 'viewer' } })),
    ).resolves.toBe(true);
  });

  it('keeps one budget per tool: another read route is not held up', async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      await passes(guard, agentCall());
    }
    await refusal(guard, agentCall());

    await expect(
      passes(guard, agentCall({ route: { path: '/admin/withdraw-all' } })),
    ).resolves.toBe(true);
  });

  it('holds across guard instances that share the store, as API replicas share the Mongo budget', async () => {
    setSharedRateLimitStore(new MemoryRateLimitHitStore());
    const replicas = [freshGuard(), freshGuard()];
    for (let call = 0; call < BUDGET; call += 1) {
      await passes(replicas[call % 2], agentCall());
    }
    await refusal(replicas[0], agentCall());
    await refusal(replicas[1], agentCall());
  });

  it('puts agent calls with no signed-in admin into one shared budget per route, never an unlimited one', async () => {
    const guard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      const user = call % 2 === 0 ? undefined : { sub: '   ' };
      await passes(guard, agentCall({ user }));
    }
    await refusal(guard, agentCall({ user: undefined }));
  });

  it('grants nothing: it leaves the request and its admin as they were', async () => {
    const guard = freshGuard();
    const req = agentCall();
    const before = JSON.parse(JSON.stringify(req)) as Req;

    await passes(guard, req);

    expect(req).toEqual(before);
  });

  it('honours the local E2E switch outside production only', async () => {
    const guard = freshGuard();
    process.env.E2E_DISABLE_RATE_LIMIT = '1';
    process.env.NODE_ENV = 'test';
    for (let call = 0; call < BUDGET + 5; call += 1) {
      await expect(passes(guard, agentCall())).resolves.toBe(true);
    }

    process.env.NODE_ENV = 'production';
    const prodGuard = freshGuard();
    for (let call = 0; call < BUDGET; call += 1) {
      await passes(prodGuard, agentCall());
    }
    await refusal(prodGuard, agentCall());
  });

  /**
   * #5706 review r1 M1: production's store answers with a Promise, so the
   * guard's async branch is the one that refuses in production. Every case
   * above meets the in-memory store, which answers at once.
   */
  describe.each<[string, () => RateLimitHitStore]>([
    ['the in-memory budget answered on a later tick', laterTickMemoryStore],
    [
      'the production MongoRateLimitHitStore over a fake collection',
      fakeMongoRateLimitStore,
    ],
  ])('on an async store, as production answers: %s', (_name, makeStore) => {
    let store: RateLimitHitStore;
    beforeEach(() => {
      store = makeStore();
      setSharedRateLimitStore(store);
    });

    it('answers an agent call with a Promise, so the production branch is the one under test', async () => {
      const answer = freshGuard().canActivate(ctx(agentCall()));

      expect(isThenable(answer)).toBe(true);
      await expect(answer).resolves.toBe(true);
    });

    it(`lets ${BUDGET} agent calls through, and refuses the next with 429 RATE_LIMITED, bucket webmcp-admin and the wait`, async () => {
      const guard = freshGuard();
      for (let call = 1; call <= BUDGET; call += 1) {
        now = START + call * 1_000;
        await expect(passes(guard, agentCall())).resolves.toBe(true);
      }

      now = START + 30_000;
      const setHeader = jest.fn();
      const refused = await refusal(guard, agentCall(), setHeader);

      expect(refused.getStatus()).toBe(429);
      expect(refused.getResponse()).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'webmcp-admin',
        retry_after_seconds: 31,
      });
      expect(setHeader).toHaveBeenCalledWith('Retry-After', 31);
    });

    it('never touches a page read: it passes at once, with no store call, even after the agent is refused', async () => {
      const guard = freshGuard();
      for (let call = 0; call < BUDGET; call += 1) {
        await passes(guard, agentCall());
      }
      await refusal(guard, agentCall());
      const consume = jest.spyOn(store, 'tryConsume');

      for (let call = 0; call < 30; call += 1) {
        expect(guard.canActivate(ctx(agentCall({}, {})))).toBe(true);
      }
      expect(consume).not.toHaveBeenCalled();
    });

    it("keeps another admin's own budget", async () => {
      const guard = freshGuard();
      for (let call = 0; call < BUDGET; call += 1) {
        await passes(guard, agentCall());
      }
      await refusal(guard, agentCall());

      await expect(
        passes(guard, agentCall({ user: { sub: 'admin-2', role: 'viewer' } })),
      ).resolves.toBe(true);
    });

    it('budgets a remote Admin MCP session with no header', async () => {
      const guard = freshGuard();
      for (let call = 0; call < BUDGET; call += 1) {
        await passes(guard, mcpSessionCall());
      }

      const refused = await refusal(guard, mcpSessionCall());
      expect(refused.getResponse()).toMatchObject({ bucket: 'webmcp-admin' });
    });

    it(`lets exactly ${BUDGET} through when three tabs send at once to two replicas`, async () => {
      const replicas = [freshGuard(), freshGuard()];
      const settled = await Promise.allSettled(
        Array.from({ length: BUDGET * 3 }, (_, call) =>
          passes(replicas[call % 2], agentCall()),
        ),
      );

      const served = settled.filter((s) => s.status === 'fulfilled');
      const refused = settled.flatMap((s) =>
        s.status === 'rejected' ? [s.reason as unknown] : [],
      );
      expect(served).toHaveLength(BUDGET);
      expect(refused).toHaveLength(BUDGET * 2);
      for (const reason of refused) {
        expect(reason).toBeInstanceOf(HttpException);
        expect((reason as HttpException).getStatus()).toBe(429);
      }
    });
  });
});
