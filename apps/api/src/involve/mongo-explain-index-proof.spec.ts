import { selectedPlanUsesNamedIxscan } from './mongo-explain-index-proof';

const INDEX_NAME = 'deeplink_owner_offer_merchant_v1';

describe('selectedPlanUsesNamedIxscan', () => {
  it('accepts the named IXSCAN in the winning query plan', () => {
    expect(
      selectedPlanUsesNamedIxscan(
        {
          queryPlanner: {
            winningPlan: {
              stage: 'FETCH',
              inputStage: { stage: 'IXSCAN', indexName: INDEX_NAME },
            },
            rejectedPlans: [{ stage: 'COLLSCAN' }],
          },
        },
        INDEX_NAME,
      ),
    ).toBe(true);
  });

  it('accepts the named IXSCAN in the winning execution stage', () => {
    expect(
      selectedPlanUsesNamedIxscan(
        {
          queryPlanner: { winningPlan: { stage: 'COLLSCAN' } },
          executionStats: {
            executionStages: {
              stage: 'UPDATE',
              inputStage: { stage: 'IXSCAN', indexName: INDEX_NAME },
            },
          },
        },
        INDEX_NAME,
      ),
    ).toBe(true);
  });

  it('rejects an IXSCAN that appears only in rejectedPlans', () => {
    expect(
      selectedPlanUsesNamedIxscan(
        {
          queryPlanner: {
            winningPlan: { stage: 'COLLSCAN' },
            rejectedPlans: [{ stage: 'IXSCAN', indexName: INDEX_NAME }],
          },
          executionStats: { executionStages: { stage: 'COLLSCAN' } },
        },
        INDEX_NAME,
      ),
    ).toBe(false);
  });

  it('ignores nested rejectedPlans even inside a selected-plan envelope', () => {
    expect(
      selectedPlanUsesNamedIxscan(
        {
          queryPlanner: {
            winningPlan: {
              stage: 'FETCH',
              rejectedPlans: [{ stage: 'IXSCAN', indexName: INDEX_NAME }],
            },
          },
        },
        INDEX_NAME,
      ),
    ).toBe(false);
  });
});
