import type { PoolClient } from "pg";

export type ResourceLease = {
  resourceKey: string; ownerId: string; operationId: string | null;
  leaseUntil: string; fencingToken: number;
};
export type ClaimedOutboxMessage = {
  id: string; projectId: string | null; aggregateType: string; aggregateId: string;
  aggregateVersion: number; messageType: string; schemaVersion: number;
  payload: unknown; attemptCount: number; leaseOwner: string;
  leaseUntil: string; fencingToken: number;
};

export class PostgresRuntimeRepository {
  private readonly tx: PoolClient;
  constructor(tx: PoolClient) { this.tx = tx; }

  async claimResourceLease(input: {
    resourceKey: string; ownerId: string; operationId?: string | null; leaseSeconds: number;
  }): Promise<ResourceLease | null> {
    const result = await this.tx.query(`INSERT INTO resource_leases (
      resource_key,owner_id,operation_id,lease_until,heartbeat_at,fencing_token,updated_at
    ) VALUES ($1,$2,$3,clock_timestamp()+make_interval(secs=>$4::double precision),now(),1,now())
    ON CONFLICT (resource_key) DO UPDATE SET
      owner_id=EXCLUDED.owner_id,operation_id=EXCLUDED.operation_id,
      lease_until=EXCLUDED.lease_until,heartbeat_at=clock_timestamp(),
      fencing_token=resource_leases.fencing_token+1,updated_at=clock_timestamp()
    WHERE resource_leases.lease_until IS NULL OR resource_leases.lease_until <= now()
    RETURNING resource_key,owner_id,operation_id,lease_until,fencing_token`,
    [input.resourceKey,input.ownerId,input.operationId??null,input.leaseSeconds]);
    if (!result.rowCount) return null;
    const row=result.rows[0]!;
    return {resourceKey:row.resource_key,ownerId:row.owner_id,operationId:row.operation_id,
      leaseUntil:new Date(row.lease_until).toISOString(),fencingToken:Number(row.fencing_token)};
  }

  async renewResourceLease(input: {
    resourceKey: string; ownerId: string; fencingToken: number; leaseSeconds: number;
  }): Promise<boolean> {
    const result=await this.tx.query(`UPDATE resource_leases SET
      lease_until=clock_timestamp()+make_interval(secs=>$4::double precision),heartbeat_at=clock_timestamp(),updated_at=clock_timestamp()
      WHERE resource_key=$1 AND owner_id=$2 AND fencing_token=$3 AND lease_until>clock_timestamp()`,
    [input.resourceKey,input.ownerId,input.fencingToken,input.leaseSeconds]);
    return result.rowCount===1;
  }

  async releaseResourceLease(input: {
    resourceKey: string; ownerId: string; fencingToken: number;
  }): Promise<boolean> {
    const result=await this.tx.query(`UPDATE resource_leases SET owner_id=NULL,operation_id=NULL,
      lease_until=NULL,heartbeat_at=clock_timestamp(),updated_at=clock_timestamp()
      WHERE resource_key=$1 AND owner_id=$2 AND fencing_token=$3`,
    [input.resourceKey,input.ownerId,input.fencingToken]);
    return result.rowCount===1;
  }

  async isResourceLeaseCurrent(input: {
    resourceKey: string; ownerId: string; fencingToken: number;
  }): Promise<boolean> {
    const result=await this.tx.query(`SELECT 1 FROM resource_leases
      WHERE resource_key=$1 AND owner_id=$2 AND fencing_token=$3 AND lease_until>clock_timestamp()`,
    [input.resourceKey,input.ownerId,input.fencingToken]);
    return result.rowCount===1;
  }

  async claimOutboxMessages(input: {
    ownerId: string; limit: number; leaseSeconds: number; projectId?: string | null;
  }): Promise<ClaimedOutboxMessage[]> {
    const result=await this.tx.query(`WITH candidates AS (
      SELECT candidate.id FROM outbox_messages AS candidate
      WHERE candidate.available_at<=clock_timestamp()
        AND (candidate.status='pending' OR (candidate.status='leased' AND candidate.lease_until<=clock_timestamp()))
        AND ($4::uuid IS NULL OR candidate.project_id=$4::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM outbox_messages AS earlier
          WHERE earlier.aggregate_type=candidate.aggregate_type
            AND earlier.aggregate_id=candidate.aggregate_id
            AND earlier.status<>'delivered'
            AND (earlier.aggregate_version,earlier.created_at,earlier.id)
              < (candidate.aggregate_version,candidate.created_at,candidate.id)
        )
      ORDER BY candidate.available_at,candidate.created_at,candidate.id
      FOR UPDATE SKIP LOCKED
      LIMIT $1
    )
    UPDATE outbox_messages AS message SET
      status='leased',lease_owner=$2,
      lease_until=clock_timestamp()+make_interval(secs=>$3::double precision),
      fencing_token=message.fencing_token+1,attempt_count=message.attempt_count+1
    FROM candidates
    WHERE message.id=candidates.id
    RETURNING message.id,message.project_id,message.aggregate_type,message.aggregate_id,
      message.aggregate_version,message.message_type,message.schema_version,message.payload,
      message.attempt_count,message.lease_owner,message.lease_until,message.fencing_token`,
    [input.limit,input.ownerId,input.leaseSeconds,input.projectId??null]);
    return result.rows.map(row=>({
      id:row.id,projectId:row.project_id,aggregateType:row.aggregate_type,aggregateId:row.aggregate_id,
      aggregateVersion:Number(row.aggregate_version),messageType:row.message_type,
      schemaVersion:Number(row.schema_version),payload:row.payload,attemptCount:Number(row.attempt_count),
      leaseOwner:row.lease_owner,leaseUntil:new Date(row.lease_until).toISOString(),
      fencingToken:Number(row.fencing_token),
    }));
  }

  async renewOutboxMessage(input: {
    messageId: string; ownerId: string; fencingToken: number; leaseSeconds: number;
  }): Promise<boolean> {
    const result=await this.tx.query(`UPDATE outbox_messages SET
      lease_until=clock_timestamp()+make_interval(secs=>$4::double precision)
      WHERE id=$1 AND status='leased' AND lease_owner=$2 AND fencing_token=$3
        AND lease_until>clock_timestamp()`,
    [input.messageId,input.ownerId,input.fencingToken,input.leaseSeconds]);
    return result.rowCount===1;
  }

  async acknowledgeOutboxMessage(input: {
    messageId: string; ownerId: string; fencingToken: number;
  }): Promise<boolean> {
    const result=await this.tx.query(`UPDATE outbox_messages SET
      status='delivered',delivered_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL
      WHERE id=$1 AND status='leased' AND lease_owner=$2 AND fencing_token=$3 AND lease_until>clock_timestamp()`,
    [input.messageId,input.ownerId,input.fencingToken]);
    return result.rowCount===1;
  }

  async retryOutboxMessage(input: {
    messageId: string; ownerId: string; fencingToken: number;
    availableAt: string; error: unknown; deadLetter?: boolean;
  }): Promise<boolean> {
    const result=await this.tx.query(`UPDATE outbox_messages SET
      status=$5,available_at=$4,lease_owner=NULL,lease_until=NULL,last_error=$6::jsonb
      WHERE id=$1 AND status='leased' AND lease_owner=$2 AND fencing_token=$3 AND lease_until>clock_timestamp()`,
    [input.messageId,input.ownerId,input.fencingToken,input.availableAt,
      input.deadLetter===true?"dead_letter":"pending",
      input.error==null?null:JSON.stringify(input.error)]);
    return result.rowCount===1;
  }

  async recordInboxMessage(input: {
    consumerName: string; messageId: string; resultDigest?: string | null;
  }): Promise<boolean> {
    const result=await this.tx.query(`INSERT INTO inbox_messages(consumer_name,message_id,result_digest)
      VALUES ($1,$2,$3) ON CONFLICT (consumer_name,message_id) DO NOTHING RETURNING message_id`,
    [input.consumerName,input.messageId,input.resultDigest??null]);
    return result.rowCount===1;
  }
}
