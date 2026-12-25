\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  operation_id uuid := gen_random_uuid();
  duplicate_rejected boolean := false;
  invalid_status_rejected boolean := false;
  binding_id uuid := gen_random_uuid();
  lease_token bigint;
BEGIN
  INSERT INTO engine_import_operations (
    id, project_id, engine_profile_id, artifact_version_id, representation_id,
    source_digest, import_profile_ref, adapter_id, adapter_version, contract_version,
    idempotency_scope, idempotency_key, request_digest, plan_hash,
    workspace_snapshot_ref, created_by, status
  ) VALUES (
    operation_id, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
    'sha256:test', '{}'::jsonb, 'cocos', '0.1.0', '1',
    'project:test:adapter:cocos', 'idempotency:test', 'request:test', 'plan:test',
    '{}'::jsonb, 'test-actor', 'planned'
  );

  BEGIN
    INSERT INTO engine_import_operations (
      id, project_id, engine_profile_id, artifact_version_id, representation_id,
      source_digest, import_profile_ref, adapter_id, adapter_version, contract_version,
      idempotency_scope, idempotency_key, request_digest, plan_hash,
      workspace_snapshot_ref, created_by, status
    ) VALUES (
      gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
      'sha256:test', '{}'::jsonb, 'cocos', '0.1.0', '1',
      'project:test:adapter:cocos', 'idempotency:test', 'request:other', 'plan:other',
      '{}'::jsonb, 'test-actor', 'planned'
    );
  EXCEPTION WHEN unique_violation THEN
    duplicate_rejected := true;
  END;

  IF NOT duplicate_rejected THEN
    RAISE EXCEPTION 'idempotency uniqueness constraint did not reject duplicate key';
  END IF;

  BEGIN
    UPDATE engine_import_operations SET status = 'made_up' WHERE id = operation_id;
  EXCEPTION WHEN check_violation THEN
    invalid_status_rejected := true;
  END;

  IF NOT invalid_status_rejected THEN
    RAISE EXCEPTION 'operation status constraint did not reject invalid status';
  END IF;

  INSERT INTO engine_resource_bindings (
    id, project_id, engine_profile_id, artifact_version_id, representation_id,
    asset_db_url, native_sub_asset_key, native_resource, source_content_digest,
    import_profile_ref, created_by_operation_id, last_successful_operation_id
  )
  SELECT binding_id, project_id, engine_profile_id, artifact_version_id, representation_id,
    'db://assets/test.png', '$root', '{}'::jsonb, 'sha256:test',
    '{}'::jsonb, id, id
  FROM engine_import_operations WHERE id = operation_id;

  BEGIN
    INSERT INTO engine_resource_bindings (
      id, project_id, engine_profile_id, artifact_version_id, representation_id,
      asset_db_url, native_sub_asset_key, native_resource, source_content_digest,
      import_profile_ref, created_by_operation_id, last_successful_operation_id
    )
    SELECT gen_random_uuid(), project_id, engine_profile_id, gen_random_uuid(), gen_random_uuid(),
      'db://assets/test.png', '$root', '{}'::jsonb, 'sha256:other',
      '{}'::jsonb, id, id
    FROM engine_import_operations WHERE id = operation_id;
    RAISE EXCEPTION 'binding identity uniqueness constraint did not reject duplicate identity';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  INSERT INTO resource_leases(resource_key, owner_id, lease_until, fencing_token)
  VALUES ('test:resource', 'worker-a', now() + interval '30 seconds', 1)
  ON CONFLICT (resource_key) DO UPDATE
    SET fencing_token = resource_leases.fencing_token + 1
  RETURNING fencing_token INTO lease_token;

  IF lease_token <> 1 THEN
    RAISE EXCEPTION 'unexpected initial fencing token: %', lease_token;
  END IF;

  UPDATE resource_leases
    SET fencing_token = fencing_token + 1
    WHERE resource_key = 'test:resource'
    RETURNING fencing_token INTO lease_token;

  IF lease_token <> 2 THEN
    RAISE EXCEPTION 'fencing token did not increase monotonically: %', lease_token;
  END IF;
END $$;

ROLLBACK;
