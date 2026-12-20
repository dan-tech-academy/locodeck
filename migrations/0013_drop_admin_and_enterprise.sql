-- No account manages other accounts, and the plans are Free, Plus and Pro: every account has its
-- plan's limits, and only Polar changes an account's plan, credits and seats (worker/billing.ts).
-- This removes what instance admins and the Enterprise plan used: users.is_admin, and the limits an
-- admin set for one account in account_plans (words_limit, monthly_credits, keys_per_project and
-- seats_limit). Credit grants an admin made (credit_grants.kind = 'admin') stay as history, and their
-- credits stay in purchased_credits.

-- An account on Enterprise moves to the plan of its live Polar subscription when it has one, else to
-- Free, and keeps no more plan credits than that plan's monthly allowance (Free 100, Plus 1,000 and
-- Pro 10,000, as worker/plans.ts sets them). Its period stays as it is: a Free account renews it each
-- calendar month, and Polar's next renewal of a subscription starts the subscription's own period.
UPDATE account_plans
SET plan = CASE
      WHEN subscription_status IN ('active', 'trialing', 'past_due') AND subscription_plan IN ('plus', 'pro') THEN subscription_plan
      ELSE 'free' END,
    plan_credits = min(plan_credits, CASE
      WHEN subscription_status IN ('active', 'trialing', 'past_due') AND subscription_plan = 'plus' THEN 1000
      WHEN subscription_status IN ('active', 'trialing', 'past_due') AND subscription_plan = 'pro' THEN 10000
      ELSE 100 END),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE plan = 'enterprise';

ALTER TABLE users DROP COLUMN is_admin;
ALTER TABLE account_plans DROP COLUMN words_limit;
ALTER TABLE account_plans DROP COLUMN monthly_credits;
ALTER TABLE account_plans DROP COLUMN keys_per_project;
ALTER TABLE account_plans DROP COLUMN seats_limit;
