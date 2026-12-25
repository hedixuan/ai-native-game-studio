import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
export type IsolationLevel = "read committed" | "repeatable read" | "serializable";
export interface SqlExecutor {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>>;
}
export class PostgresUnitOfWork {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }
  async transaction<T>(work: (tx: PoolClient) => Promise<T>, options: { isolation?: IsolationLevel; readOnly?: boolean } = {}): Promise<T> {
    const isolation = options.isolation ?? "read committed";
    if (!["read committed", "repeatable read", "serializable"].includes(isolation)) {
      throw new TypeError("Unsupported PostgreSQL isolation level.");
    }
    const client = await this.pool.connect();
    let began = false;
    try {
      const mode = options.readOnly ? " READ ONLY" : "";
      await client.query(`BEGIN ISOLATION LEVEL ${isolation.toUpperCase()}${mode}`);
      began = true;
      const result = await work(client);
      await client.query("COMMIT");
      began = false;
      return result;
    } catch (error) {
      if (began) { try { await client.query("ROLLBACK"); } catch { /* Keep the original error. */ } }
      throw error;
    } finally { client.release(); }
  }
}
export class OptimisticConcurrencyError extends Error {
  readonly code = "optimistic_concurrency_conflict";
  readonly aggregate: string;
  readonly id: string;
  constructor(aggregate: string, id: string) {
    super(`${aggregate} ${id} was changed by another transaction.`);
    this.name = "OptimisticConcurrencyError"; this.aggregate = aggregate; this.id = id;
  }
}
export class UniqueConstraintError extends Error {
  readonly code = "unique_constraint_conflict";
  readonly constraint: string;
  constructor(constraint: string, cause?: unknown) {
    super(`Unique constraint conflict: ${constraint}`, { cause });
    this.name = "UniqueConstraintError"; this.constraint = constraint;
  }
}
export function mapPostgresError(error: unknown): unknown {
  if (!error || typeof error !== "object") return error;
  const pgError = error as { code?: string; constraint?: string };
  if (pgError.code === "23505") return new UniqueConstraintError(pgError.constraint ?? "unknown", error);
  return error;
}

export class LeaseOwnershipError extends Error {
  readonly code = "lease_ownership_lost";
  readonly resourceKey: string;
  constructor(resourceKey: string) {
    super(`Lease ownership is no longer valid for resource ${resourceKey}.`);
    this.name = "LeaseOwnershipError";
    this.resourceKey = resourceKey;
  }
}
