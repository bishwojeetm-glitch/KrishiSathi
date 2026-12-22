-- Krishi Sathi Supabase Schema Finalization
-- Run this in Supabase Dashboard -> SQL Editor

-- 1. Extend profiles for Seller Onboarding & Admin Verification
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS seller_type text,
  ADD COLUMN IF NOT EXISTS business_name text,
  ADD COLUMN IF NOT EXISTS reg_no text,
  ADD COLUMN IF NOT EXISTS primary_products text,
  ADD COLUMN IF NOT EXISTS verification_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS custom_categories text[] DEFAULT '{}';

-- 2. App Settings table for Admin-configurable Idle Timeout & Custom Categories
CREATE TABLE IF NOT EXISTS public.app_settings (
  id text PRIMARY KEY DEFAULT 'global',
  idle_timeout_mins integer NOT NULL DEFAULT 30,
  custom_perm_categories text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.app_settings (id, idle_timeout_mins, custom_perm_categories)
VALUES ('global', 30, '{}')
ON CONFLICT (id) DO NOTHING;

-- 3. Enable RLS on app_settings (read for all, write for authenticated/admin)
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'app_settings' AND policyname = 'Allow public read app_settings'
  ) THEN
    CREATE POLICY "Allow public read app_settings" ON public.app_settings FOR SELECT USING (true);
  END IF;
END $$;
