import { Types, type Connection } from 'mongoose';

const id = (suffix: string) => new Types.ObjectId(suffix.padStart(24, '0'));

export const IDS = {
  brand: id('646401'),
  otherBrand: id('646402'),
  hiddenBrand: id('646403'),
  product: id('646411'),
  otherProduct: id('646412'),
  hiddenProduct: id('646413'),
  banner: id('646421'),
  otherBanner: id('646422'),
  member: id('646431'),
  otherMember: id('646432'),
  order: id('646441'),
  otherOrder: id('646442'),
  cart: id('646451'),
  otherCart: id('646452'),
  attempt: id('646461'),
  reservation: id('646471'),
  absent: id('646499'),
};

export const COLLECTION = {
  activity: 'admin_activity_events',
  banners: 'catalog_banners',
  brands: 'brands',
  offers: 'offers',
  products: 'catalog_products',
  carts: 'commerce_carts',
  orders: 'commerce_orders',
  attempts: 'commerce_payment_attempts',
  reservations: 'commerce_inventory_reservations',
  users: 'users',
} as const;

export const SKU = 'TEA-BOX';
export const SESSION = 'recorded-checkout';
export const CHECKOUT_URL = 'https://checkout.example.invalid/recorded';
export const ITEM = {
  product_id: IDS.product,
  variant_sku: SKU,
  quantity: 2,
  unit_amount: 120,
  currency: 'THB',
  title: 'Tea box',
};

type CommerceSeed =
  | 'empty'
  | 'cart'
  | 'partial-stock-cart'
  | 'paid'
  | 'pending'
  | 'paid-variant'
  | 'pending-variant';

export async function reseedCatalog(
  db: Connection,
  seed: CommerceSeed = 'empty',
) {
  const c = (key: keyof typeof COLLECTION) => db.collection(COLLECTION[key]);
  // The variant seeds give the product a variant whose SKU is also its
  // default SKU, so stock settles on the variant and the default bucket stays.
  const variant = seed === 'paid-variant' || seed === 'pending-variant';
  const commerce =
    seed === 'paid-variant'
      ? 'paid'
      : seed === 'pending-variant'
        ? 'pending'
        : seed;
  const prior = new Date('2099-04-04T04:00:00.000Z');
  const older = new Date('2099-04-03T04:00:00.000Z');
  const future = new Date('2099-04-06T04:00:00.000Z');

  await Promise.all(
    Object.values(COLLECTION).map((name) => db.collection(name).deleteMany({})),
  );
  const shop = {
    disabled: false,
    shop_visible: true,
    shop_status: 'published',
    createdAt: older,
    updatedAt: prior,
  };
  await Promise.all([
    c('brands').insertMany([
      {
        ...shop,
        _id: IDS.hiddenBrand,
        brand_name: '00 Hidden shop',
        brand_slug: 'hidden-brand',
        shop_slug: 'hidden-shop',
        disabled: true,
      },
      {
        ...shop,
        _id: IDS.otherBrand,
        brand_name: 'Zulu shop',
        brand_slug: 'zulu-brand',
        shop_slug: 'zulu-shop',
        default_country: 'VN',
      },
      {
        ...shop,
        _id: IDS.brand,
        brand_name: 'Alpha shop',
        brand_slug: 'alpha-brand',
        shop_slug: 'alpha-shop',
        default_country: 'TH',
      },
    ]),
    c('offers').insertMany([
      {
        _id: id('646405'),
        source: 'manual',
        offer_id: 646405,
        brand_id: IDS.otherBrand,
        countries_iso: ['VN'],
      },
      {
        _id: id('646406'),
        source: 'manual',
        offer_id: 646406,
        brand_id: IDS.brand,
        countries_iso: ['TH'],
      },
    ]),
    c('banners').insertMany([
      {
        _id: id('646423'),
        title: 'Future banner',
        placement: 'home_hero',
        image_url: 'https://media.example.invalid/future.webp',
        locale: 'th',
        priority: 90,
        status: 'published',
        starts_at: future,
        createdAt: older,
        updatedAt: older,
      },
      {
        _id: id('646424'),
        title: 'Expired banner',
        placement: 'home_hero',
        image_url: 'https://media.example.invalid/expired.webp',
        locale: 'th',
        priority: 80,
        status: 'published',
        ends_at: prior,
        createdAt: older,
        updatedAt: older,
      },
      {
        _id: IDS.otherBanner,
        title: 'All markets',
        placement: 'home_hero',
        image_url: 'https://media.example.invalid/all.webp',
        locale: 'all',
        priority: 1,
        status: 'published',
        createdAt: older,
        updatedAt: older,
      },
      {
        _id: IDS.banner,
        title: 'Tea promotion',
        placement: 'home_hero',
        image_url: 'https://media.example.invalid/tea.webp',
        locale: 'th',
        priority: 10,
        status: 'published',
        createdAt: prior,
        updatedAt: prior,
        created_by: 'fixture-editor',
        ends_at: future,
      },
    ]),
    c('products').insertMany([
      {
        _id: IDS.hiddenProduct,
        brand_id: IDS.brand,
        slug: 'unreleased-tea',
        title: 'Unreleased tea',
        shop_slug: 'alpha-shop',
        status: 'published',
        scheduled_start_at: future,
        published_at: future,
        createdAt: older,
        updatedAt: older,
      },
      {
        _id: IDS.otherProduct,
        brand_id: IDS.otherBrand,
        slug: 'tea-tin',
        title: 'Tea tin',
        shop_slug: 'zulu-shop',
        status: 'published',
        default_sku: 'TIN',
        price_amount: 90,
        currency: 'THB',
        inventory_quantity: 4,
        reserved_quantity: 0,
        published_at: older,
        createdAt: older,
        updatedAt: older,
      },
      {
        _id: IDS.product,
        brand_id: IDS.brand,
        slug: 'tea-box',
        title: ITEM.title,
        shop_slug: 'alpha-shop',
        status: 'published',
        default_sku: SKU,
        price_amount: ITEM.unit_amount,
        currency: ITEM.currency,
        images: [],
        inventory_quantity: 3,
        reserved_quantity: commerce === 'pending' && !variant ? 2 : 0,
        ...(variant && {
          variants: [
            {
              sku: SKU,
              attributes: {},
              price_amount: ITEM.unit_amount,
              currency: ITEM.currency,
              inventory_quantity: 3,
              reserved_quantity: commerce === 'pending' ? 2 : 0,
              active: true,
            },
          ],
        }),
        published_at: prior,
        createdAt: prior,
        updatedAt: prior,
        updated_by: 'fixture-editor',
      },
    ]),
    c('users').insertMany([
      {
        _id: IDS.member,
        id_firebase: 'recorded-tea-member',
        username: 'Tea Member',
        market: 'TH',
      },
      {
        _id: IDS.otherMember,
        id_firebase: 'recorded-other-member',
        username: 'Other Member',
        market: 'VN',
      },
    ]),
  ]);

  const cart = {
    _id: IDS.cart,
    user_id: IDS.member.toHexString(),
    status: 'active',
    items: [ITEM],
    subtotal_amount: 240,
    currency: 'THB',
    createdAt: older,
    updatedAt: older,
  };
  if (commerce === 'cart' || commerce === 'pending') {
    await c('carts').insertOne(cart);
  }
  if (commerce === 'partial-stock-cart') {
    // The existing cart asks for five tins, but only four are left at checkout.
    await c('carts').insertOne({
      ...cart,
      items: [
        ITEM,
        {
          product_id: IDS.otherProduct,
          variant_sku: 'TIN',
          quantity: 5,
          unit_amount: 90,
          currency: 'THB',
          title: 'Tea tin',
        },
      ],
      subtotal_amount: 690,
    });
  }
  if (commerce === 'paid' || commerce === 'pending') {
    const pending = commerce === 'pending';
    const order = {
      _id: IDS.order,
      order_number: 'GGC-RECORDING-1',
      user_id: IDS.member.toHexString(),
      items: [ITEM],
      currency: 'THB',
      subtotal_amount: 240,
      total_amount: 240,
      admin_note: 'Internal fixture note',
      history: [],
      shipping_address: {},
      checkout_session_id: SESSION,
      status: pending ? 'pending_payment' : 'paid',
      payment_status: pending ? 'pending' : 'paid',
      createdAt: older,
      updatedAt: older,
    };
    await c('orders').insertMany([
      {
        ...order,
        _id: IDS.otherOrder,
        order_number: 'GGC-RECORDING-2',
        user_id: IDS.otherMember.toHexString(),
        createdAt: prior,
      },
      order,
    ]);
    await c('attempts').insertOne({
      _id: IDS.attempt,
      order_id: IDS.order,
      user_id: IDS.member.toHexString(),
      provider: 'stripe',
      provider_session_id: SESSION,
      checkout_url: CHECKOUT_URL,
      idempotency_key: 'original-checkout',
      amount: 240,
      currency: 'THB',
      status: pending ? 'pending' : 'succeeded',
      provider_event_ids: [],
      createdAt: older,
      updatedAt: older,
    });
    if (pending) {
      await c('reservations').insertOne({
        _id: IDS.reservation,
        order_id: IDS.order,
        user_id: IDS.member.toHexString(),
        product_id: IDS.product,
        variant_sku: SKU,
        quantity: ITEM.quantity,
        status: 'active',
        expires_at: future,
        createdAt: older,
        updatedAt: older,
      });
    }
  }
}
