import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  CartLineKey,
  CommerceCartPort,
  NewCartLine,
} from './commerce-cart.port';

/**
 * The contract every `CommerceCartPort` adapter keeps (#6464 Part K6). The
 * MongoDB adapter runs it on a real replica set, with the one-active-cart
 * index of `cart-active-index.migration.ts` built, and over the fake store; a
 * Postgres adapter runs the same suite, so they cannot drift. It pins what
 * the cart routes rely on and a recording cannot see on its own: which cart
 * is the member's, that a first read stores one cart even when two arrive
 * together, which lines a put or a removal touches, that two writes at the
 * same moment lose nothing, that a repeated write changes the cart once, that
 * a write never creates a cart, and that a store failure throws.
 *
 * Every read test stores a decoy before its target, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
export interface CommerceCartContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): CommerceCartPort;
  /** A second port over the same store, as a second API instance. */
  otherPort(): CommerceCartPort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): CommerceCartPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these carts as given, outside the port. */
  storeCarts(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Every stored cart, read outside the port, in ascending id order. */
  storedCarts(): Promise<Array<Record<string, unknown>>>;
}

const ROUNDS = 10;

const id = (n: number) =>
  new Types.ObjectId(`646406c00000000000000${String(n).padStart(3, '0')}`);
const productId = (n: number) =>
  new Types.ObjectId(`646406d00000000000000${String(n).padStart(3, '0')}`);
const member = (n: number) =>
  `0000000000000000006464${String(n).padStart(2, '0')}`;

const CREATED = new Date('2099-01-01T00:00:00.000Z');
const UPDATED = new Date('2099-02-01T00:00:00.000Z');

type StoredCart = Record<string, unknown> & { _id: Types.ObjectId };
type StoredLine = Record<string, unknown>;

/** A stored line, every field the schema stores. */
function storedLine(
  product: number,
  sku: string,
  quantity: number,
  unitAmount: number,
  fields: Record<string, unknown> = {},
): StoredLine {
  return {
    product_id: productId(product),
    variant_sku: sku,
    quantity,
    unit_amount: unitAmount,
    currency: 'THB',
    title: `Product ${product}`,
    image_url: `https://media.example.invalid/${product}.webp`,
    ...fields,
  };
}

/** A stored cart with every field the schema stores. */
function cart(
  n: number,
  userId: string,
  fields: Record<string, unknown> = {},
): StoredCart {
  return {
    _id: id(n),
    user_id: userId,
    items: [],
    currency: 'THB',
    subtotal_amount: 0,
    status: 'active',
    createdAt: CREATED,
    updatedAt: UPDATED,
    __v: 0,
    ...fields,
  };
}

/** A line as the service builds it from a request. */
function newLine(
  product: number,
  sku: string,
  quantity: number,
  unitAmount: number,
  fields: Partial<NewCartLine> = {},
): NewCartLine {
  return {
    product_id: productId(product),
    variant_sku: sku,
    quantity,
    unit_amount: unitAmount,
    currency: 'THB',
    title: `Product ${product}`,
    image_url: `https://media.example.invalid/${product}.webp`,
    ...fields,
  };
}

const key = (product: number, sku: string): CartLineKey => ({
  productId: productId(product).toHexString(),
  variantSku: sku,
});

const ids = (rows: ReadonlyArray<Record<string, unknown>>) =>
  rows.map((row) => String(row._id));

/** A row without `updatedAt`, which the store stamps on a write. */
function withoutUpdatedAt(row: object) {
  const { updatedAt: _updatedAt, ...rest } = row as Record<string, unknown>;
  return rest;
}

/** `variant_sku x quantity` for each line, in line order. */
function lines(row: { items?: unknown } | null | undefined): string[] {
  return ((row?.items as StoredLine[] | undefined) ?? []).map(
    (line) =>
      `${String(line.product_id)}:${String(line.variant_sku)}x${String(line.quantity)}`,
  );
}

const lineOf = (product: number, sku: string, quantity: number) =>
  `${productId(product).toHexString()}:${sku}x${quantity}`;

export function describeCommerceCartPortContract(
  name: string,
  makeHarness: () => CommerceCartContractHarness,
): void {
  describe(`CommerceCartPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    describe('findOrCreateActive', () => {
      it("answers the member's active cart as stored, as a plain row, never another member's or a cart that is not active, and stores nothing", async () => {
        const target = cart(4, member(1), {
          items: [storedLine(1, 'TEA-BOX', 2, 120)],
          subtotal_amount: 240,
          legacy_field: 'kept',
        });
        const stored = [
          cart(1, member(2)),
          cart(2, member(1), { status: 'converted' }),
          cart(3, member(1), { status: 'abandoned' }),
          target,
        ];
        await h.storeCarts(...stored);

        const row = await port().findOrCreateActive(member(1));

        expectPlainRow(row);
        expect(row).toEqual(target);
        expect(await h.storedCarts()).toEqual(stored);
      });

      it('answers the stored row with no default filled in for a field it lacks', async () => {
        const bare = { _id: id(1), user_id: member(1), status: 'active' };
        await h.storeCarts(bare);

        const row = await port().findOrCreateActive(member(1));

        expect(row).toEqual(bare);
      });

      it('compares the member id exactly', async () => {
        await h.storeCarts(cart(1, member(4)), cart(2, ` ${member(3)}`));

        const row = await port().findOrCreateActive(member(3));

        expect(String(row._id)).not.toBe(String(id(2)));
        expect(row.user_id).toBe(member(3));
        expect(await h.storedCarts()).toHaveLength(3);
      });

      it('stores an empty THB cart when the member has no active cart, and answers it as stored, as a plain row', async () => {
        await h.storeCarts(
          cart(1, member(2)),
          cart(2, member(1), { status: 'converted' }),
        );

        const row = await port().findOrCreateActive(member(1));

        expectPlainRow(row);
        expect(row).toEqual({
          _id: expect.any(Types.ObjectId),
          user_id: member(1),
          items: [],
          currency: 'THB',
          subtotal_amount: 0,
          status: 'active',
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          __v: 0,
        });
        expect(row.updatedAt).toEqual(row.createdAt);
        const after = await h.storedCarts();
        expect(after).toHaveLength(3);
        expect(
          after.find((stored) => String(stored._id) === String(row._id)),
        ).toEqual(row);
      });

      it('answers the same cart on a repeated call, and stores one cart', async () => {
        const first = await port().findOrCreateActive(member(1));
        const again = await port().findOrCreateActive(member(1));
        const fromOther = await h.otherPort().findOrCreateActive(member(1));

        expect(again).toEqual(first);
        expect(fromOther).toEqual(first);
        expect(ids(await h.storedCarts())).toEqual([String(first._id)]);
      });

      it('stores one cart and answers it to both when two first calls for one member arrive together', async () => {
        const wrong: string[] = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          const userId = member(round + 10);
          const [a, b] = await Promise.all([
            port().findOrCreateActive(userId),
            h.otherPort().findOrCreateActive(userId),
          ]);
          const active = (await h.storedCarts()).filter(
            (row) => row.user_id === userId && row.status === 'active',
          );
          if (String(a._id) !== String(b._id) || active.length !== 1) {
            wrong.push(
              `round ${round}: answers ${String(a._id)} ${String(b._id)}, ${active.length} active`,
            );
          }
        }
        expect(wrong).toEqual([]);
      });

      it('refuses an empty member id with a throw and stores nothing', async () => {
        await h.storeCarts(cart(1, member(1)));

        await expect(port().findOrCreateActive('')).rejects.toThrow(/user_id/);
        expect(await h.storedCarts()).toEqual([cart(1, member(1))]);
      });

      it('throws when the store fails', async () => {
        await h.storeCarts(cart(1, member(1)));

        await expect(port().findOrCreateActive(member(1))).resolves.toEqual(
          cart(1, member(1)),
        );
        await expect(
          h.brokenPort().findOrCreateActive(member(1)),
        ).rejects.toThrow();
        await expect(
          h.brokenPort().findOrCreateActive(member(2)),
        ).rejects.toThrow();
      });
    });

    describe('putLine', () => {
      it('replaces the line of that product and variant, appends it last, sets the currency and subtotal, and answers the cart after the write, as a plain row', async () => {
        const decoy = cart(1, member(2), {
          items: [storedLine(1, 'TEA-BOX', 9, 120)],
          subtotal_amount: 1080,
        });
        const target = cart(2, member(1), {
          items: [
            storedLine(1, 'TEA-BOX', 1, 120),
            storedLine(2, 'COFFEE-BAG', 2, 75),
          ],
          subtotal_amount: 270,
          legacy_field: 'kept',
        });
        await h.storeCarts(decoy, target);

        const updated = await port().putLine(
          id(2),
          key(1, 'TEA-BOX'),
          newLine(1, 'TEA-BOX', 3, 120, { currency: 'USD' }),
        );

        expectPlainRow(updated);
        const after = {
          ...target,
          items: [
            storedLine(2, 'COFFEE-BAG', 2, 75),
            storedLine(1, 'TEA-BOX', 3, 120, { currency: 'USD' }),
          ],
          currency: 'USD',
          subtotal_amount: 2 * 75 + 3 * 120,
        };
        expect(withoutUpdatedAt(updated!)).toEqual(withoutUpdatedAt(after));
        expect(updated!.updatedAt).toBeInstanceOf(Date);
        expect(updated!.updatedAt).not.toEqual(UPDATED);
        expect(await h.storedCarts()).toEqual([decoy, updated]);
      });

      it('keeps the line of another variant of the same product and of another product with the same variant SKU', async () => {
        await h.storeCarts(
          cart(1, member(1), {
            items: [
              storedLine(1, 'MUG-RED', 1, 90),
              storedLine(2, 'MUG-BLUE', 1, 10),
            ],
            subtotal_amount: 100,
          }),
        );

        const updated = await port().putLine(
          id(1),
          key(1, 'MUG-BLUE'),
          newLine(1, 'MUG-BLUE', 2, 95),
        );

        expect(lines(updated)).toEqual([
          lineOf(1, 'MUG-RED', 1),
          lineOf(2, 'MUG-BLUE', 1),
          lineOf(1, 'MUG-BLUE', 2),
        ]);
        expect(updated!.subtotal_amount).toBe(90 + 10 + 2 * 95);
      });

      it('matches the line by the key it is given, not by the new line', async () => {
        await h.storeCarts(
          cart(1, member(1), {
            items: [storedLine(1, 'TEA-BOX', 1, 120)],
            subtotal_amount: 120,
          }),
        );

        const updated = await port().putLine(
          id(1),
          { productId: productId(1).toHexString(), variantSku: ' TEA-BOX ' },
          newLine(1, ' TEA-BOX ', 2, 120),
        );

        expect(lines(updated)).toEqual([
          lineOf(1, 'TEA-BOX', 1),
          lineOf(1, 'TEA-BOX', 2),
        ]);
      });

      it('drops the line of the given key when the new line carries another SKU (an inactive variant falls back to the default SKU)', async () => {
        await h.storeCarts(
          cart(1, member(1), {
            items: [
              storedLine(1, 'TEA-BOX', 1, 120),
              storedLine(1, 'GONE-VARIANT', 1, 120),
            ],
            subtotal_amount: 240,
          }),
        );

        const updated = await port().putLine(
          id(1),
          key(1, 'GONE-VARIANT'),
          newLine(1, 'TEA-BOX', 3, 120),
        );

        expect(lines(updated)).toEqual([
          lineOf(1, 'TEA-BOX', 1),
          lineOf(1, 'TEA-BOX', 3),
        ]);
        expect(updated!.subtotal_amount).toBe(480);
      });

      it('casts the line as the cart schema does and stores a $-led title as written', async () => {
        await h.storeCarts(cart(1, member(1)));

        const updated = await port().putLine(
          id(1),
          key(1, 'TEA-BOX'),
          newLine(1, ' TEA-BOX ', 1, 50, {
            currency: 'thb',
            title: '  $items gift card  ',
            image_url: undefined,
          }),
        );

        const [line] = updated!.items as unknown as StoredLine[];
        expect(line).toEqual({
          product_id: productId(1),
          variant_sku: 'TEA-BOX',
          quantity: 1,
          unit_amount: 50,
          currency: 'THB',
          title: '$items gift card',
        });
        expect(line!.product_id).toBeInstanceOf(Types.ObjectId);
        expect(updated!.currency).toBe('THB');
        expect((await h.storedCarts())[0]).toEqual(updated);
      });

      it('changes the cart once when the same line is put twice', async () => {
        await h.storeCarts(cart(1, member(1)));
        const put = () =>
          port().putLine(
            id(1),
            key(1, 'TEA-BOX'),
            newLine(1, 'TEA-BOX', 2, 120),
          );

        const first = await put();
        const again = await put();

        expect(withoutUpdatedAt(again!)).toEqual(withoutUpdatedAt(first!));
        expect(lines(again)).toEqual([lineOf(1, 'TEA-BOX', 2)]);
        expect(again!.subtotal_amount).toBe(240);
      });

      it('keeps both lines when two different lines are put at the same moment', async () => {
        const lost: string[] = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeCarts(cart(1, member(1)));
          await Promise.all([
            port().putLine(
              id(1),
              key(1, 'TEA-BOX'),
              newLine(1, 'TEA-BOX', 2, 120),
            ),
            h
              .otherPort()
              .putLine(
                id(1),
                key(2, 'COFFEE-BAG'),
                newLine(2, 'COFFEE-BAG', 3, 75),
              ),
          ]);
          const [stored] = await h.storedCarts();
          const got = [...lines(stored)].sort();
          const want = [
            lineOf(1, 'TEA-BOX', 2),
            lineOf(2, 'COFFEE-BAG', 3),
          ].sort();
          if (
            JSON.stringify(got) !== JSON.stringify(want) ||
            stored?.subtotal_amount !== 2 * 120 + 3 * 75
          ) {
            lost.push(
              `round ${round}: ${JSON.stringify(got)} ${String(stored?.subtotal_amount)}`,
            );
          }
        }
        expect(lost).toEqual([]);
      });

      it('writes a cart that is not active too: the status is not read', async () => {
        await h.storeCarts(cart(1, member(1), { status: 'converted' }));

        const updated = await port().putLine(
          id(1),
          key(1, 'TEA-BOX'),
          newLine(1, 'TEA-BOX', 1, 120),
        );

        expect(updated).toMatchObject({
          status: 'converted',
          subtotal_amount: 120,
        });
      });

      it('answers null for an id no cart has, and stores nothing', async () => {
        await h.storeCarts(cart(1, member(1)));

        await expect(
          port().putLine(
            id(9),
            key(1, 'TEA-BOX'),
            newLine(1, 'TEA-BOX', 1, 120),
          ),
        ).resolves.toBeNull();
        expect(await h.storedCarts()).toEqual([cart(1, member(1))]);
      });

      it('throws when the store fails', async () => {
        await h.storeCarts(cart(1, member(1)));

        await expect(
          port().putLine(
            id(1),
            key(1, 'TEA-BOX'),
            newLine(1, 'TEA-BOX', 1, 120),
          ),
        ).resolves.toMatchObject({ subtotal_amount: 120 });
        await expect(
          h
            .brokenPort()
            .putLine(id(1), key(1, 'TEA-BOX'), newLine(1, 'TEA-BOX', 2, 120)),
        ).rejects.toThrow();
      });
    });

    describe('removeLine', () => {
      it('drops the line of that product and variant only, recomputes the subtotal, and answers the cart after the write, as a plain row', async () => {
        const decoy = cart(1, member(2), {
          items: [storedLine(1, 'TEA-BOX', 1, 120)],
          subtotal_amount: 120,
        });
        const target = cart(2, member(1), {
          items: [
            storedLine(1, 'TEA-BOX', 1, 120),
            storedLine(1, 'TEA-TIN', 2, 45),
            storedLine(2, 'TEA-BOX', 3, 10),
          ],
          currency: 'USD',
          subtotal_amount: 999,
        });
        await h.storeCarts(decoy, target);

        const updated = await port().removeLine(id(2), key(1, 'TEA-BOX'));

        expectPlainRow(updated);
        const after = {
          ...target,
          items: [
            storedLine(1, 'TEA-TIN', 2, 45),
            storedLine(2, 'TEA-BOX', 3, 10),
          ],
          subtotal_amount: 2 * 45 + 3 * 10,
        };
        expect(withoutUpdatedAt(updated!)).toEqual(withoutUpdatedAt(after));
        expect(updated!.updatedAt).not.toEqual(UPDATED);
        expect(await h.storedCarts()).toEqual([decoy, updated]);
      });

      it('changes the cart once when the same line is removed twice', async () => {
        await h.storeCarts(
          cart(1, member(1), {
            items: [
              storedLine(1, 'TEA-BOX', 1, 120),
              storedLine(2, 'COFFEE-BAG', 2, 75),
            ],
            subtotal_amount: 270,
          }),
        );

        const first = await port().removeLine(id(1), key(1, 'TEA-BOX'));
        const again = await port().removeLine(id(1), key(1, 'TEA-BOX'));

        expect(withoutUpdatedAt(again!)).toEqual(withoutUpdatedAt(first!));
        expect(lines(again)).toEqual([lineOf(2, 'COFFEE-BAG', 2)]);
        expect(again!.subtotal_amount).toBe(150);
      });

      it('removes both lines when two different lines are removed at the same moment', async () => {
        const lost: string[] = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeCarts(
            cart(1, member(1), {
              items: [
                storedLine(1, 'TEA-BOX', 1, 120),
                storedLine(2, 'COFFEE-BAG', 2, 75),
              ],
              subtotal_amount: 270,
            }),
          );
          await Promise.all([
            port().removeLine(id(1), key(1, 'TEA-BOX')),
            h.otherPort().removeLine(id(1), key(2, 'COFFEE-BAG')),
          ]);
          const [stored] = await h.storedCarts();
          if (lines(stored).length !== 0 || stored?.subtotal_amount !== 0) {
            lost.push(
              `round ${round}: ${JSON.stringify(lines(stored))} ${String(stored?.subtotal_amount)}`,
            );
          }
        }
        expect(lost).toEqual([]);
      });

      it('answers null for an id no cart has, and stores nothing', async () => {
        await h.storeCarts(cart(1, member(1)));

        await expect(
          port().removeLine(id(9), key(1, 'TEA-BOX')),
        ).resolves.toBeNull();
        expect(await h.storedCarts()).toEqual([cart(1, member(1))]);
      });

      it('throws when the store fails', async () => {
        await h.storeCarts(cart(1, member(1)));

        await expect(
          port().removeLine(id(1), key(1, 'TEA-BOX')),
        ).resolves.toMatchObject({ subtotal_amount: 0 });
        await expect(
          h.brokenPort().removeLine(id(1), key(1, 'TEA-BOX')),
        ).rejects.toThrow();
      });
    });
  });
}
