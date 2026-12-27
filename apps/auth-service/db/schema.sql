CREATE EXTENSION IF NOT EXISTS "pgcrypto"; -- gives us gen_random_uuid()

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

-- Supabase serves the public schema over its own REST API. With row security on
-- and no policies, that API returns nothing; the services connect as the owner,
-- which row security doesn't restrict.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
