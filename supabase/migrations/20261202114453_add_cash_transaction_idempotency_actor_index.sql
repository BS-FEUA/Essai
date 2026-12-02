CREATE INDEX IF NOT EXISTS idx_cash_transactions_idempotency_actor_id
  ON public.cash_transactions(idempotency_actor_id);
