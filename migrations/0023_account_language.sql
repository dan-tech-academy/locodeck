-- The language somebody reads locodeck in, as a tag of public/js/languages.js. NULL until they are known to
-- read one, and then their emails are English. The Worker before this one keeps working on it.
ALTER TABLE users ADD COLUMN language TEXT;
