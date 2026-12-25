CREATE TABLE engine_import_operation_events (
  operation_id uuid NOT NULL REFERENCES engine_import_operations(id) ON DELETE CASCADE,
  event_index integer NOT NULL CHECK (event_index >= 0),
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  actor_ref text NOT NULL,
  reason text,
  data jsonb,
  PRIMARY KEY (operation_id, event_index)
);
ALTER TABLE engine_resource_bindings DROP CONSTRAINT engine_resource_bindings_identity_uq;
CREATE UNIQUE INDEX engine_resource_bindings_active_identity_uq
  ON engine_resource_bindings(project_id, engine_profile_id, asset_db_url, native_sub_asset_key)
  WHERE lifecycle_state = 'active';
