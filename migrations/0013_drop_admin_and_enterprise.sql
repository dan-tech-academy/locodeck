-- No account manages other accounts, and the plans are Free, Plus and Pro: every account has its
-- plan's limits, and only Polar changes an account's plan, credits and seats (worker/billing.ts).
-- This removes what instance admins and the Enterprise plan used: users.is_admin, and the limits an
-- admin set for one account in account_plans (words_limit, monthly_credits, keys_per_project and
-- seats_limit). Credit grants an admin made (credit_grants.kind = 'admin') stay as history, and their
-- credits stay in purchased_credits.
--
-- Deploy the Worker before applying this migration: the Worker before it reads the columns it drops,
-- and fails on every request that reads them once they are gone. The Worker after it reads none of
-- them and reads an account still on Enterprise as Free until this migration moves it.

-- An account on Enterprise without a live Polar subscription moves to Free, and keeps no more plan
-- credits than Free's monthly allowance (100, as worker/plans.ts sets it). Its calendar-month period
-- stays as it is.
--
-- One with a live subscription moves to Pro, the largest plan the subscription can be on: the
-- account stores the plan the subscription renews on (subscription_plan), which may be a switch to
-- Plus scheduled for the next period, and not the plan it is on now. It keeps no more plan credits
-- than Pro's monthly allowance (10,000), and gets no credits for a renewal that came while it was on
-- Enterprise, which kept its own credits through renewals. Its period starts now, so a later state of
-- the subscription's current Polar period is not taken for a new period that refills the credits,
-- while Polar's next renewal is. Polar's next event about the subscription, or a change made through
-- the Worker, which reads the subscription from Polar first, sets the plan it is on. The period keeps
-- the calendar month's end until that renewal sets Polar's, since SQL cannot read Polar. Plan credits
-- that a translation took before this migration and gives back after it stay spent, since the
-- period they were taken from changed.
UPDATE account_plans
SET plan = CASE WHEN subscription_status IN ('active', 'trialing', 'past_due') THEN 'pro' ELSE 'free' END,
    plan_credits = min(plan_credits, CASE WHEN subscription_status IN ('active', 'trialing', 'past_due') THEN 10000 ELSE 100 END),
    period_start = CASE
      WHEN subscription_status IN ('active', 'trialing', 'past_due') THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      ELSE period_start END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE plan = 'enterprise';

ALTER TABLE users DROP COLUMN is_admin;
ALTER TABLE account_plans DROP COLUMN words_limit;
ALTER TABLE account_plans DROP COLUMN monthly_credits;
ALTER TABLE account_plans DROP COLUMN keys_per_project;
ALTER TABLE account_plans DROP COLUMN seats_limit;
