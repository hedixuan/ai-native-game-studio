-- PostgreSQL Workflow Runtime prototype schema.
-- Platform domain facts stay outside the Temporal schema and remain authoritative.

CREATE TABLE workflow_runs (
  workflow_run_id UUID PRIMARY KEY,
  project_id UUID NOT NULL,
  workflow_id TEXT NOT NULL,
  definition_version INTEGER NOT NULL CHECK (definition_version > 0),
  definition_hash CHAR(64) NOT NULL,
  executor_version TEXT NOT NULL,
  definition_snapshot JSONB NOT NULL,
  input_snapshot JSONB NOT NULL,
  artifact_version_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL CHECK (status IN (
    'running', 'waiting', 'succeeded', 'failed', 'cancelled', 'reconciliation-required'
  )),
  event_sequence BIGINT NOT NULL DEFAULT 0 CHECK (event_sequence >= 0),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  cancellation_reason TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX workflow_runs_project_status_idx
  ON workflow_runs (project_id, status, updated_at DESC);

CREATE TABLE workflow_node_runs (
  node_run_id UUID PRIMARY KEY,
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(workflow_run_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL CHECK (node_type IN (
    'start', 'task', 'approval', 'timer', 'condition', 'parallel', 'join', 'end'
  )),
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'ready', 'running', 'waiting', 'succeeded', 'failed',
    'cancelled', 'reconciliation-required'
  )),
  input_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_snapshot JSONB,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at TIMESTAMPTZ,
  lease_owner TEXT,
  lease_until TIMESTAMPTZ,
  fencing_token BIGINT NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workflow_run_id, node_id),
  UNIQUE (workflow_run_id, node_run_id)
);

CREATE INDEX workflow_node_runs_ready_idx
  ON workflow_node_runs (available_at, created_at)
  WHERE status IN ('pending', 'ready');

CREATE INDEX workflow_node_runs_lease_expiry_idx
  ON workflow_node_runs (lease_until)
  WHERE status = 'running' AND lease_until IS NOT NULL;

CREATE TABLE workflow_node_dependencies (
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(workflow_run_id) ON DELETE CASCADE,
  from_node_id TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  edge_kind TEXT NOT NULL CHECK (edge_kind IN ('next', 'true', 'false', 'branch')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workflow_run_id, from_node_id, to_node_id, edge_kind),
  FOREIGN KEY (workflow_run_id, from_node_id)
    REFERENCES workflow_node_runs(workflow_run_id, node_id) ON DELETE CASCADE,
  FOREIGN KEY (workflow_run_id, to_node_id)
    REFERENCES workflow_node_runs(workflow_run_id, node_id) ON DELETE CASCADE,
  CHECK (from_node_id <> to_node_id)
);

CREATE INDEX workflow_node_dependencies_target_idx
  ON workflow_node_dependencies (workflow_run_id, to_node_id);

CREATE TABLE workflow_timers (
  timer_id UUID PRIMARY KEY,
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(workflow_run_id) ON DELETE CASCADE,
  node_run_id UUID NOT NULL REFERENCES workflow_node_runs(node_run_id) ON DELETE CASCADE,
  due_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'fired', 'cancelled')),
  lease_owner TEXT,
  lease_until TIMESTAMPTZ,
  fencing_token BIGINT NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  fired_at TIMESTAMPTZ,
  UNIQUE (node_run_id)
);

CREATE INDEX workflow_timers_due_idx
  ON workflow_timers (due_at, timer_id)
  WHERE status = 'pending';

CREATE INDEX workflow_timers_lease_expiry_idx
  ON workflow_timers (lease_until)
  WHERE status = 'claimed';

CREATE TABLE workflow_approvals (
  approval_id UUID PRIMARY KEY,
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(workflow_run_id) ON DELETE CASCADE,
  node_run_id UUID NOT NULL REFERENCES workflow_node_runs(node_run_id) ON DELETE CASCADE,
  approval_key TEXT NOT NULL,
  approval_ref TEXT NOT NULL UNIQUE,
  plan_hash CHAR(64) NOT NULL,
  workspace_revision TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'approved', 'rejected', 'expired', 'revoked', 'consumed'
  )),
  expires_at TIMESTAMPTZ NOT NULL,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  consumed_operation_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workflow_run_id, approval_key)
);

CREATE INDEX workflow_approvals_expiry_idx
  ON workflow_approvals (expires_at)
  WHERE status = 'pending';

CREATE TABLE workflow_operations (
  operation_id UUID PRIMARY KEY,
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(workflow_run_id) ON DELETE CASCADE,
  node_run_id UUID NOT NULL REFERENCES workflow_node_runs(node_run_id) ON DELETE CASCADE,
  task_run_id UUID,
  operation_key TEXT NOT NULL UNIQUE,
  operation_name TEXT NOT NULL,
  input_hash CHAR(64) NOT NULL,
  input_snapshot JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'running', 'succeeded', 'failed', 'unknown', 'reconciling'
  )),
  result_snapshot JSONB,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner TEXT,
  lease_until TIMESTAMPTZ,
  fencing_token BIGINT NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  last_error JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX workflow_operations_reconcile_idx
  ON workflow_operations (updated_at)
  WHERE status IN ('unknown', 'reconciling');

CREATE INDEX workflow_operations_lease_expiry_idx
  ON workflow_operations (lease_until)
  WHERE status = 'running' AND lease_until IS NOT NULL;

CREATE TABLE workflow_events (
  event_id UUID PRIMARY KEY,
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(workflow_run_id) ON DELETE CASCADE,
  sequence BIGINT NOT NULL CHECK (sequence > 0),
  event_type TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('platform', 'runtime', 'worker', 'operation')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workflow_run_id, sequence)
);

CREATE INDEX workflow_events_cursor_idx
  ON workflow_events (workflow_run_id, sequence);

-- Transactional invariants for the implementation:
-- 1. WorkflowRun / NodeRun state changes and their WorkflowEvent + Outbox intent
--    must commit in one PostgreSQL transaction.
-- 2. A NodeRun claim must atomically increment fencing_token and set lease_owner /
--    lease_until. Every completion must compare the same owner and fencing_token.
-- 3. An Operation row is inserted by its unique operation_key before external
--    dispatch. Retries with the same key reconcile or return the recorded result;
--    they must not blindly dispatch another side effect.
-- 4. Approval consumption and the Operation claim must be authorized and committed
--    atomically before a high-risk side effect is dispatched.
-- 5. Timer workers claim due rows with FOR UPDATE SKIP LOCKED and fencing tokens;
--    no process-local timer is authoritative.
