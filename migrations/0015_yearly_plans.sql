-- Plans paid by the year (worker/plans.ts, worker/billing.ts). A subscription paid by the year still
-- gets its AI credits month by month, so the period it has been paid for is no longer the credit
-- period. period_start and period_end stay the credit period, which every reservation and refund of
-- credits depends on; these columns hold the paid period and how the plan is paid.
--
-- These four are NULL without a live Polar subscription. One from before this migration keeps NULL
-- until Polar's next word about it, and reads as paid by the month, as every plan was until now.
--
-- Apply this before deploying: the Worker reads the columns. The Worker before it ignores them, but it
-- knows only plans paid by the month, so it must not come back once one paid by the year is sold.

-- the period the subscription has been paid for
ALTER TABLE account_plans ADD COLUMN billing_start TEXT;
ALTER TABLE account_plans ADD COLUMN billing_end TEXT;
-- how the subscription is paid now: month or year
ALTER TABLE account_plans ADD COLUMN billing_interval TEXT;
-- how it is paid from the next renewal, as subscription_plan is the plan from then on
ALTER TABLE account_plans ADD COLUMN subscription_interval TEXT;

-- when Polar was asked for the subscription state stored here. A change scheduled for the next renewal
-- leaves Polar's modified_at (subscription_modified_at) as it was, so of two answers that differ only
-- in such a change this tells which is the newer one.
ALTER TABLE account_plans ADD COLUMN subscription_asked_at TEXT;
