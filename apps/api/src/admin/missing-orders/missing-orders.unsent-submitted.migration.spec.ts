import {
  moveUnsentSubmittedClaimsToNew,
  unsentSubmittedRunOptions,
  type UnsentSubmittedClaimsCollection,
} from './missing-orders.unsent-submitted.migration';

const NOW = new Date('2026-09-26T09:00:00.000Z');

function collectionWith(
  rows: Array<{ _id: string; status: string }>,
  modifiedCount = rows.length,
) {
  const toArray = jest.fn().mockResolvedValue(rows);
  const collection = {
    find: jest.fn().mockReturnValue({ toArray }),
    updateMany: jest
      .fn()
      .mockResolvedValue({ matchedCount: modifiedCount, modifiedCount }),
  };
  return collection as typeof collection & UnsentSubmittedClaimsCollection;
}

const UNSENT_FILTER = {
  status: { $in: ['under_review', 'investigating'] },
  partner_submitted_at: null,
};

describe('moveUnsentSubmittedClaimsToNew', () => {
  it('given a dry run > then lists the claims it would move and changes nothing', async () => {
    const collection = collectionWith([
      { _id: 'claim-1', status: 'under_review' },
      { _id: 'claim-2', status: 'investigating' },
    ]);

    const report = await moveUnsentSubmittedClaimsToNew(collection, {
      apply: false,
      now: NOW,
    });

    expect(report).toEqual({
      apply: false,
      matched: 2,
      moved: 0,
      affected: [
        { id: 'claim-1', previous_status: 'under_review' },
        { id: 'claim-2', previous_status: 'investigating' },
      ],
    });
    // Only Submitted-looking claims with no record of being sent.
    expect(collection.find).toHaveBeenCalledWith(UNSENT_FILTER, {
      projection: { _id: 1, status: 1 },
    });
    expect(collection.updateMany).not.toHaveBeenCalled();
  });

  it('given apply > then moves exactly those claims back to New, re-checking each is still unsent', async () => {
    const collection = collectionWith([
      { _id: 'claim-1', status: 'under_review' },
      { _id: 'claim-2', status: 'investigating' },
    ]);

    const report = await moveUnsentSubmittedClaimsToNew(collection, {
      apply: true,
      now: NOW,
    });

    expect(collection.updateMany).toHaveBeenCalledWith(
      { ...UNSENT_FILTER, _id: { $in: ['claim-1', 'claim-2'] } },
      { $set: { status: 'pending', updatedAt: NOW } },
    );
    expect(report).toMatchObject({ apply: true, matched: 2, moved: 2 });
  });

  it('given a claim was submitted between the count and the move > then reports fewer moved than found', async () => {
    const collection = collectionWith(
      [
        { _id: 'claim-1', status: 'under_review' },
        { _id: 'claim-2', status: 'under_review' },
      ],
      1,
    );

    const report = await moveUnsentSubmittedClaimsToNew(collection, {
      apply: true,
      now: NOW,
    });

    expect(report).toMatchObject({ matched: 2, moved: 1 });
  });

  it('given nothing to move > then apply writes nothing', async () => {
    const collection = collectionWith([]);

    const report = await moveUnsentSubmittedClaimsToNew(collection, {
      apply: true,
      now: NOW,
    });

    expect(report).toEqual({ apply: true, matched: 0, moved: 0, affected: [] });
    expect(collection.updateMany).not.toHaveBeenCalled();
  });
});

describe('unsentSubmittedRunOptions', () => {
  const uri =
    'mongodb+srv://ops:s3cret@cluster0.example.net/gogocash?retryWrites=true';

  it('given no flags > then only counts', () => {
    expect(unsentSubmittedRunOptions([], uri)).toEqual({
      apply: false,
      target: 'cluster0.example.net/gogocash',
    });
  });

  it('given apply without naming the database > then refuses', () => {
    expect(() => unsentSubmittedRunOptions(['--apply'], uri)).toThrow(
      'Apply requires --confirm-target=cluster0.example.net/gogocash.',
    );
  });

  it('given apply naming a different database > then refuses', () => {
    expect(() =>
      unsentSubmittedRunOptions(
        ['--apply', '--confirm-target=cluster0.example.net/staging'],
        uri,
      ),
    ).toThrow('Apply requires --confirm-target=cluster0.example.net/gogocash.');
  });

  it('given apply naming this database > then applies', () => {
    expect(
      unsentSubmittedRunOptions(
        ['--apply', '--confirm-target=cluster0.example.net/gogocash'],
        uri,
      ),
    ).toEqual({ apply: true, target: 'cluster0.example.net/gogocash' });
  });

  it('given a connection with no database name > then refuses to apply', () => {
    expect(() =>
      unsentSubmittedRunOptions(
        ['--apply', '--confirm-target=cluster0.example.net/test'],
        'mongodb+srv://ops:s3cret@cluster0.example.net/',
      ),
    ).toThrow('explicit database name');
  });

  it('given the counting-only command with apply added > then refuses', () => {
    expect(() =>
      unsentSubmittedRunOptions(
        [
          '--dry-run',
          '--apply',
          '--confirm-target=cluster0.example.net/gogocash',
        ],
        uri,
      ),
    ).toThrow('Choose --apply or --dry-run, not both.');
  });

  it('given any run > then never repeats the password', () => {
    const options = unsentSubmittedRunOptions([], uri);
    expect(JSON.stringify(options)).not.toContain('s3cret');
  });
});
