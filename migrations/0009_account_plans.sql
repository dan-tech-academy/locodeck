-- Account plans (worker/plans.ts): what each account may store and spend when the instance sells
-- locodeck with Polar billing. Plans apply only when Polar is configured; without it nothing here
-- limits anything, and writes cost what they cost before: no words are counted and no account
-- total moves.

-- The words of `text`, counted with the language's word boundaries while billing is on: every
-- write then sets it. NULL means not counted: rows from before this migration, and rows written or
-- changed while billing was off. While billing is on, the hourly cron counts them, a chunk at a time,
-- in one pass over the table that billing_state keeps the place of. There is no index on it, so a
-- write while billing is off touches no more rows than before.
ALTER TABLE translations ADD COLUMN words INTEGER;

-- Small values the billing code keeps between runs of the hourly cron. words_cursor: how far the
-- pass that counts uncounted words has come (the last translations rowid read), or 'complete'.
CREATE TABLE billing_state (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per account. While billing is on, sign-up inserts it together with the user, and the
-- hourly cron adds the rows of accounts that signed up while billing was off; code that needs a row
-- and finds none creates it.
CREATE TABLE account_plans (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- free, plus, pro or enterprise
  plan TEXT NOT NULL DEFAULT 'free',
  -- limits an admin sets, mostly for Enterprise: NULL means the plan's default, -1 unlimited
  words_limit INTEGER,
  monthly_credits INTEGER,
  keys_per_project INTEGER,
  -- the words of every counted translation in every project the account owns; while billing is on,
  -- writes move it in the same transaction and the hourly cron recounts it. NOT NULL is also the
  -- words limit's guard: a write that would pass the limit sets it to NULL, which aborts the write's
  -- whole batch
  words_used INTEGER NOT NULL DEFAULT 0,
  -- the credit period: a UTC calendar month for Free and Enterprise, the Polar billing period for
  -- Plus and Pro
  period_start TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now', 'start of month')),
  period_end TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now', 'start of month', '+1 month')),
  -- AI credits left of the plan's monthly allowance this period (they do not roll over), and
  -- purchased credits, which never expire and are spent after the plan's
  plan_credits INTEGER NOT NULL DEFAULT 100,
  purchased_credits INTEGER NOT NULL DEFAULT 0,
  -- the Polar subscription behind a Plus or Pro plan
  subscription_id TEXT,
  subscription_status TEXT,
  -- the plan the subscription renews on: that of a change Polar scheduled for the next billing
  -- period (a switch from Pro to Plus), else that of its product. It differs from plan while such a
  -- change waits, and for an Enterprise account, whose plan no subscription changes.
  subscription_plan TEXT,
  -- Polar's modified_at of the subscription state last applied: a state of the same subscription
  -- that Polar modified earlier is older than what the row holds and changes nothing. NULL when the
  -- states applied carried none.
  subscription_modified_at TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Every account that exists starts on Free, with this month's credits.
INSERT INTO account_plans (user_id) SELECT id FROM users;

-- Credits added outside the monthly allowance: credit packs bought through Polar, refunds of them
-- (negative credits) and grants by an instance admin. external_id holds the Polar order ID, which
-- makes a purchase count once however often its webhook arrives.
CREATE TABLE credit_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- purchase, refund or admin
  kind TEXT NOT NULL,
  credits INTEGER NOT NULL,
  external_id TEXT UNIQUE,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_credit_grants_user ON credit_grants(user_id, created_at);

-- Polar webhook deliveries already processed, by their webhook-id, so a retried delivery has no
-- effect. The hourly cron removes rows older than 30 days, past Polar's retry window.
CREATE TABLE billing_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_billing_events_received ON billing_events(received_at);
