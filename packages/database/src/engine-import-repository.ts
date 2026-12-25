import type { PoolClient } from "pg";
import { LeaseOwnershipError, OptimisticConcurrencyError, mapPostgresError } from "./postgres-unit-of-work.ts";
type ImportItem = {
  id: string; targetAssetDbUrl: string; targetNativePath: string | null; sourceContentRef: unknown;
  sourceDigest: string; expectedAssetType: string; plannedAction: string; status: string;
  adapterOperationRef: unknown; bindingId: string | null; observedAssetInfoDigest: string | null;
  error: unknown; rowVersion: number;
};
type ImportEvent = { type: string; at: string; actorRef: string; reason?: string | null; data?: unknown };
export type EngineImportOperation = {
  id: string; projectId: string; engineProfileId: string; artifactVersionId: string; representationId: string;
  sourceDigest: string; importProfileRef: unknown;
  idempotency: { scope: string; key: string; requestDigest: string };
  adapter: { id: string; version: string; contractVersion: string };
  plan: { hash: string; workspaceSnapshotRef: unknown; adapterPlanRef?: unknown; adapterWorkspaceSnapshotRef?: unknown; capabilitySnapshotRef?: unknown };
  approvalRequired: boolean; approvalRef: unknown; adapterOperationRef: unknown; sourceTaskRunId: string | null;
  createdBy: string; createdAt: string; startedAt: string | null; completedAt: string | null;
  status: string; statusReason: string | null; lockRef: unknown; retryOfOperationId: string | null;
  supersedesOperationId: string | null; rowVersion: number; items: ImportItem[]; events: ImportEvent[];
};
export type EngineResourceBinding = {
  id: string; projectId: string; engineProfileId: string; artifactVersionId: string; representationId: string;
  assetDbUrl: string; nativePath?: string | null; nativeSubAssetKey?: string; nativeResource: unknown;
  sourceContentDigest: string; importedContentDigest?: string | null; metaDigest?: string | null;
  importProfileRef: unknown; lifecycleState: string; integrityState: string;
  createdByOperationId: string; lastSuccessfulOperationId: string; createdAt?: string;
  lastObservedAt?: string | null; rowVersion: number;
};
const json = (value: unknown) => value == null ? null : JSON.stringify(value);
const iso = (value: Date | string | null) => value == null ? null : new Date(value).toISOString();

export class PostgresEngineImportRepository {
  private readonly tx: PoolClient;
  constructor(tx: PoolClient) { this.tx = tx; }

  async insert(operation: EngineImportOperation): Promise<void> {
    try {
      await this.tx.query(`INSERT INTO engine_import_operations (
        id, project_id, engine_profile_id, artifact_version_id, representation_id, source_digest,
        import_profile_ref, adapter_id, adapter_version, contract_version, idempotency_scope,
        idempotency_key, request_digest, plan_hash, workspace_snapshot_ref, adapter_plan_ref,
        adapter_workspace_snapshot_ref, capability_snapshot_ref, input_snapshot, approval_required,
        approval_ref, adapter_operation_ref, source_task_run_id, created_by, status, status_reason,
        lock_ref, retry_of_operation_id, supersedes_operation_id, row_version, created_at, started_at, completed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,
        $17::jsonb,$18::jsonb,$19::jsonb,$20,$21::jsonb,$22::jsonb,$23,$24,$25,$26,$27::jsonb,$28,$29,$30,$31,$32,$33)`,
      [operation.id,operation.projectId,operation.engineProfileId,operation.artifactVersionId,operation.representationId,
       operation.sourceDigest,json(operation.importProfileRef),operation.adapter.id,operation.adapter.version,
       operation.adapter.contractVersion,operation.idempotency.scope,operation.idempotency.key,operation.idempotency.requestDigest,
       operation.plan.hash,json(operation.plan.workspaceSnapshotRef),json(operation.plan.adapterPlanRef),
       json(operation.plan.adapterWorkspaceSnapshotRef),json(operation.plan.capabilitySnapshotRef),
       json({ sourceTaskRunId: operation.sourceTaskRunId }),operation.approvalRequired,json(operation.approvalRef),
       json(operation.adapterOperationRef),operation.sourceTaskRunId,operation.createdBy,operation.status,
       operation.statusReason,json(operation.lockRef),operation.retryOfOperationId,operation.supersedesOperationId,
       operation.rowVersion,operation.createdAt,operation.startedAt,operation.completedAt]);
      await this.insertEvents(operation.id, operation.events, 0);
      await this.insertItems(operation.id, operation.items);
    } catch (error) { throw mapPostgresError(error); }
  }

  async findById(id: string): Promise<EngineImportOperation | null> {
    const result = await this.tx.query("SELECT * FROM engine_import_operations WHERE id=$1", [id]);
    if (!result.rowCount) return null;
    const row = result.rows[0]!;
    const [items, events] = await Promise.all([
      this.tx.query("SELECT * FROM engine_import_items WHERE operation_id=$1 ORDER BY created_at,id", [id]),
      this.tx.query("SELECT * FROM engine_import_operation_events WHERE operation_id=$1 ORDER BY event_index", [id]),
    ]);
    return {
      id: row.id, projectId: row.project_id, engineProfileId: row.engine_profile_id,
      artifactVersionId: row.artifact_version_id, representationId: row.representation_id,
      sourceDigest: row.source_digest, importProfileRef: row.import_profile_ref,
      idempotency: { scope: row.idempotency_scope, key: row.idempotency_key, requestDigest: row.request_digest },
      adapter: { id: row.adapter_id, version: row.adapter_version, contractVersion: row.contract_version },
      plan: { hash: row.plan_hash, workspaceSnapshotRef: row.workspace_snapshot_ref,
        adapterPlanRef: row.adapter_plan_ref, adapterWorkspaceSnapshotRef: row.adapter_workspace_snapshot_ref,
        capabilitySnapshotRef: row.capability_snapshot_ref },
      approvalRequired: row.approval_required, approvalRef: row.approval_ref,
      adapterOperationRef: row.adapter_operation_ref, sourceTaskRunId: row.source_task_run_id,
      createdBy: row.created_by, createdAt: iso(row.created_at)!, startedAt: iso(row.started_at),
      completedAt: iso(row.completed_at), status: row.status, statusReason: row.status_reason,
      lockRef: row.lock_ref, retryOfOperationId: row.retry_of_operation_id,
      supersedesOperationId: row.supersedes_operation_id, rowVersion: Number(row.row_version),
      items: items.rows.map(item => ({
        id: item.id, targetAssetDbUrl: item.target_asset_db_url, targetNativePath: item.target_native_path,
        sourceContentRef: item.source_content_ref, sourceDigest: item.source_digest,
        expectedAssetType: item.expected_asset_type, plannedAction: item.planned_action, status: item.status,
        adapterOperationRef: item.adapter_operation_ref, bindingId: item.binding_id,
        observedAssetInfoDigest: item.observed_asset_info_digest, error: item.error, rowVersion: Number(item.row_version),
      })),
      events: events.rows.map(event => ({
        type: event.event_type, at: iso(event.occurred_at)!, actorRef: event.actor_ref,
        reason: event.reason, data: event.data,
      })),
    };
  }

  async findByIdempotency(scope: string, key: string): Promise<EngineImportOperation | null> {
    const result = await this.tx.query("SELECT id FROM engine_import_operations WHERE idempotency_scope=$1 AND idempotency_key=$2", [scope,key]);
    return result.rowCount ? this.findById(result.rows[0]!.id) : null;
  }

  async save(operation: EngineImportOperation): Promise<void> {
    const expected = operation.rowVersion - 1;
    const result = await this.tx.query(`UPDATE engine_import_operations SET status=$2,status_reason=$3,
      approval_ref=$4::jsonb,adapter_operation_ref=$5::jsonb,lock_ref=$6::jsonb,started_at=$7,
      completed_at=$8,row_version=$9 WHERE id=$1 AND row_version=$10`,
    [operation.id,operation.status,operation.statusReason,json(operation.approvalRef),
     json(operation.adapterOperationRef),json(operation.lockRef),operation.startedAt,
     operation.completedAt,operation.rowVersion,expected]);
    if (result.rowCount !== 1) throw new OptimisticConcurrencyError("EngineImportOperation",operation.id);
    await this.insertEvents(operation.id,operation.events,expected);
  }

  async saveWithLease(operation: EngineImportOperation, lease: {
    resourceKey: string; ownerId: string; fencingToken: number;
  }): Promise<void> {
    const expected = operation.rowVersion - 1;
    const result = await this.tx.query(`UPDATE engine_import_operations SET status=$2,status_reason=$3,
      approval_ref=$4::jsonb,adapter_operation_ref=$5::jsonb,lock_ref=$6::jsonb,started_at=$7,
      completed_at=$8,row_version=$9
      WHERE id=$1 AND row_version=$10 AND EXISTS (
        SELECT 1 FROM resource_leases
        WHERE resource_key=$11 AND owner_id=$12 AND fencing_token=$13
          AND lease_until>clock_timestamp()
      )`,
    [operation.id,operation.status,operation.statusReason,json(operation.approvalRef),
      json(operation.adapterOperationRef),json(operation.lockRef),operation.startedAt,
      operation.completedAt,operation.rowVersion,expected,lease.resourceKey,lease.ownerId,lease.fencingToken]);
    if (result.rowCount !== 1) {
      const currentLease = await this.tx.query(`SELECT 1 FROM resource_leases
        WHERE resource_key=$1 AND owner_id=$2 AND fencing_token=$3 AND lease_until>clock_timestamp()`,
      [lease.resourceKey,lease.ownerId,lease.fencingToken]);
      if (!currentLease.rowCount) throw new LeaseOwnershipError(lease.resourceKey);
      throw new OptimisticConcurrencyError("EngineImportOperation",operation.id);
    }
    await this.insertEvents(operation.id,operation.events,expected);
  }

  async saveItems(items: ImportItem[]): Promise<void> {
    for (const item of items) {
      const expected = item.rowVersion - 1;
      if (expected < 1) continue;
      const result = await this.tx.query(`UPDATE engine_import_items SET status=$2,
        adapter_operation_ref=$3::jsonb,binding_id=$4,observed_asset_info_digest=$5,error=$6::jsonb,
        row_version=$7,updated_at=now() WHERE id=$1 AND row_version=$8`,
      [item.id,item.status,json(item.adapterOperationRef),item.bindingId,item.observedAssetInfoDigest,
       json(item.error),item.rowVersion,expected]);
      if (result.rowCount === 1) continue;
      const current = await this.tx.query("SELECT row_version FROM engine_import_items WHERE id=$1",[item.id]);
      if (!current.rowCount || Number(current.rows[0]!.row_version) !== item.rowVersion)
        throw new OptimisticConcurrencyError("EngineImportItem",item.id);
    }
  }

  async insertBindings(bindings: EngineResourceBinding[]): Promise<void> {
    for (const b of bindings) {
      try {
        await this.tx.query(`INSERT INTO engine_resource_bindings (
          id,project_id,engine_profile_id,artifact_version_id,representation_id,asset_db_url,native_path,
          native_sub_asset_key,native_resource,source_content_digest,imported_content_digest,meta_digest,
          import_profile_ref,lifecycle_state,integrity_state,created_by_operation_id,last_successful_operation_id,
          created_at,last_observed_at,row_version
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20)`,
        [b.id,b.projectId,b.engineProfileId,b.artifactVersionId,b.representationId,b.assetDbUrl,b.nativePath??null,
         b.nativeSubAssetKey??"$root",json(b.nativeResource),b.sourceContentDigest,b.importedContentDigest??null,
         b.metaDigest??null,json(b.importProfileRef),b.lifecycleState,b.integrityState,b.createdByOperationId,
         b.lastSuccessfulOperationId,b.createdAt??new Date().toISOString(),b.lastObservedAt??null,b.rowVersion]);
      } catch (error) { throw mapPostgresError(error); }
    }
  }

  async findBindingById(id: string): Promise<EngineResourceBinding | null> {
    const result = await this.tx.query("SELECT * FROM engine_resource_bindings WHERE id=$1", [id]);
    return result.rowCount ? this.mapBinding(result.rows[0]!) : null;
  }

  async findActiveBindingByIdentity(input: {
    projectId: string; engineProfileId: string; assetDbUrl: string; nativeSubAssetKey?: string;
  }): Promise<EngineResourceBinding | null> {
    const result = await this.tx.query(`SELECT * FROM engine_resource_bindings
      WHERE project_id=$1 AND engine_profile_id=$2 AND asset_db_url=$3
        AND native_sub_asset_key=$4 AND lifecycle_state='active'`,
    [input.projectId,input.engineProfileId,input.assetDbUrl,input.nativeSubAssetKey??"$root"]);
    return result.rowCount ? this.mapBinding(result.rows[0]!) : null;
  }

  async saveBinding(binding: EngineResourceBinding): Promise<void> {
    const expected = binding.rowVersion - 1;
    const result = await this.tx.query(`UPDATE engine_resource_bindings SET
      lifecycle_state=$2,integrity_state=$3,imported_content_digest=$4,meta_digest=$5,
      last_successful_operation_id=$6,last_observed_at=$7,row_version=$8
      WHERE id=$1 AND row_version=$9`,
    [binding.id,binding.lifecycleState,binding.integrityState,binding.importedContentDigest??null,
      binding.metaDigest??null,binding.lastSuccessfulOperationId,binding.lastObservedAt??null,
      binding.rowVersion,expected]);
    if (result.rowCount === 1) return;
    const current = await this.tx.query("SELECT row_version FROM engine_resource_bindings WHERE id=$1",[binding.id]);
    if (!current.rowCount || Number(current.rows[0]!.row_version) !== binding.rowVersion)
      throw new OptimisticConcurrencyError("EngineResourceBinding",binding.id);
  }

  private mapBinding(row: Record<string, any>): EngineResourceBinding {
    return {
      id: row.id,projectId: row.project_id,engineProfileId: row.engine_profile_id,
      artifactVersionId: row.artifact_version_id,representationId: row.representation_id,
      assetDbUrl: row.asset_db_url,nativePath: row.native_path,nativeSubAssetKey: row.native_sub_asset_key,
      nativeResource: row.native_resource,sourceContentDigest: row.source_content_digest,
      importedContentDigest: row.imported_content_digest,metaDigest: row.meta_digest,
      importProfileRef: row.import_profile_ref,lifecycleState: row.lifecycle_state,
      integrityState: row.integrity_state,createdByOperationId: row.created_by_operation_id,
      lastSuccessfulOperationId: row.last_successful_operation_id,createdAt: iso(row.created_at)!,
      lastObservedAt: iso(row.last_observed_at),rowVersion: Number(row.row_version),
    };
  }

  private async insertItems(operationId: string, items: ImportItem[]): Promise<void> {
    for (const item of items) {
      await this.tx.query(`INSERT INTO engine_import_items (
        id,operation_id,target_asset_db_url,target_native_path,source_content_ref,source_digest,
        expected_asset_type,planned_action,status,adapter_operation_ref,binding_id,
        observed_asset_info_digest,error,row_version
      ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11,$12,$13::jsonb,$14)`,
      [item.id,operationId,item.targetAssetDbUrl,item.targetNativePath,json(item.sourceContentRef),
       item.sourceDigest,item.expectedAssetType,item.plannedAction,item.status,json(item.adapterOperationRef),
       item.bindingId,item.observedAssetInfoDigest,json(item.error),item.rowVersion]);
    }
  }

  private async insertEvents(operationId: string, events: ImportEvent[], fromVersion: number): Promise<void> {
    for (let index=fromVersion; index<events.length; index++) {
      const event=events[index]!;
      await this.tx.query(`INSERT INTO engine_import_operation_events
        (operation_id,event_index,event_type,occurred_at,actor_ref,reason,data)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [operationId,index,event.type,event.at,event.actorRef,event.reason??null,json(event.data)]);
    }
  }
}
