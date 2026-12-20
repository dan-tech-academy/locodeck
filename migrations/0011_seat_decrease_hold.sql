-- A seat decrease in flight (worker/billing.ts, POST /v1/billing/seats): the member seats it lowers
-- to and when it started. Until Polar reports a newer state of the subscription, or for 10 minutes,
-- a state of the subscription no newer than the one the decrease started from cannot raise
-- seats_purchased above it (worker/plans.ts, applySubscription). Such a state comes from a webhook
-- or a read made before Polar applied the change; without the hold it would write the previous,
-- higher count back and let an invite take a seat that is going away. Both are NULL when no
-- decrease is in flight.
ALTER TABLE account_plans ADD COLUMN seats_pending INTEGER;
ALTER TABLE account_plans ADD COLUMN seats_pending_at TEXT;
