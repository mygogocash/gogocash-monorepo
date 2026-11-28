-- The admin test-order log (#6417 Part 4a). The same data as the MongoDB
-- collection `tracking_test_orders`
-- (admin/tracking-test-orders/schemas/tracking-test-order.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- The collection's only key is `_id`. `id` is that key, 24 hex characters,
-- COLLATE "C" so equality is byte for byte: `65a1…` and `65A1…` are two
-- rows, as a case-folding collation would not allow. There is no other
-- unique key. The schema sets `autoIndex: false` and declares no secondary
-- index, on purpose (a few rows a week). This file adds none. `list` is a
-- sequential scan ordered by `tested_at` then `id`.
--
-- Text the adapter compares or stores as an exact value is COLLATE "C" too,
-- so a server default that folds case cannot. Lengths, the two enums and
-- `offer_id >= 1` are CHECKs, the same limits the Mongoose schema enforces.
-- `created_at` and `updated_at` are the store's own timestamps (Mongoose
-- `timestamps: true`). A row inserted outside the adapter, as the contract's
-- `store()` does, may leave them null. The adapter sets both on `record`
-- and moves `updated_at` on `updateResult`.

CREATE TABLE tracking_test_orders (
  id text COLLATE "C" PRIMARY KEY,
  tested_at timestamptz NOT NULL,
  platform text COLLATE "C" NOT NULL,
  app_version text COLLATE "C" NOT NULL,
  device text COLLATE "C",
  shop_name text COLLATE "C" NOT NULL,
  offer_id double precision,
  order_number text COLLATE "C",
  result text COLLATE "C" NOT NULL,
  conversion_id text COLLATE "C",
  note text COLLATE "C",
  recorded_by_id text COLLATE "C" NOT NULL,
  recorded_by_label text COLLATE "C" NOT NULL,
  result_updated_at timestamptz,
  result_updated_by_id text COLLATE "C",
  result_updated_by_label text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT tracking_test_orders_platform_known
    CHECK (platform IN ('android', 'ios')),
  CONSTRAINT tracking_test_orders_result_known
    CHECK (result IN ('waiting', 'tracked', 'not_tracked')),
  CONSTRAINT tracking_test_orders_app_version_len
    CHECK (char_length(app_version) BETWEEN 1 AND 32),
  CONSTRAINT tracking_test_orders_device_len
    CHECK (device IS NULL OR char_length(device) <= 80),
  CONSTRAINT tracking_test_orders_shop_name_len
    CHECK (char_length(shop_name) BETWEEN 1 AND 120),
  CONSTRAINT tracking_test_orders_order_number_len
    CHECK (order_number IS NULL OR char_length(order_number) <= 64),
  CONSTRAINT tracking_test_orders_conversion_id_len
    CHECK (conversion_id IS NULL OR char_length(conversion_id) <= 16),
  CONSTRAINT tracking_test_orders_note_len
    CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT tracking_test_orders_recorded_by_id_present
    CHECK (recorded_by_id <> ''),
  CONSTRAINT tracking_test_orders_recorded_by_label_present
    CHECK (recorded_by_label <> ''),
  CONSTRAINT tracking_test_orders_offer_id_min
    CHECK (offer_id IS NULL OR offer_id >= 1)
);
