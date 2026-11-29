-- Involve Xtra shops and campaigns (#6413 Part 2a). The same rows as the
-- MongoDB collections `involve_shops` and `involve_campaigns`
-- (involve-xtra/schemas/involve-shop.schema.ts and involve-campaign.schema.ts,
-- `timestamps: true`).
--
-- Names are not qualified: the runner picks the schema through search_path.
--
-- Exact-text columns are COLLATE "C", so equality matches bytes, as MongoDB
-- does, on a server whose default collation would fold case. `TH` and `th`
-- are two countries. There is no default and no `now()`: a Mongoose default
-- stays the writer's, and null is a field that is not stored (0005).
--
-- Departures from 0005, because reader contracts store rows the 0005 NOT NULL
-- rule would refuse, and because some of those rows keep a stored null apart
-- from a missing field:
-- - `source`, `marketplace`, `shop_name`, `shop_link`, `country`,
--   `cashback_rate`, `tracking_link` and `active` are nullable. Saved items,
--   the offer review and the Xtra contract insert shops that omit them.
--   Campaign `source`, `campaign_banner_id`, `tracking_link`, `country` and
--   `active` are nullable for the same reason (the home feed's deals omit
--   `campaignBannerId`).
-- - A marker column sits beside a value whose contract stores a null apart
--   from a missing field, or a string apart from the typed value. The kind
--   is null when the field is missing. `0003_points.sql` does this for
--   `user_id_kind`. The pairs are checked below.
-- - `shop_id` is text plus `shop_id_kind` (`number` or `string`). The offer
--   review reads `shopId` back with no cast, and a number `921` and a string
--   `'921'` are different keys. A number kind must be a canonical integer
--   (`1.5` and `921.0` are refused). The unique index includes the kind,
--   because MongoDB equality includes the BSON type.
-- - `cashback_rate` is `exact_decimal` for a number (NaN and the infinities
--   are refused by the domain). A string such as `'x'` is
--   `cashback_rate_text` with kind `string`. The descending index is the
--   numeric column only.
-- - `active` on a shop is a boolean or a string (`'true'` is a stored decoy,
--   not boolean true). Campaign `active` is only a boolean or missing, so it
--   has no kind column.
-- - `period_start` and campaign `synced_at` have no kind. No reader contract
--   stores a null apart from a missing value there. NULL is not stored.
--
-- `__v` is not stored. The `shopName` text index is not built: the live
-- search is a case-insensitive regex, which that index does not serve.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE involve_shops (
  id text COLLATE "C" PRIMARY KEY,
  source text COLLATE "C",
  shop_id text COLLATE "C",
  shop_id_kind text COLLATE "C",
  marketplace text COLLATE "C",
  shop_name text COLLATE "C",
  shop_type text COLLATE "C",
  shop_link text COLLATE "C",
  shop_image text COLLATE "C",
  shop_banner text[],
  parent_offer_name text COLLATE "C",
  offer_id text COLLATE "C",
  offer_id_kind text COLLATE "C",
  country text COLLATE "C",
  cashback_rate exact_decimal,
  cashback_rate_text text COLLATE "C",
  cashback_rate_kind text COLLATE "C",
  commission_rate_raw text COLLATE "C",
  period_start timestamptz,
  period_end timestamptz,
  period_end_kind text COLLATE "C",
  tracking_link text COLLATE "C",
  category_key text COLLATE "C",
  category_key_kind text COLLATE "C",
  source_hash text COLLATE "C",
  synced_at timestamptz,
  synced_at_kind text COLLATE "C",
  active boolean,
  active_text text COLLATE "C",
  active_kind text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT involve_shops_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT involve_shops_shop_type CHECK (
    shop_type IS NULL OR shop_type IN ('mall', 'preferred')
  ),
  -- CASE, not OR: a NULL comparison is NULL, and a CHECK accepts NULL.
  CONSTRAINT involve_shops_shop_id_pair CHECK (
    CASE
      WHEN shop_id_kind IS NULL THEN shop_id IS NULL
      WHEN shop_id_kind = 'number'
        THEN shop_id IS NOT NULL AND shop_id ~ '^-?(0|[1-9][0-9]*)$'
      WHEN shop_id_kind = 'string' THEN shop_id IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_shops_offer_id_pair CHECK (
    CASE
      WHEN offer_id_kind IS NULL THEN offer_id IS NULL
      WHEN offer_id_kind = 'null' THEN offer_id IS NULL
      WHEN offer_id_kind = 'objectid'
        THEN offer_id IS NOT NULL AND offer_id ~ '^[0-9a-f]{24}$'
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_shops_category_key_pair CHECK (
    CASE
      WHEN category_key_kind IS NULL THEN category_key IS NULL
      WHEN category_key_kind = 'null' THEN category_key IS NULL
      WHEN category_key_kind = 'string' THEN category_key IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_shops_cashback_rate_pair CHECK (
    CASE
      WHEN cashback_rate_kind IS NULL
        THEN cashback_rate IS NULL AND cashback_rate_text IS NULL
      WHEN cashback_rate_kind = 'number'
        THEN cashback_rate IS NOT NULL AND cashback_rate_text IS NULL
      WHEN cashback_rate_kind = 'string'
        THEN cashback_rate IS NULL AND cashback_rate_text IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_shops_period_end_pair CHECK (
    CASE
      WHEN period_end_kind IS NULL THEN period_end IS NULL
      WHEN period_end_kind = 'null' THEN period_end IS NULL
      WHEN period_end_kind = 'instant' THEN period_end IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_shops_synced_at_pair CHECK (
    CASE
      WHEN synced_at_kind IS NULL THEN synced_at IS NULL
      WHEN synced_at_kind = 'null' THEN synced_at IS NULL
      WHEN synced_at_kind = 'instant' THEN synced_at IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_shops_active_pair CHECK (
    CASE
      WHEN active_kind IS NULL THEN active IS NULL AND active_text IS NULL
      WHEN active_kind = 'bool' THEN active IS NOT NULL AND active_text IS NULL
      WHEN active_kind = 'string'
        THEN active IS NULL AND active_text IS NOT NULL
      ELSE FALSE
    END
  )
);

CREATE TABLE involve_campaigns (
  id text COLLATE "C" PRIMARY KEY,
  source text COLLATE "C",
  campaign_banner_id bigint,
  offer_id_numeric bigint,
  merchant_id bigint,
  offer_name text COLLATE "C",
  campaign_name text COLLATE "C",
  description text COLLATE "C",
  voucher_code text COLLATE "C",
  date_start timestamptz,
  date_start_kind text COLLATE "C",
  date_end timestamptz,
  date_end_kind text COLLATE "C",
  banner_image_url text COLLATE "C",
  tracking_link text COLLATE "C",
  category_key text COLLATE "C",
  category_key_kind text COLLATE "C",
  with_banner boolean,
  offer_id text COLLATE "C",
  offer_id_kind text COLLATE "C",
  country text COLLATE "C",
  source_hash text COLLATE "C",
  synced_at timestamptz,
  active boolean,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT involve_campaigns_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT involve_campaigns_offer_id_pair CHECK (
    CASE
      WHEN offer_id_kind IS NULL THEN offer_id IS NULL
      WHEN offer_id_kind = 'null' THEN offer_id IS NULL
      WHEN offer_id_kind = 'objectid'
        THEN offer_id IS NOT NULL AND offer_id ~ '^[0-9a-f]{24}$'
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_campaigns_category_key_pair CHECK (
    CASE
      WHEN category_key_kind IS NULL THEN category_key IS NULL
      WHEN category_key_kind = 'null' THEN category_key IS NULL
      WHEN category_key_kind = 'string' THEN category_key IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_campaigns_date_start_pair CHECK (
    CASE
      WHEN date_start_kind IS NULL THEN date_start IS NULL
      WHEN date_start_kind = 'null' THEN date_start IS NULL
      WHEN date_start_kind = 'instant' THEN date_start IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT involve_campaigns_date_end_pair CHECK (
    CASE
      WHEN date_end_kind IS NULL THEN date_end IS NULL
      WHEN date_end_kind = 'null' THEN date_end IS NULL
      WHEN date_end_kind = 'instant' THEN date_end IS NOT NULL
      ELSE FALSE
    END
  )
);

-- MongoDB `source_1_shopId_1`. NULLS NOT DISTINCT: a missing field is null,
-- and two nulls are one key. The kind is part of the key so a number and a
-- string of the same characters do not collide.
CREATE UNIQUE INDEX "source_1_shopId_1"
  ON involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT;

CREATE INDEX "marketplace_1_country_1_active_1"
  ON involve_shops (marketplace, country, active);

-- Null numeric rates sort last, which is where MongoDB puts a missing rate
-- on a descending sort. A string rate has a null numeric column.
CREATE INDEX "cashbackRate_-1"
  ON involve_shops (cashback_rate DESC NULLS LAST);

CREATE INDEX "offerId_1_active_1"
  ON involve_shops (offer_id, active);

CREATE UNIQUE INDEX "source_1_campaignBannerId_1"
  ON involve_campaigns (source, campaign_banner_id) NULLS NOT DISTINCT;

CREATE INDEX "active_1_dateEnd_1"
  ON involve_campaigns (active, date_end);

CREATE INDEX "categoryKey_1_active_1"
  ON involve_campaigns (category_key, active);

-- Equality on all three. Campaign country is a closed market spelling, not
-- the shop country's case-insensitive regex.
CREATE INDEX "source_1_country_1_active_1"
  ON involve_campaigns (source, country, active);
