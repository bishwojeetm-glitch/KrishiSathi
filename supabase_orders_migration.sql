-- Ensure orders table has seller/customer contact columns and proper RLS policies
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS product_id bigint,
  ADD COLUMN IF NOT EXISTS seller_id uuid,
  ADD COLUMN IF NOT EXISTS seller_role text,
  ADD COLUMN IF NOT EXISTS buyer_phone text,
  ADD COLUMN IF NOT EXISTS buyer_email text,
  ADD COLUMN IF NOT EXISTS delivery_location text;

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

-- Customers can place their own orders
DROP POLICY IF EXISTS "Users can insert own orders" ON public.orders;
CREATE POLICY "Users can insert own orders"
  ON public.orders FOR INSERT
  WITH CHECK (auth.uid() = buyer_id);

-- Customers see their own orders; sellers/farmers see orders for their products; admins see all orders
DROP POLICY IF EXISTS "Users can view relevant orders" ON public.orders;
CREATE POLICY "Users can view relevant orders"
  ON public.orders FOR SELECT
  USING (
    auth.uid() = buyer_id
    OR auth.uid() = seller_id
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND lower(p.role) IN ('superadmin', 'admin')
    )
  );

-- Sellers and admins can update order status
DROP POLICY IF EXISTS "Sellers and admins can update orders" ON public.orders;
CREATE POLICY "Sellers and admins can update orders"
  ON public.orders FOR UPDATE
  USING (
    auth.uid() = seller_id
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND lower(p.role) IN ('superadmin', 'admin')
    )
  );
