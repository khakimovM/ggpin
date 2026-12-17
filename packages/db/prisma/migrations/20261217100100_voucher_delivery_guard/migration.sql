-- Migration voucher_delivery_guard (2026-12-17): an order of a VOUCHER product becomes DELIVERED only
-- with its SOLD voucher, so "delivered" can never mean "no code was stored". Additive only: one new
-- function and one new trigger on "Order"; no column, row or existing trigger is changed.
--
-- * Checked at COMMIT (DEFERRABLE INITIALLY DEFERRED, as Order_delivered_reward_check), so the code
--   and the delivery may be written in either order inside one transaction.
-- * Only the move TO DELIVERED fires it: an order delivered before this migration, its later refund
--   and every other transition are never looked at.
-- * Two separate statements on purpose. The first reads only Product.deliveryType, which both
--   delivering roles may read already, and every other product (Stars, Premium, game ids, logins)
--   returns there: "Voucher" is not named, so their deliveries need no privilege on it. They keep
--   working between this migration and grants.sql, and after a rollback to the previous grants.
--
-- Locking: CREATE TRIGGER blocks writes to "Order" for a moment, reads go on; lock_timeout makes the
-- deploy fail fast instead of queueing in front of live traffic.
SET lock_timeout = '5s';

CREATE FUNCTION ggpin_order_voucher_delivered_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  delivery public."DeliveryType";
BEGIN
  SELECT p."deliveryType" INTO delivery FROM public."Product" p WHERE p."id" = NEW."productId";
  IF delivery IS DISTINCT FROM 'VOUCHER' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."Voucher" v WHERE v."orderId" = NEW."id" AND v."status" = 'SOLD'
  ) THEN
    RAISE EXCEPTION 'Order % of a VOUCHER product is DELIVERED without its SOLD voucher', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Order_voucher_delivered_check" AFTER UPDATE OF "status" ON "Order"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'DELIVERED' AND OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION ggpin_order_voucher_delivered_check();
