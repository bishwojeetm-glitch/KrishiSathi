-- Campaigns & Updates table for Krishi Sathi
CREATE TABLE IF NOT EXISTS public.campaigns (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  text TEXT DEFAULT '',
  cta TEXT DEFAULT 'Explore',
  image TEXT DEFAULT '',
  url TEXT DEFAULT '',
  placement TEXT DEFAULT 'home',
  theme TEXT DEFAULT '',
  badge TEXT DEFAULT '',
  dimensions TEXT DEFAULT '',
  expires_at TEXT DEFAULT '',
  active BOOLEAN DEFAULT true,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read campaigns" ON public.campaigns;
CREATE POLICY "Public read campaigns"
  ON public.campaigns FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Authenticated manage campaigns" ON public.campaigns;
CREATE POLICY "Authenticated manage campaigns"
  ON public.campaigns FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');
