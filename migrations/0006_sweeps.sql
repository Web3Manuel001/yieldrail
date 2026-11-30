-- Sweep rules: per-investor idle-balance floors that drive the auto-sweep
-- job. One rule per investor + product; re-posting updates it in place.

CREATE TABLE sweep_rules (
  id TEXT PRIMARY KEY,
  investor_id TEXT NOT NULL REFERENCES investors(id),
  product_id TEXT NOT NULL,
  -- Amount to KEEP liquid; any balance above this is eligible to sweep.
  keep_idle_minor INTEGER NOT NULL CHECK (keep_idle_minor >= 0),
  -- Minimum excess worth sweeping (dust floor), default 1 USDC.
  min_sweep_minor INTEGER NOT NULL DEFAULT 10000000
    CHECK (min_sweep_minor > 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (investor_id, product_id)
);

CREATE INDEX ix_sweep_rules_investor ON sweep_rules (investor_id);
