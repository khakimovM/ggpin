-- Migration 14 (phase 9, p9 -> main merge, security audit F-1; owner 2026-11-30): the database
-- guards of an admin session. Since P11-S6 the api role may write AdminSession (grants.sql:
-- INSERT, UPDATE of lastUsedAt / revokedAt / updatedAt only). These guards keep a compromised api
-- process from turning that grant into a session that never ends. Additive only: one CHECK and
-- one trigger; no row is changed.
--
-- * AdminSession_lifetime_check: the absolute life is at most 8 hours from the login
--   (ADMIN_SESSION_TTL_SEC = 28 800 in packages/shared admin-roles.ts, a constant, not an env
--   value), and a session is never "used" before it was opened nor after it expired. No
--   "createdAt is about now" rule here on purpose (no now() in a CHECK): the api's injected
--   clock (fake in tests) writes createdAt, not the database.
-- * AdminSession_guard (BEFORE INSERT OR UPDATE): a new session is not born revoked nor dated
--   more than 10 minutes ahead of the database clock (SA F-1a / M-1: a session "planted" with a
--   future createdAt would come alive later and stretch the 8 h; the app counts a row live only
--   within ADMIN_SESSION_CLOCK_SKEW_SEC = 5 minutes of its own clock, isSessionLive, so a plant can
--   add at most these 10 minutes; the admin e2e harness keeps its fake clock inside the window at
--   every login). revokedAt only goes NULL -> a value, once; lastUsedAt only moves forward; a
--   revoked session is frozen (only Prisma's updatedAt may still change). id, adminId, tokenHash, expiresAt, ip,
--   userAgent and createdAt are immutable for everyone (the api has no grant on them either).
--
-- SQLSTATE GG001 (immutable / forbidden state change), like every guard since migration 2. The
-- messages name the table and columns only, not even the row id (docs/03 «Qoida», 5-faza S2
-- review N2; p9 merge CR #6): a session id is a credential-adjacent value in a log.
-- Locking: Prisma runs this file in one transaction; lock_timeout makes the deploy fail fast
-- instead of queueing behind live traffic. NOT VALID + VALIDATE: existing rows are checked once.
SET lock_timeout = '5s';

ALTER TABLE "AdminSession" ADD CONSTRAINT "AdminSession_lifetime_check" CHECK (
  "expiresAt" <= "createdAt" + interval '8 hours'
  AND "lastUsedAt" >= "createdAt"
  AND "lastUsedAt" <= "expiresAt"
) NOT VALID;
ALTER TABLE "AdminSession" VALIDATE CONSTRAINT "AdminSession_lifetime_check";

CREATE FUNCTION ggpin_admin_session_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."revokedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'AdminSession cannot be created revoked'
        USING ERRCODE = 'GG001';
    END IF;
    -- timezone('UTC', ...): the columns are timestamp without time zone, written in UTC (as in
    -- ggpin_payment_intent_guard); clock_timestamp(), not now(): the real time of this statement.
    IF NEW."createdAt" > timezone('UTC', clock_timestamp()) + interval '10 minutes' THEN
      RAISE EXCEPTION 'AdminSession createdAt lies more than 10 minutes ahead of the database clock'
        USING ERRCODE = 'GG001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."adminId" IS DISTINCT FROM OLD."adminId"
     OR NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
     OR NEW."ip" IS DISTINCT FROM OLD."ip"
     OR NEW."userAgent" IS DISTINCT FROM OLD."userAgent"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'AdminSession id, adminId, tokenHash, expiresAt, ip, userAgent and createdAt are immutable'
      USING ERRCODE = 'GG001';
  END IF;

  IF OLD."revokedAt" IS NOT NULL THEN
    IF NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt"
       OR NEW."lastUsedAt" IS DISTINCT FROM OLD."lastUsedAt" THEN
      RAISE EXCEPTION 'AdminSession is revoked: revokedAt and lastUsedAt are frozen'
        USING ERRCODE = 'GG001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."lastUsedAt" < OLD."lastUsedAt" THEN
    RAISE EXCEPTION 'AdminSession lastUsedAt may only move forward'
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "AdminSession_guard" BEFORE INSERT OR UPDATE ON "AdminSession"
  FOR EACH ROW EXECUTE FUNCTION ggpin_admin_session_guard();
