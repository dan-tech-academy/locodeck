-- Instance admins (worker/billing.ts, requireAdmin): an account with is_admin = 1 finds accounts, sets
-- their plan and grants AI credits under /v1/admin. No route sets it: the instance's operator does,
-- with access to the database, for example
--   npx wrangler d1 execute locodeck --remote --command "UPDATE users SET is_admin = 1 WHERE email = 'ana@example.com'"
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
