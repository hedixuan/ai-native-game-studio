import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type {
  ApprovalDecision,
  OperationIdentity,
  OperationResult,
  WorkflowRunInput,
} from "./contracts.ts";

export interface ClaimedWorkflowNode {
  nodeRunId: string;
  workflowRunId: string;
  nodeId: string;
  nodeType: string;
  attemptCount: number;
  leaseOwner: string;
  leaseUntil: string;
  fencingToken: number;
  inputSnapshot: Record<string, unknown>;
}

export interface StoredOperation {
  operationId: string;
  operationKey: string;
  inputHash: string;
  status: string;
  resultSnapshot: unknown;
}

export class PostgresWorkflowStore {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async migrate(): Promise<void> {
    const sql = await readFile(
      new URL("../sql/001_workflow_runtime.sql", import.meta.url),
      "utf8",
    );
    await this.#pool.query(sql);
  }

  async createRun(input: WorkflowRunInput): Promise<Record<string, string>> {
    const client = await this.#pool.connect();
    const nodeRunIds: Record<string, string> = {};
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO workflow_runs (
          workflow_run_id, project_id, workflow_id, definition_version,
          definition_hash, executor_version, definition_snapshot, input_snapshot,
          artifact_version_ids, status, event_sequence
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,'running',1)`,
        [
          input.workflowRunId,
          input.projectId,
          input.definition.workflowId,
          input.definition.version,
          input.definitionHash,
          input.executorVersion,
          JSON.stringify(input.definition),
          JSON.stringify(input.inputSnapshot),
          JSON.stringify(input.artifactVersionIds),
        ],
      );

      for (const node of input.definition.nodes) {
        const nodeRunId = randomUUID();
        nodeRunIds[node.id] = nodeRunId;
        await client.query(
          `INSERT INTO workflow_node_runs (
            node_run_id, workflow_run_id, node_id, node_type, status, input_snapshot
          ) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
          [
            nodeRunId,
            input.workflowRunId,
            node.id,
            node.type,
            node.type === "start" ? "succeeded" : "pending",
            JSON.stringify(node.type === "task" ? node.input : {}),
          ],
        );
      }

      for (const edge of input.definition.edges) {
        await client.query(
          `INSERT INTO workflow_node_dependencies (
            workflow_run_id, from_node_id, to_node_id, edge_kind
          ) VALUES ($1,$2,$3,$4)`,
          [input.workflowRunId, edge.from, edge.to, edge.kind],
        );
      }

      const initialEdges = input.definition.edges.filter(
        (edge) => edge.from === input.definition.entryNodeId && edge.kind === "next",
      );
      for (const edge of initialEdges) {
        await client.query(
          `UPDATE workflow_node_runs
           SET status='ready', revision=revision+1, updated_at=clock_timestamp()
           WHERE workflow_run_id=$1 AND node_id=$2 AND status='pending'`,
          [input.workflowRunId, edge.to],
        );
      }

      await client.query(
        `INSERT INTO workflow_events (
          event_id, workflow_run_id, sequence, event_type, source, payload
        ) VALUES ($1,$2,1,'workflow.started','platform',$3::jsonb)`,
        [
          randomUUID(),
          input.workflowRunId,
          JSON.stringify({
            workflowId: input.definition.workflowId,
            definitionVersion: input.definition.version,
            definitionHash: input.definitionHash,
            executorVersion: input.executorVersion,
          }),
        ],
      );
      await client.query("COMMIT");
      return nodeRunIds;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async #appendEventInTransaction(
    client: PoolClient,
    input: {
      workflowRunId: string;
      eventType: string;
      source: "platform" | "runtime" | "worker" | "operation";
      payload: Record<string, unknown>;
    },
  ): Promise<number> {
    const updated = await client.query(
      `UPDATE workflow_runs
       SET event_sequence=event_sequence+1, updated_at=clock_timestamp()
       WHERE workflow_run_id=$1
       RETURNING event_sequence`,
      [input.workflowRunId],
    );
    if (!updated.rowCount) throw new Error("workflow_run_not_found");
    const sequence = Number(updated.rows[0].event_sequence);
    await client.query(
      `INSERT INTO workflow_events (
        event_id, workflow_run_id, sequence, event_type, source, payload
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
      [
        randomUUID(),
        input.workflowRunId,
        sequence,
        input.eventType,
        input.source,
        JSON.stringify(input.payload),
      ],
    );
    return sequence;
  }

  async appendEvent(input: {
    workflowRunId: string;
    eventType: string;
    source: "platform" | "runtime" | "worker" | "operation";
    payload: Record<string, unknown>;
  }): Promise<number> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE workflow_runs
         SET event_sequence=event_sequence+1, updated_at=clock_timestamp()
         WHERE workflow_run_id=$1
         RETURNING event_sequence`,
        [input.workflowRunId],
      );
      if (!updated.rowCount) throw new Error("workflow_run_not_found");
      const sequence = Number(updated.rows[0].event_sequence);
      await client.query(
        `INSERT INTO workflow_events (
          event_id, workflow_run_id, sequence, event_type, source, payload
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [
          randomUUID(),
          input.workflowRunId,
          sequence,
          input.eventType,
          input.source,
          JSON.stringify(input.payload),
        ],
      );
      await client.query("COMMIT");
      return sequence;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async claimReadyNode(input: {
    ownerId: string;
    leaseSeconds: number;
  }): Promise<ClaimedWorkflowNode | null> {
    if (!Number.isFinite(input.leaseSeconds) || input.leaseSeconds <= 0) {
      throw new TypeError("leaseSeconds_must_be_positive");
    }
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query(
        `SELECT node_run_id, workflow_run_id, node_id, node_type,
                attempt_count, input_snapshot
         FROM workflow_node_runs
         WHERE (
           status='ready' AND (available_at IS NULL OR available_at <= clock_timestamp())
         ) OR (
           status='running' AND lease_until <= clock_timestamp()
         )
         ORDER BY created_at, node_run_id
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
      );
      if (!selected.rowCount) {
        await client.query("COMMIT");
        return null;
      }
      const row = selected.rows[0];
      const updated = await client.query(
        `UPDATE workflow_node_runs
         SET status='running', lease_owner=$2,
             lease_until=clock_timestamp()+make_interval(secs=>$3::double precision),
             fencing_token=fencing_token+1, attempt_count=attempt_count+1,
             started_at=COALESCE(started_at,clock_timestamp()),
             revision=revision+1, updated_at=clock_timestamp()
         WHERE node_run_id=$1
         RETURNING lease_until, fencing_token, attempt_count`,
        [row.node_run_id, input.ownerId, input.leaseSeconds],
      );
      await this.#appendEventInTransaction(client, {
        workflowRunId: row.workflow_run_id,
        eventType: "workflow.node.running",
        source: "worker",
        payload: {
          nodeRunId: row.node_run_id,
          nodeId: row.node_id,
          ownerId: input.ownerId,
          fencingToken: Number(updated.rows[0].fencing_token),
        },
      });
      await client.query("COMMIT");
      return {
        nodeRunId: row.node_run_id,
        workflowRunId: row.workflow_run_id,
        nodeId: row.node_id,
        nodeType: row.node_type,
        inputSnapshot: row.input_snapshot,
        leaseOwner: input.ownerId,
        leaseUntil: new Date(updated.rows[0].lease_until).toISOString(),
        fencingToken: Number(updated.rows[0].fencing_token),
        attemptCount: Number(updated.rows[0].attempt_count),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async completeNode(input: {
    nodeRunId: string;
    ownerId: string;
    fencingToken: number;
    status: "succeeded" | "failed" | "cancelled" | "reconciliation-required";
    output?: unknown;
  }): Promise<boolean> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE workflow_node_runs
         SET status=$4, output_snapshot=$5::jsonb,
             lease_owner=NULL, lease_until=NULL,
             completed_at=clock_timestamp(), revision=revision+1,
             updated_at=clock_timestamp()
         WHERE node_run_id=$1 AND lease_owner=$2 AND fencing_token=$3
           AND lease_until>clock_timestamp() AND status='running'
         RETURNING workflow_run_id, node_id`,
        [
          input.nodeRunId,
          input.ownerId,
          input.fencingToken,
          input.status,
          JSON.stringify(input.output ?? null),
        ],
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      await this.#appendEventInTransaction(client, {
        workflowRunId: result.rows[0].workflow_run_id,
        eventType: `workflow.node.${input.status}`,
        source: "worker",
        payload: {
          nodeRunId: input.nodeRunId,
          nodeId: result.rows[0].node_id,
          fencingToken: input.fencingToken,
        },
      });
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async createApproval(input: {
    approvalId: string;
    workflowRunId: string;
    nodeRunId: string;
    approvalKey: string;
    approvalRef: string;
    planHash: string;
    workspaceRevision: string;
    expiresAt: string;
  }): Promise<void> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO workflow_approvals (
          approval_id, workflow_run_id, node_run_id, approval_key, approval_ref,
          plan_hash, workspace_revision, status, expires_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8)`,
        [
          input.approvalId,
          input.workflowRunId,
          input.nodeRunId,
          input.approvalKey,
          input.approvalRef,
          input.planHash,
          input.workspaceRevision,
          input.expiresAt,
        ],
      );
      await this.#appendEventInTransaction(client, {
        workflowRunId: input.workflowRunId,
        eventType: "workflow.approval.created",
        source: "platform",
        payload: {
          approvalRef: input.approvalRef,
          approvalKey: input.approvalKey,
          nodeRunId: input.nodeRunId,
          planHash: input.planHash,
          workspaceRevision: input.workspaceRevision,
          expiresAt: input.expiresAt,
        },
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async decideApproval(input: {
    approvalRef: string;
    planHash: string;
    workspaceRevision: string;
    decidedBy: string;
    decision: ApprovalDecision["decision"];
  }): Promise<boolean> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE workflow_approvals
         SET status=$5, decided_by=$4, decided_at=clock_timestamp()
         WHERE approval_ref=$1 AND plan_hash=$2 AND workspace_revision=$3
           AND status='pending' AND expires_at>clock_timestamp()
         RETURNING workflow_run_id, node_run_id, status`,
        [
          input.approvalRef,
          input.planHash,
          input.workspaceRevision,
          input.decidedBy,
          input.decision === "approved" ? "approved" : "rejected",
        ],
      );
      if (!result.rowCount) {
        await client.query("COMMIT");
        return false;
      }
      await this.#appendEventInTransaction(client, {
        workflowRunId: result.rows[0].workflow_run_id,
        eventType: `workflow.approval.${result.rows[0].status}`,
        source: "platform",
        payload: {
          approvalRef: input.approvalRef,
          nodeRunId: result.rows[0].node_run_id,
          decidedBy: input.decidedBy,
        },
      });
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async consumeApproval(approvalRef: string): Promise<boolean> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE workflow_approvals
         SET status='consumed', consumed_at=clock_timestamp()
         WHERE approval_ref=$1 AND status='approved'
           AND consumed_at IS NULL AND expires_at>clock_timestamp()
         RETURNING workflow_run_id, node_run_id`,
        [approvalRef],
      );
      if (!result.rowCount) {
        await client.query("COMMIT");
        return false;
      }
      await this.#appendEventInTransaction(client, {
        workflowRunId: result.rows[0].workflow_run_id,
        eventType: "workflow.approval.consumed",
        source: "platform",
        payload: { approvalRef, nodeRunId: result.rows[0].node_run_id },
      });
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async insertOperation(input: {
    operationId: string;
    identity: OperationIdentity;
    inputHash: string;
    inputSnapshot: Record<string, unknown>;
  }): Promise<{ created: boolean; operation: StoredOperation }> {
    const inserted = await this.#pool.query(
      `INSERT INTO workflow_operations (
        operation_id, workflow_run_id, node_run_id, task_run_id, operation_key,
        operation_name, input_hash, input_snapshot, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'pending')
      ON CONFLICT (operation_key) DO NOTHING
      RETURNING operation_id, operation_key, input_hash, status, result_snapshot`,
      [
        input.operationId,
        input.identity.workflowRunId,
        input.identity.nodeRunId,
        input.identity.taskRunId,
        input.identity.operationKey,
        input.identity.operationName,
        input.inputHash,
        JSON.stringify(input.inputSnapshot),
      ],
    );
    const created = inserted.rowCount === 1;
    const row = created
      ? inserted.rows[0]
      : (await this.#pool.query(
          `SELECT operation_id, operation_key, input_hash, status, result_snapshot
           FROM workflow_operations WHERE operation_key=$1`,
          [input.identity.operationKey],
        )).rows[0];
    if (!row) throw new Error("operation_insert_or_lookup_failed");
    if (row.input_hash !== input.inputHash) {
      throw new Error("operation_key_input_conflict");
    }
    return {
      created,
      operation: {
        operationId: row.operation_id,
        operationKey: row.operation_key,
        inputHash: row.input_hash,
        status: row.status,
        resultSnapshot: row.result_snapshot,
      },
    };
  }

  async claimOperation(input: {
    operationKey: string;
    ownerId: string;
    leaseSeconds: number;
  }): Promise<{
    operationId: string;
    operationKey: string;
    status: string;
    attemptCount: number;
    leaseOwner?: string;
    leaseUntil?: string;
    fencingToken: number;
  } | null> {
    if (!Number.isFinite(input.leaseSeconds) || input.leaseSeconds <= 0) {
      throw new TypeError("leaseSeconds_must_be_positive");
    }
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query(
        `SELECT operation_id, operation_key, workflow_run_id, node_run_id,
                status, attempt_count, lease_until, fencing_token,
                (lease_until <= clock_timestamp()) AS lease_expired
         FROM workflow_operations
         WHERE operation_key=$1
         FOR UPDATE`,
        [input.operationKey],
      );
      if (!selected.rowCount) {
        await client.query("ROLLBACK");
        return null;
      }
      const row = selected.rows[0];
      if (
        row.status === "running" &&
        row.lease_expired === true
      ) {
        // A lost lease does not prove the external side effect failed.
        // Mark it unknown and require Reconcile instead of redispatching.
        await client.query(
          `UPDATE workflow_operations
           SET status='unknown', lease_owner=NULL, lease_until=NULL,
               updated_at=clock_timestamp()
           WHERE operation_key=$1 AND status='running'`,
          [input.operationKey],
        );
        await this.#appendEventInTransaction(client, {
          workflowRunId: row.workflow_run_id,
          eventType: "workflow.operation.unknown",
          source: "operation",
          payload: {
            operationId: row.operation_id,
            operationKey: input.operationKey,
            nodeRunId: row.node_run_id,
            reason: "operation_lease_expired",
          },
        });
        await client.query("COMMIT");
        return {
          operationId: row.operation_id,
          operationKey: row.operation_key,
          status: "unknown",
          attemptCount: Number(row.attempt_count),
          fencingToken: Number(row.fencing_token),
        };
      }
      if (row.status !== "pending") {
        await client.query("COMMIT");
        return null;
      }
      const updated = await client.query(
        `UPDATE workflow_operations
         SET status='running', lease_owner=$2,
             lease_until=clock_timestamp()+make_interval(secs=>$3::double precision),
             fencing_token=fencing_token+1, attempt_count=attempt_count+1,
             updated_at=clock_timestamp()
         WHERE operation_key=$1
         RETURNING operation_id, operation_key, status, attempt_count,
                   lease_owner, lease_until, fencing_token`,
        [input.operationKey, input.ownerId, input.leaseSeconds],
      );
      await this.#appendEventInTransaction(client, {
        workflowRunId: row.workflow_run_id,
        eventType: "workflow.operation.running",
        source: "operation",
        payload: {
          operationId: row.operation_id,
          operationKey: input.operationKey,
          ownerId: input.ownerId,
          fencingToken: Number(updated.rows[0].fencing_token),
        },
      });
      await client.query("COMMIT");
      const claimed = updated.rows[0];
      return {
        operationId: claimed.operation_id,
        operationKey: claimed.operation_key,
        status: claimed.status,
        attemptCount: Number(claimed.attempt_count),
        leaseOwner: claimed.lease_owner,
        leaseUntil: new Date(claimed.lease_until).toISOString(),
        fencingToken: Number(claimed.fencing_token),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async recordOperationResult(input: {
    operationKey: string;
    ownerId: string;
    fencingToken: number;
    result: OperationResult;
  }): Promise<boolean> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE workflow_operations
         SET status=$4, result_snapshot=$5::jsonb,
             lease_owner=NULL, lease_until=NULL,
             completed_at=CASE WHEN $4 IN ('succeeded','failed') THEN clock_timestamp() ELSE NULL END,
             updated_at=clock_timestamp()
         WHERE operation_key=$1 AND lease_owner=$2 AND fencing_token=$3
           AND lease_until>clock_timestamp() AND status='running'
         RETURNING workflow_run_id, node_run_id, operation_id`,
        [
          input.operationKey,
          input.ownerId,
          input.fencingToken,
          input.result.status,
          JSON.stringify(input.result),
        ],
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      await this.#appendEventInTransaction(client, {
        workflowRunId: updated.rows[0].workflow_run_id,
        eventType: `workflow.operation.${input.result.status}`,
        source: "operation",
        payload: {
          operationId: updated.rows[0].operation_id,
          operationKey: input.operationKey,
          nodeRunId: updated.rows[0].node_run_id,
        },
      });
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async consumeApprovalAndInsertOperation(input: {
    approvalRef: string;
    planHash: string;
    workspaceRevision: string;
    operationId: string;
    identity: OperationIdentity;
    inputHash: string;
    inputSnapshot: Record<string, unknown>;
  }): Promise<{ created: boolean; operation: StoredOperation } | null> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const approval = await client.query(
        `SELECT status, workflow_run_id, node_run_id, plan_hash, workspace_revision, expires_at,
                (expires_at > clock_timestamp()) AS is_unexpired,
                consumed_operation_key
         FROM workflow_approvals
         WHERE approval_ref=$1
         FOR UPDATE`,
        [input.approvalRef],
      );
      if (!approval.rowCount) {
        await client.query("ROLLBACK");
        return null;
      }
      const row = approval.rows[0];
      if (
        row.plan_hash !== input.planHash ||
        row.workspace_revision !== input.workspaceRevision ||
        row.is_unexpired !== true
      ) {
        await client.query("ROLLBACK");
        return null;
      }

      if (row.status === "consumed") {
        if (row.consumed_operation_key !== input.identity.operationKey) {
          await client.query("ROLLBACK");
          return null;
        }
        const existing = await client.query(
          `SELECT operation_id, operation_key, input_hash, status, result_snapshot
           FROM workflow_operations WHERE operation_key=$1`,
          [input.identity.operationKey],
        );
        if (!existing.rowCount || existing.rows[0].input_hash !== input.inputHash) {
          throw new Error("consumed_approval_operation_mismatch");
        }
        await client.query("COMMIT");
        const operation = existing.rows[0];
        return {
          created: false,
          operation: {
            operationId: operation.operation_id,
            operationKey: operation.operation_key,
            inputHash: operation.input_hash,
            status: operation.status,
            resultSnapshot: operation.result_snapshot,
          },
        };
      }

      if (row.status !== "approved") {
        await client.query("ROLLBACK");
        return null;
      }

      const inserted = await client.query(
        `INSERT INTO workflow_operations (
          operation_id, workflow_run_id, node_run_id, task_run_id, operation_key,
          operation_name, input_hash, input_snapshot, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'pending')
        ON CONFLICT (operation_key) DO NOTHING
        RETURNING operation_id, operation_key, input_hash, status, result_snapshot`,
        [
          input.operationId,
          input.identity.workflowRunId,
          input.identity.nodeRunId,
          input.identity.taskRunId,
          input.identity.operationKey,
          input.identity.operationName,
          input.inputHash,
          JSON.stringify(input.inputSnapshot),
        ],
      );
      const created = inserted.rowCount === 1;
      const operationRow = created
        ? inserted.rows[0]
        : (await client.query(
            `SELECT operation_id, operation_key, input_hash, status, result_snapshot
             FROM workflow_operations WHERE operation_key=$1`,
            [input.identity.operationKey],
          )).rows[0];
      if (!operationRow || operationRow.input_hash !== input.inputHash) {
        throw new Error("operation_key_input_conflict");
      }

      const consumed = await client.query(
        `UPDATE workflow_approvals
         SET status='consumed', consumed_at=clock_timestamp(),
             consumed_operation_key=$2
         WHERE approval_ref=$1 AND status='approved'`,
        [input.approvalRef, input.identity.operationKey],
      );
      if (consumed.rowCount !== 1) {
        throw new Error("approval_consumption_race");
      }
      await this.#appendEventInTransaction(client, {
        workflowRunId: row.workflow_run_id,
        eventType: "workflow.approval.consumed",
        source: "platform",
        payload: {
          approvalRef: input.approvalRef,
          operationKey: input.identity.operationKey,
          nodeRunId: row.node_run_id,
        },
      });
      await this.#appendEventInTransaction(client, {
        workflowRunId: row.workflow_run_id,
        eventType: `workflow.operation.${operationRow.status}`,
        source: "operation",
        payload: {
          operationId: operationRow.operation_id,
          operationKey: operationRow.operation_key,
          nodeRunId: row.node_run_id,
        },
      });
      await client.query("COMMIT");
      return {
        created,
        operation: {
          operationId: operationRow.operation_id,
          operationKey: operationRow.operation_key,
          inputHash: operationRow.input_hash,
          status: operationRow.status,
          resultSnapshot: operationRow.result_snapshot,
        },
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
