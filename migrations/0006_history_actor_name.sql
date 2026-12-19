-- Edits made through a connected app (OAuth) are recorded with actor_type 'oauth_app', the app's
-- client ID as actor_id, and here the app's name at the time of the edit, so history keeps naming
-- the app after it is disconnected or removed. NULL for every other kind of actor.
ALTER TABLE translation_history ADD COLUMN actor_name TEXT;
