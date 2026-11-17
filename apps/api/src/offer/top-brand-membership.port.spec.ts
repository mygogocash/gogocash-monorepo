import { inspect } from 'node:util';

import { BadRequestException, Logger } from '@nestjs/common';

import {
  mirrorTopBrandExtraStore,
  mirrorTopBrandExtraStoreFlags,
  syncOfferTopBrandMembership,
  syncTopBrandMembership,
} from './top-brand-membership';
import type { TopBrandMembershipPort } from './top-brand-membership.port';

/**
 * The membership rules over a stand-in port (#6463 Part 6), in CI. The
 * shared contract runs the same rules over a real store on a real MongoDB;
 * this file holds what only a stand-in can show: which port methods a rule
 * calls, in what order, with which arguments, and that a failing step reaches
 * the caller as itself, with the steps after it never sent.
 */

const A = '665f0c0ffee0000000000a01';
const B = '665f0c0ffee0000000000a02';
const C = '665f0c0ffee0000000000a03';
const LIMIT =
  'Top brands is limited to 30 offers. Remove one from Top brands setup before enabling Top Brand.';

const list = (...ids: string[]) =>
  ids.map((offerId) => ({ offerId, cashback: '' }));
const filler = (n: number) =>
  list(
    ...Array.from(
      { length: n },
      (_, i) => `665f0c0ffee00000000b${i.toString(16).padStart(4, '0')}`,
    ),
  );

function stubPort() {
  const port = {
    findLists: jest.fn(),
    removeOffer: jest.fn().mockResolvedValue(undefined),
    replaceLists: jest.fn().mockResolvedValue(undefined),
    setExtraStoreMembers: jest.fn().mockResolvedValue(undefined),
  };
  return { port, asPort: port as unknown as TopBrandMembershipPort };
}

describe('syncTopBrandMembership over a stand-in port', () => {
  it('does nothing at all for a blank id, enabled or not', async () => {
    const { port, asPort } = stubPort();

    await syncTopBrandMembership(asPort, '  ', true);
    await syncTopBrandMembership(asPort, '', false);
    await syncTopBrandMembership(asPort, undefined as never, true);

    expect(port.findLists).not.toHaveBeenCalled();
    expect(port.removeOffer).not.toHaveBeenCalled();
    expect(port.replaceLists).not.toHaveBeenCalled();
  });

  it('disabling pulls the trimmed id and never reads or writes the lists', async () => {
    const { port, asPort } = stubPort();

    await syncTopBrandMembership(asPort, ` ${A} `, false);

    expect(port.removeOffer).toHaveBeenCalledTimes(1);
    expect(port.removeOffer).toHaveBeenCalledWith(A);
    expect(port.findLists).not.toHaveBeenCalled();
    expect(port.replaceLists).not.toHaveBeenCalled();
  });

  it('enabling reads once, then replaces the three lists once, with the trimmed id appended', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({
      brands: list(A),
      brandsDesktop: list(A),
      brandsMobile: list(A),
    });

    await syncTopBrandMembership(asPort, ` ${B} `, true);

    expect(port.findLists).toHaveBeenCalledTimes(1);
    expect(port.replaceLists).toHaveBeenCalledTimes(1);
    expect(port.replaceLists).toHaveBeenCalledWith({
      brands: list(A, B),
      brandsDesktop: list(A, B),
      brandsMobile: list(A, B),
    });
    expect(port.removeOffer).not.toHaveBeenCalled();
  });

  it('writes the legacy brands list from the desktop list, never from the mobile one', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({
      brands: list(A),
      brandsDesktop: list(A, C),
      brandsMobile: list(A),
    });

    await syncTopBrandMembership(asPort, B, true);

    expect(port.replaceLists).toHaveBeenCalledWith({
      brands: list(A, C, B),
      brandsDesktop: list(A, C, B),
      brandsMobile: list(A, B),
    });
  });

  it('reads a device list the document never held from brands, and keeps one stored empty empty', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValueOnce({ brands: list(A) });
    port.findLists.mockResolvedValueOnce({
      brands: list(A, C),
      brandsDesktop: [],
      brandsMobile: list(A),
    });

    await syncTopBrandMembership(asPort, B, true);
    await syncTopBrandMembership(asPort, B, true);

    expect(port.replaceLists.mock.calls[0][0]).toEqual({
      brands: list(A, B),
      brandsDesktop: list(A, B),
      brandsMobile: list(A, B),
    });
    expect(port.replaceLists.mock.calls[1][0]).toEqual({
      brands: list(B),
      brandsDesktop: list(B),
      brandsMobile: list(A, B),
    });
  });

  it('enabling with no stored config replaces the lists with the offer alone', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue(null);

    await syncTopBrandMembership(asPort, A, true);

    expect(port.replaceLists).toHaveBeenCalledWith({
      brands: list(A),
      brandsDesktop: list(A),
      brandsMobile: list(A),
    });
  });

  it('enabling an offer both device lists hold sends no write', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({
      brandsDesktop: list(A),
      brandsMobile: list(A),
    });

    await syncTopBrandMembership(asPort, A, true);

    expect(port.replaceLists).not.toHaveBeenCalled();
  });

  it('refuses a full desktop list with the limit message, sending no write', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({
      brandsDesktop: filler(30),
      brandsMobile: filler(1),
    });

    const refusal = syncTopBrandMembership(asPort, A, true);

    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toThrow(new BadRequestException(LIMIT));
    expect(port.replaceLists).not.toHaveBeenCalled();
  });

  it('refuses a full mobile list with the limit message, sending no write', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({
      brandsDesktop: filler(1),
      brandsMobile: filler(30),
    });

    const refusal = syncTopBrandMembership(asPort, A, true);

    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toThrow(new BadRequestException(LIMIT));
    expect(port.replaceLists).not.toHaveBeenCalled();
  });

  it('accepts the 30th offer into lists of 29', async () => {
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({
      brandsDesktop: filler(29),
      brandsMobile: filler(29),
    });

    await syncTopBrandMembership(asPort, A, true);

    const written = port.replaceLists.mock.calls[0][0] as {
      brandsDesktop: unknown[];
      brandsMobile: unknown[];
    };
    expect(written.brandsDesktop).toHaveLength(30);
    expect(written.brandsMobile).toHaveLength(30);
  });

  it('lets mobile take an offer a full desktop list already holds, and leaves desktop as it is', async () => {
    const { port, asPort } = stubPort();
    const desktop = [...filler(29), ...list(A)];
    port.findLists.mockResolvedValue({
      brandsDesktop: desktop,
      brandsMobile: filler(3),
    });

    await syncTopBrandMembership(asPort, A, true);

    expect(port.replaceLists).toHaveBeenCalledWith({
      brands: desktop,
      brandsDesktop: desktop,
      brandsMobile: [...filler(3), ...list(A)],
    });
  });

  it('lets desktop take an offer a full mobile list already holds, and leaves mobile as it is', async () => {
    const { port, asPort } = stubPort();
    const mobile = [...filler(29), ...list(A)];
    port.findLists.mockResolvedValue({
      brandsDesktop: filler(3),
      brandsMobile: mobile,
    });

    await syncTopBrandMembership(asPort, A, true);

    expect(port.replaceLists).toHaveBeenCalledWith({
      brands: [...filler(3), ...list(A)],
      brandsDesktop: [...filler(3), ...list(A)],
      brandsMobile: mobile,
    });
  });

  it('lets a failed read reach the caller as itself, and writes nothing', async () => {
    const { port, asPort } = stubPort();
    const failure = new Error('store down');
    port.findLists.mockRejectedValue(failure);

    await expect(syncTopBrandMembership(asPort, A, true)).rejects.toBe(failure);

    expect(port.replaceLists).not.toHaveBeenCalled();
  });

  it('lets a failed write reach the caller as itself', async () => {
    const { port, asPort } = stubPort();
    const failure = new Error('store down');
    port.findLists.mockResolvedValue(null);
    port.replaceLists.mockRejectedValue(failure);

    await expect(syncTopBrandMembership(asPort, A, true)).rejects.toBe(failure);
  });

  it('lets a failed pull reach the caller as itself', async () => {
    const { port, asPort } = stubPort();
    const failure = new Error('store down');
    port.removeOffer.mockRejectedValue(failure);

    await expect(syncTopBrandMembership(asPort, A, false)).rejects.toBe(
      failure,
    );
  });
});

describe('mirrorTopBrandExtraStore over a stand-in port', () => {
  it('hands the port the ids trimmed and counted once, in first-seen order, in one call', async () => {
    const { port, asPort } = stubPort();

    await mirrorTopBrandExtraStore(asPort, [` ${A} `, A, B, ` ${B}`]);

    expect(port.setExtraStoreMembers).toHaveBeenCalledTimes(1);
    expect(port.setExtraStoreMembers).toHaveBeenCalledWith([A, B]);
  });

  it('hands the port an empty list when no id is named', async () => {
    const { port, asPort } = stubPort();

    await mirrorTopBrandExtraStore(asPort, []);

    expect(port.setExtraStoreMembers).toHaveBeenCalledWith([]);
  });

  it('lets a failed write reach the caller as itself', async () => {
    const { port, asPort } = stubPort();
    const failure = new Error('store down');
    port.setExtraStoreMembers.mockRejectedValue(failure);

    await expect(mirrorTopBrandExtraStore(asPort, [A])).rejects.toBe(failure);
  });
});

describe('the model-first bridge AdminService still calls', () => {
  it('syncOfferTopBrandMembership sends the model the same calls as before, with the Offer side never touched', async () => {
    const updateOne = jest.fn().mockResolvedValue({ acknowledged: true });
    const findOne = jest.fn().mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    });

    await syncOfferTopBrandMembership({ updateOne, findOne } as never, A, true);
    await syncOfferTopBrandMembership(
      { updateOne, findOne } as never,
      A,
      false,
    );

    expect(findOne).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledTimes(2);
    expect(updateOne.mock.calls[0][2]).toStrictEqual({ upsert: true });
    expect(updateOne.mock.calls[1]).toHaveLength(2);
  });

  it('mirrorTopBrandExtraStoreFlags sends the Offer model its two updateMany writes and never reaches for the config model', async () => {
    const exec = jest.fn().mockResolvedValue({ acknowledged: true });
    const updateMany = jest.fn().mockReturnValue({ exec });

    await mirrorTopBrandExtraStoreFlags({ updateMany } as never, [A, ` ${B} `]);

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[0][1]).toStrictEqual({
      $set: { extra_store: true },
    });
    expect(updateMany.mock.calls[1][1]).toStrictEqual({
      $set: { extra_store: false },
    });
  });

  it('hands a failure of the model to the caller as the same error', async () => {
    const failure = new Error('mongo down');
    const updateMany = jest.fn().mockReturnValue({
      exec: () => Promise.reject(failure),
    });

    await expect(
      mirrorTopBrandExtraStoreFlags({ updateMany } as never, [A]),
    ).rejects.toBe(failure);
  });
});

describe('logging through the rules and the bridge', () => {
  const NEST_LEVELS = [
    'log',
    'error',
    'warn',
    'debug',
    'verbose',
    'fatal',
  ] as const;
  const CONSOLE_METHODS = ['log', 'error', 'warn', 'info', 'debug'] as const;
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    spies = [
      ...NEST_LEVELS.map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(),
      ),
      ...NEST_LEVELS.map((level) =>
        jest.spyOn(Logger, level).mockImplementation(),
      ),
      ...CONSOLE_METHODS.map((method) =>
        jest.spyOn(console, method).mockImplementation(),
      ),
    ];
  });
  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
  });

  it('logs nothing at any level, on success, on a refusal or on a store failure that names a marker', async () => {
    const marker = 'MARKER-91c2-should-never-be-logged';
    const failure = new Error(`store down ${marker}`);
    const { port, asPort } = stubPort();
    port.findLists.mockResolvedValue({ brandsDesktop: filler(1) });
    await syncTopBrandMembership(asPort, A, true);
    await syncTopBrandMembership(asPort, A, false);
    await mirrorTopBrandExtraStore(asPort, [A, B]);
    port.findLists.mockResolvedValue({ brandsDesktop: filler(30) });
    await expect(syncTopBrandMembership(asPort, B, true)).rejects.toThrow(
      new BadRequestException(LIMIT),
    );
    port.findLists.mockRejectedValue(failure);
    port.removeOffer.mockRejectedValue(failure);
    port.setExtraStoreMembers.mockRejectedValue(failure);
    await expect(syncTopBrandMembership(asPort, A, true)).rejects.toBe(failure);
    await expect(syncTopBrandMembership(asPort, A, false)).rejects.toBe(
      failure,
    );
    await expect(mirrorTopBrandExtraStore(asPort, [A])).rejects.toBe(failure);
    const updateOne = jest.fn().mockRejectedValue(failure);
    await expect(
      syncOfferTopBrandMembership({ updateOne } as never, A, false),
    ).rejects.toBe(failure);

    const calls = spies.map((spy) => spy.mock.calls);
    expect(calls.flat()).toEqual([]);
    expect(inspect(calls, { depth: 10 })).not.toContain(marker);
  });
});
