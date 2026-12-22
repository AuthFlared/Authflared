-- Signing key rotation. Which key signs follows from the dates, so no job has to switch keys at the right moment:
--   activates_at  when the key starts signing. NULL means from the start (a realm's first key, or an emergency replacement).
--                 Until then it is only published, so applications that cache the key list have it before they need it.
--   retired_at    (from 0005) when a retired key stops signing: the moment its successor starts.
--   removes_at    when the key stops being published and accepted. NULL while it has no successor.
-- `status = 'active'` still marks the newest key, at most one per realm; during the wait it is the one about to take over.
ALTER TABLE signing_keys ADD COLUMN activates_at INTEGER;
ALTER TABLE signing_keys ADD COLUMN removes_at INTEGER;

-- Rotate automatically after this many days. NULL: only when an administrator asks.
ALTER TABLE realms ADD COLUMN signing_key_rotation_days INTEGER
  CHECK (signing_key_rotation_days IS NULL OR signing_key_rotation_days BETWEEN 7 AND 365);
