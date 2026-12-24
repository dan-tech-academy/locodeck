-- Every account gets 1,000 AI credits once to start with, in the balance that does not expire. The
-- Worker gives them when it makes an account's row (accountPlanInserts in worker/plans.ts); this gives
-- them to the accounts that have a row already. The others get theirs with their row.
--
-- Deploy the Worker first and apply this after it. The Worker before it makes rows without the credits,
-- so an account that signs up between this and the deployment would miss them. The new Worker reads
-- nothing that is made here.
--
-- credit_grants tells who has them: one row of the kind welcome for an account, with the external ID
-- welcome:<user id>. So this passes over the accounts the new Worker has given theirs already, and
-- running it again gives nobody the credits twice.
UPDATE account_plans
SET purchased_credits = purchased_credits + 1000, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM credit_grants g WHERE g.external_id = 'welcome:' || account_plans.user_id);

INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note)
SELECT lower(hex(randomblob(16))), user_id, 'welcome', 1000, 'welcome:' || user_id, 'Credits to start with'
FROM account_plans WHERE true
ON CONFLICT (external_id) DO NOTHING;
