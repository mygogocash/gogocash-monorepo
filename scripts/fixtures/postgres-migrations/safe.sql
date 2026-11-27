-- Passes: each statement works on a table this file creates, or holds its
-- lock only briefly, with both timeouts set for the runner's transaction.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
CREATE TABLE member_badges (
  id bigint PRIMARY KEY,
  member_id text COLLATE "C" NOT NULL,
  badge text NOT NULL,
  awarded_count integer NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX member_badges_member_idx ON member_badges (member_id);
ALTER TABLE members ADD COLUMN nickname text;
ALTER TABLE members ADD COLUMN marketing_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE members
  ADD CONSTRAINT members_nickname_not_blank CHECK (nickname <> '') NOT VALID;
