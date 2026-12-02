ALTER TABLE public.uniform_orders
  ADD COLUMN IF NOT EXISTS idempotency_key UUID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_uniform_orders_member_idempotency_key
  ON public.uniform_orders(member_id, idempotency_key)
  WHERE member_id IS NOT NULL AND idempotency_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.create_uniform_order(
  p_member_id UUID,
  p_taille TEXT,
  p_quantity INTEGER,
  p_total_amount INTEGER,
  p_notes TEXT,
  p_payment_method TEXT,
  p_payment_ref TEXT,
  p_payment_proof_path TEXT,
  p_idempotency_key UUID
)
RETURNS SETOF public.uniform_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  next_cycle INTEGER;
  existing_order public.uniform_orders;
  created_order public.uniform_orders;
BEGIN
  IF p_member_id IS NULL OR p_idempotency_key IS NULL
    OR p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 10
    OR p_total_amount IS NULL OR p_total_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_UNIFORM_ORDER';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_member_id::TEXT, 0));

  SELECT * INTO existing_order
  FROM public.uniform_orders
  WHERE member_id = p_member_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF existing_order.taille IS DISTINCT FROM p_taille
      OR existing_order.quantity IS DISTINCT FROM p_quantity
      OR existing_order.total_amount IS DISTINCT FROM p_total_amount
      OR existing_order.notes IS DISTINCT FROM p_notes
      OR existing_order.payment_method IS DISTINCT FROM p_payment_method
      OR existing_order.payment_ref IS DISTINCT FROM p_payment_ref THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEXT existing_order;
    RETURN;
  END IF;

  SELECT COALESCE(MAX(cycle), 0) + 1
  INTO next_cycle
  FROM public.uniform_orders
  WHERE member_id = p_member_id;

  INSERT INTO public.uniform_orders (
    member_id, cycle, taille, quantity, total_amount, notes,
    payment_method, payment_ref, payment_proof_path, idempotency_key
  ) VALUES (
    p_member_id, next_cycle, p_taille, p_quantity, p_total_amount, p_notes,
    p_payment_method, p_payment_ref, p_payment_proof_path, p_idempotency_key
  )
  RETURNING * INTO created_order;

  RETURN NEXT created_order;
END;
$$;

REVOKE ALL ON FUNCTION public.create_uniform_order(UUID, TEXT, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_uniform_order(UUID, TEXT, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_uniform_order(UUID, TEXT, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID)
  TO service_role;
