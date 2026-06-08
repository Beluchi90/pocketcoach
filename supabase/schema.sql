-- =============================================================================
-- PocketCoach — complete database schema
-- Run in: Supabase Dashboard → SQL Editor → New query → paste → Run
-- =============================================================================

-- UUID helper (enabled by default on Supabase projects)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- -----------------------------------------------------------------------------
-- USERS
-- WhatsApp users identified by phone number
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  monthly_income NUMERIC,
  payday_day INTEGER CHECK (
    payday_day IS NULL OR (payday_day >= 1 AND payday_day <= 31)
  ),
  fixed_expenses JSONB NOT NULL DEFAULT '[]'::jsonb,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'premium')),
  premium_until TIMESTAMPTZ,
  onboarding_state TEXT NOT NULL DEFAULT 'awaiting_name',
  daily_messages_enabled BOOLEAN NOT NULL DEFAULT true,
  last_active_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.users IS 'PocketCoach WhatsApp users';
COMMENT ON COLUMN public.users.phone IS 'E.164 style number without whatsapp: prefix, e.g. +27638573963';
COMMENT ON COLUMN public.users.fixed_expenses IS 'JSON array: [{ "name": "Rent", "amount": 3000 }, ...]';
COMMENT ON COLUMN public.users.onboarding_state IS 'awaiting_name | awaiting_income | awaiting_payday | awaiting_expenses | complete';

CREATE INDEX IF NOT EXISTS idx_users_phone ON public.users (phone);
CREATE INDEX IF NOT EXISTS idx_users_onboarding_state ON public.users (onboarding_state);
CREATE INDEX IF NOT EXISTS idx_users_plan_premium_until ON public.users (premium_until)
  WHERE plan = 'premium';

-- -----------------------------------------------------------------------------
-- TRANSACTIONS
-- Spend logging per pay cycle
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  amount NUMERIC NOT NULL CHECK (amount >= 0),
  description TEXT NOT NULL DEFAULT 'Spend',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.transactions IS 'User spend entries';

CREATE INDEX IF NOT EXISTS idx_transactions_user_created
  ON public.transactions (user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- DEBTS (Premium)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.debts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  balance NUMERIC NOT NULL CHECK (balance >= 0),
  interest_rate NUMERIC NOT NULL DEFAULT 0 CHECK (interest_rate >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.debts IS 'Premium debt tracker';

CREATE INDEX IF NOT EXISTS idx_debts_user_id ON public.debts (user_id);

-- -----------------------------------------------------------------------------
-- GOALS (Premium)
-- Savings goals
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_amount NUMERIC NOT NULL CHECK (target_amount > 0),
  current_amount NUMERIC NOT NULL DEFAULT 0 CHECK (current_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.goals IS 'Premium savings goals';

CREATE INDEX IF NOT EXISTS idx_goals_user_id ON public.goals (user_id);

-- -----------------------------------------------------------------------------
-- Auto-update updated_at on users
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_set_updated_at ON public.users;
CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Row Level Security
-- Server app uses publishable/anon key — permissive policies for MVP.
-- Tighten before production (e.g. service role only on backend).
-- -----------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_all_users" ON public.users;
CREATE POLICY "service_all_users"
  ON public.users
  FOR ALL
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "service_all_transactions" ON public.transactions;
CREATE POLICY "service_all_transactions"
  ON public.transactions
  FOR ALL
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "service_all_debts" ON public.debts;
CREATE POLICY "service_all_debts"
  ON public.debts
  FOR ALL
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "service_all_goals" ON public.goals;
CREATE POLICY "service_all_goals"
  ON public.goals
  FOR ALL
  USING (true)
  WITH CHECK (true);

-- Grant API access to Supabase roles
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

-- =============================================================================
-- Done! Verify with:
-- SELECT table_name FROM information_schema.tables
-- WHERE table_schema = 'public' AND table_name IN ('users','transactions','debts','goals');
-- =============================================================================
