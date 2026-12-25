-- Platform transactional foundation.
-- This migration deliberately owns only runtime and Engine Import persistence.
-- Project / Artifact aggregate tables will be introduced by their owning modules.

CREATE TABLE engine_import_operations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  engine_profile_id uuid NOT NULL,
  artifact_version_id uuid NOT NULL,
  representation_id uuid NOT NULL,
  source_digest text NOT NULL,
  import_profile_ref jsonb NOT NULL,
  adapter_id text NOT NULL,
  adapter_version text NOT NULL,
  contract_version text NOT NULL,
  idempotency_scope text NOT NULL,
  idempotency_key text NOT NULL,
  request_digest text NOT NULL,
  plan_hash text NOT NULL,
  workspace_snapshot_ref jsonb NOT NULL,
  adapter_plan_ref jsonb,
  adapter_workspace_snapshot_ref jsonb,
  capability_snapshot_ref jsonb,
  input_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_required boolean NOT NULL DEFAULT false,
  approval_ref jsonb,
  adapter_operation_ref jsonb,
  source_task_run_id uuid,
  created_by text NOT NULL,
  status text NOT NULL CHECK (status IN (
    'planned', 'awaiting_approval', 'applying', 'cancel_requested',
    'reconciling', 'unknown', 'partially_succeeded', 'succeeded',
    'failed', 'rejected', 'expired', 'cancelled', 'closed_with_exceptions'
  )),
  status_reason text,
  lock_ref jsonb,
  retry_of_operation_id uuid REFERENCES engine_import_operations(id),
  supersedes_operation_id uuid REFERENCES engine_import_operations(id),
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CONSTRAINT engine_import_operations_idempotency_uq
    UNIQUE (idempotency_scope, idempotency_key)
);

CREATE INDEX engine_import_operations_project_created_idx
  ON engine_import_operations(project_id, created_at DESC);
CREATE INDEX engine_import_operations_status_created_idx
  ON engine_import_operations(status, created_at);

CREATE TABLE engine_resource_bindings (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  engine_profile_id uuid NOT NULL,
  artifact_version_id uuid NOT NULL,
  representation_id uuid NOT NULL,
  asset_db_url text NOT NULL,
  native_path text,
  native_sub_asset_key text NOT NULL DEFAULT '$root',
  native_resource jsonb NOT NULL,
  source_content_digest text NOT NULL,
  imported_content_digest text,
  meta_digest text,
  import_profile_ref jsonb NOT NULL,
  lifecycle_state text NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'superseded', 'retired')),
  integrity_state text NOT NULL DEFAULT 'unverified'
    CHECK (integrity_state IN ('unverified', 'valid', 'stale', 'missing', 'conflict', 'invalid')),
  created_by_operation_id uuid NOT NULL REFERENCES engine_import_operations(id),
  last_successful_operation_id uuid NOT NULL REFERENCES engine_import_operations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_observed_at timestamptz,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CONSTRAINT engine_resource_bindings_identity_uq
    UNIQUE (project_id, engine_profile_id, asset_db_url, native_sub_asset_key)
);

CREATE INDEX engine_resource_bindings_artifact_idx
  ON engine_resource_bindings(project_id, artifact_version_id, representation_id);

CREATE TABLE engine_import_items (
  id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES engine_import_operations(id) ON DELETE CASCADE,
  target_asset_db_url text NOT NULL,
  target_native_path text,
  source_content_ref jsonb NOT NULL,
  source_digest text NOT NULL,
  expected_asset_type text NOT NULL,
  planned_action text NOT NULL DEFAULT 'import',
  status text NOT NULL CHECK (status IN (
    'planned', 'conflict', 'applying', 'unknown', 'imported',
    'reused', 'failed', 'skipped', 'cancelled'
  )),
  adapter_operation_ref jsonb,
  binding_id uuid REFERENCES engine_resource_bindings(id),
  observed_asset_info_digest text,
  error jsonb,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT engine_import_items_operation_target_uq
    UNIQUE (operation_id, target_asset_db_url)
);

CREATE INDEX engine_import_items_operation_status_idx
  ON engine_import_items(operation_id, status);

CREATE TABLE audit_events (
  id uuid PRIMARY KEY,
  project_id uuid,
  actor_ref text NOT NULL,
  event_type text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  reason text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_events_project_time_idx
  ON audit_events(project_id, occurred_at DESC);
CREATE INDEX audit_events_subject_idx
  ON audit_events(subject_type, subject_id, occurred_at DESC);

CREATE TABLE outbox_messages (
  id uuid PRIMARY KEY,
  project_id uuid,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  aggregate_version bigint NOT NULL,
  message_type text NOT NULL,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'delivered', 'dead_letter')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_until timestamptz,
  fencing_token bigint NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  last_error jsonb
);

CREATE INDEX outbox_messages_dispatch_idx
  ON outbox_messages(available_at, created_at)
  WHERE status IN ('pending', 'leased');
CREATE INDEX outbox_messages_aggregate_idx
  ON outbox_messages(aggregate_type, aggregate_id, aggregate_version);

CREATE TABLE inbox_messages (
  consumer_name text NOT NULL,
  message_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  result_digest text,
  PRIMARY KEY (consumer_name, message_id)
);

CREATE TABLE resource_leases (
  resource_key text PRIMARY KEY,
  owner_id text,
  operation_id uuid REFERENCES engine_import_operations(id),
  lease_until timestamptz,
  heartbeat_at timestamptz,
  fencing_token bigint NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (owner_id IS NULL AND lease_until IS NULL)
    OR (owner_id IS NOT NULL AND lease_until IS NOT NULL)
  )
);

CREATE INDEX resource_leases_expiry_idx
  ON resource_leases(lease_until)
  WHERE owner_id IS NOT NULL;
