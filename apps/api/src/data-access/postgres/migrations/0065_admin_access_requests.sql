-- Admin self-service access requests (approved/rejected by HQ Super Admin before
-- creating a user_admins row via the strict whitelist flow).
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE IF NOT EXISTS admin_access_requests (
  id text COLLATE "C" PRIMARY KEY,
  email text NOT NULL,
  display_name text,
  purpose text NOT NULL,
  requested_role text NOT NULL DEFAULT 'viewer',
  requested_markets text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'pending',
  reviewed_by_id text,
  reviewed_by_label text,
  reviewed_at timestamptz,
  review_note text,
  granted_role text,
  granted_scope_kind text,
  granted_scope_region_ids text[],
  granted_scope_country_codes text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_access_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_access_requests_pending_email_uidx
  ON admin_access_requests (lower(email))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS admin_access_requests_status_created_idx
  ON admin_access_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS admin_access_requests_email_created_idx
  ON admin_access_requests (lower(email), created_at DESC);
