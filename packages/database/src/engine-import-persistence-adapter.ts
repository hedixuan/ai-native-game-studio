import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { PostgresUnitOfWork } from "./postgres-unit-of-work.ts";
import {
  PostgresEngineImportRepository,
  type EngineImportOperation,
  type EngineResourceBinding,
} from "./engine-import-repository.ts";
import { PostgresRuntimeRepository } from "./runtime-repository.ts";

type AdapterPort = {
  describeCapabilities(input: unknown): Promise<unknown>;
  preview(input: unknown): Promise<unknown>;
  apply(input: unknown): Promise<unknown>;
  reconcile(input: unknown): Promise<unknown>;
};
type ExternalPorts = {
  adapter: AdapterPort;
  workspaceRevision: { capture(input: unknown): Promise<unknown> };
  authorization: { verify(input: unknown): Promise<unknown> };
};
type LockRef = {
  resourceKey: string;
  ownerId: string;
  fencingToken: number;
  leaseUntil: string;
};
type OperationLike = EngineImportOperation & { lockRef: LockRef | null };

function stableUuid(value: string): string {
  const bytes = createHash("sha256").update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function asLockRef(value: unknown): LockRef | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<LockRef>;
  if (typeof candidate.resourceKey !== "string" ||
      typeof candidate.ownerId !== "string" ||
      typeof candidate.fencingToken !== "number" ||
      typeof candidate.leaseUntil !== "string") return null;
  return candidate as LockRef;
}

function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Composes the Engine Import domain ports over the PostgreSQL repositories.
 *
 * Repository calls made inside unitOfWork.transaction share one PoolClient.
 * External adapter, workspace and authorization calls remain outside database
 * transactions and are delegated to explicitly supplied ports.
 */
export class PostgresEngineImportPersistenceAdapter {
  private readonly pool: Pool;
  private readonly unitOfWork: PostgresUnitOfWork;
  private readonly context = new AsyncLocalStorage<PoolClient>();
  private readonly external: ExternalPorts;
  private readonly leaseSeconds: number;

  constructor(input: {
    pool: Pool;
    adapter: AdapterPort;
    workspaceRevision: ExternalPorts["workspaceRevision"];
    authorization: ExternalPorts["authorization"];
    leaseSeconds?: number;
  }) {
    this.pool = input.pool;
    this.unitOfWork = new PostgresUnitOfWork(input.pool);
    this.external = {
      adapter: input.adapter,
      workspaceRevision: input.workspaceRevision,
      authorization: input.authorization,
    };
    this.leaseSeconds = input.leaseSeconds ?? 90;
    if (!Number.isFinite(this.leaseSeconds) || this.leaseSeconds <= 0) {
      throw new TypeError("leaseSeconds must be a positive finite number.");
    }
  }

  private currentTx(): PoolClient {
    const tx = this.context.getStore();
    if (!tx) throw new Error("A PostgreSQL unit-of-work transaction is required for this write.");
    return tx;
  }

  private async withTransaction<T>(work: (tx: PoolClient) => Promise<T>, readOnly = false): Promise<T> {
    const current = this.context.getStore();
    if (current) return work(current);
    return this.unitOfWork.transaction(tx => this.context.run(tx, () => work(tx)), { readOnly });
  }

  private repository(): PostgresEngineImportRepository {
    return new PostgresEngineImportRepository(this.currentTx());
  }

  private runtimeRepository(): PostgresRuntimeRepository {
    return new PostgresRuntimeRepository(this.currentTx());
  }

  readonly ports = {
    adapter: {
      describeCapabilities: (input: unknown) => this.external.adapter.describeCapabilities(input),
      preview: (input: unknown) => this.external.adapter.preview(input),
      apply: (input: unknown) => this.external.adapter.apply(input),
      reconcile: (input: unknown) => this.external.adapter.reconcile(input),
    },
    operationRepository: {
      findById: (id: string) => this.withTransaction(tx =>
        new PostgresEngineImportRepository(tx).findById(id), true),
      findByIdempotency: (scope: string, key: string) => this.withTransaction(tx =>
        new PostgresEngineImportRepository(tx).findByIdempotency(scope, key), true),
      save: async (operation: EngineImportOperation) => {
        const repo = this.repository();
        const exists = await this.currentTx().query(
          "SELECT 1 FROM engine_import_operations WHERE id=$1",
          [operation.id],
        );
        if (!exists.rowCount) {
          await repo.insert(operation);
          return;
        }
        const lock = asLockRef((operation as OperationLike).lockRef);
        if (lock) {
          await repo.saveWithLease(operation, {
            resourceKey: lock.resourceKey,
            ownerId: lock.ownerId,
            fencingToken: lock.fencingToken,
          });
          return;
        }
        await repo.save(operation);
      },
    },
    itemRepository: {
      saveMany: (items: Parameters<PostgresEngineImportRepository["saveItems"]>[0]) =>
        this.repository().saveItems(items),
    },
    bindingRepository: {
      saveMany: async (bindings: EngineResourceBinding[]) => {
        const repo = this.repository();
        for (const binding of bindings) {
          const existing = await repo.findBindingById(binding.id);
          if (existing) await repo.saveBinding(binding);
          else await repo.insertBindings([binding]);
        }
      },
    },
    unitOfWork: {
      transaction: <T>(work: () => Promise<T>) =>
        this.unitOfWork.transaction(tx => this.context.run(tx, work)),
    },
    workspaceRevision: {
      capture: (input: unknown) => this.external.workspaceRevision.capture(input),
    },
    lockManager: {
      acquire: async (input: {
        projectId: string;
        engineProfileId: string;
        targets: string[];
        ownerRef: string;
      }) => {
        // A project+engine scoped lease serializes imports that may touch
        // overlapping AssetDB state while preserving one fencing boundary.
        const resourceKey = `engine-import:${input.projectId}:${input.engineProfileId}`;
        const lease = await this.unitOfWork.transaction(tx => {
          const runtime = new PostgresRuntimeRepository(tx);
          return runtime.claimResourceLease({
            resourceKey,
            ownerId: input.ownerRef,
            operationId: input.ownerRef,
            leaseSeconds: this.leaseSeconds,
          });
        });
        if (!lease) {
          const error = new Error("Another Engine Import operation currently owns this project/engine lease.") as Error & { code: string };
          error.code = "engine_import_lease_busy";
          throw error;
        }
        return {
          lockRef: {
            resourceKey: lease.resourceKey,
            ownerId: lease.ownerId,
            fencingToken: lease.fencingToken,
            leaseUntil: lease.leaseUntil,
          } satisfies LockRef,
        };
      },
      release: async (input: { lockRef?: unknown; ownerRef?: string }) => {
        const lock = asLockRef(input.lockRef);
        if (!lock) return false;
        return this.unitOfWork.transaction(tx =>
          new PostgresRuntimeRepository(tx).releaseResourceLease({
            resourceKey: lock.resourceKey,
            ownerId: input.ownerRef ?? lock.ownerId,
            fencingToken: lock.fencingToken,
          }),
        );
      },
    },
    authorization: {
      verify: (input: unknown) => this.external.authorization.verify(input),
    },
    evidence: {
      append: async (event: {
        type: string;
        operationId: string;
        capturedAt?: string;
        payload?: unknown;
        actorRef?: string;
        reason?: string | null;
      }) => {
        const tx = this.currentTx();
        const operation = await tx.query(
          "SELECT project_id FROM engine_import_operations WHERE id=$1",
          [event.operationId],
        );
        if (!operation.rowCount) throw new Error("Evidence references an unknown Engine Import operation.");
        await tx.query(`INSERT INTO audit_events (
          id,project_id,actor_ref,event_type,subject_type,subject_id,reason,payload,occurred_at
        ) VALUES ($1,$2,$3,$4,'engine_import_operation',$5,$6,$7::jsonb,$8)`,
        [randomUUID(), operation.rows[0]!.project_id, event.actorRef ?? "system",
          event.type, event.operationId, event.reason ?? null, json(event.payload),
          event.capturedAt ?? new Date().toISOString()]);
      },
    },
    outbox: {
      append: async (event: {
        id: string;
        type: string;
        aggregateId: string;
        occurredAt: string;
        payload?: unknown;
      }) => {
        const tx = this.currentTx();
        const aggregate = await tx.query(
          "SELECT project_id,row_version FROM engine_import_operations WHERE id=$1",
          [event.aggregateId],
        );
        if (!aggregate.rowCount) throw new Error("Outbox references an unknown Engine Import operation.");
        const id = stableUuid(event.id);
        await tx.query(`INSERT INTO outbox_messages (
          id,project_id,aggregate_type,aggregate_id,aggregate_version,message_type,
          schema_version,payload,created_at
        ) VALUES ($1,$2,'engine_import_operation',$3,$4,$5,1,$6::jsonb,$7)
        ON CONFLICT (id) DO NOTHING`,
        [id, aggregate.rows[0]!.project_id, event.aggregateId,
          Number(aggregate.rows[0]!.row_version), event.type, json(event.payload),
          event.occurredAt]);
      },
    },
  };
}
