import {
  bindSupportAiTools,
  SUPPORT_AI_TOOLS,
  UnknownToolError,
} from './support-ai-tools';

const MEMBER = '68bf99fed9667685c1637607';

function setup(memberId: string | null = MEMBER) {
  const lookups = {
    orders: jest.fn().mockResolvedValue([{ shop: 'Shopee' }]),
    claims: jest.fn().mockResolvedValue([]),
    withdrawals: jest.fn().mockResolvedValue([]),
  };
  const run = bindSupportAiTools({
    memberId,
    lookups,
    facts: () => ({
      today: '2026-12-01',
      facts: [],
      not_confirmed: [],
      support_hours: null,
    }),
    knownIssues: () => [{ id: 'x' }],
  });
  return { run, lookups };
}

describe('support AI tools', () => {
  it('defines strict, read-only tools that never take a member id', () => {
    for (const tool of SUPPORT_AI_TOOLS) {
      expect(tool.strict).toBe(true);
      expect(JSON.stringify(tool.input_schema)).not.toMatch(/member|user_?id/i);
    }
  });

  it('runs a lookup for the bound member only, cleaning the model input', async () => {
    const { run, lookups } = setup();
    await run('list_member_orders', {
      shop: ' Shopee ',
      status: 'paid',
      purchased_from: '2026-11-01',
      purchased_to: 'last week',
      member: 'someone-else',
    });
    expect(lookups.orders).toHaveBeenCalledWith(MEMBER, {
      shop: 'Shopee',
      status: null,
      purchasedFrom: '2026-11-01',
      purchasedTo: null,
    });
    await run('list_member_claims', { status: 'in_review' });
    expect(lookups.claims).toHaveBeenCalledWith(MEMBER, 'in_review');
  });

  it('answers linked: false and reads nothing when the thread has no member', async () => {
    const { run, lookups } = setup(null);
    expect(await run('list_member_withdrawals', {})).toEqual({ linked: false });
    expect(await run('list_member_orders', {})).toEqual({ linked: false });
    expect(lookups.withdrawals).not.toHaveBeenCalled();
    expect(lookups.orders).not.toHaveBeenCalled();
    // Facts need no member.
    expect(await run('list_known_issues', {})).toEqual([{ id: 'x' }]);
  });

  it('refuses a tool it does not know', async () => {
    const { run } = setup();
    await expect(run('approve_withdrawal', {})).rejects.toBeInstanceOf(
      UnknownToolError,
    );
  });
});
