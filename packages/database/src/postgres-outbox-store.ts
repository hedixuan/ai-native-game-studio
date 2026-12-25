import type { OutboxMessage, OutboxStore } from "@studio/runtime/outbox-dispatcher";
import type { Pool } from "pg";
import { PostgresUnitOfWork } from "./postgres-unit-of-work.ts";
import { PostgresRuntimeRepository } from "./runtime-repository.ts";

export class PostgresOutboxStore implements OutboxStore {
  private readonly unitOfWork: PostgresUnitOfWork;

  constructor(pool: Pool) {
    this.unitOfWork = new PostgresUnitOfWork(pool);
  }

  async claim(input: Parameters<OutboxStore["claim"]>[0]): Promise<OutboxMessage[]> {
    return this.unitOfWork.transaction(async tx => {
      const messages = await new PostgresRuntimeRepository(tx).claimOutboxMessages(input);
      return messages.map(message => ({
        ...message,
        leaseOwner: input.ownerId,
      }));
    });
  }

  async renew(input: Parameters<OutboxStore["renew"]>[0]): Promise<boolean> {
    return this.unitOfWork.transaction(tx =>
      new PostgresRuntimeRepository(tx).renewOutboxMessage(input));
  }

  async acknowledge(input: Parameters<OutboxStore["acknowledge"]>[0]): Promise<boolean> {
    return this.unitOfWork.transaction(tx =>
      new PostgresRuntimeRepository(tx).acknowledgeOutboxMessage(input));
  }

  async retry(input: Parameters<OutboxStore["retry"]>[0]): Promise<boolean> {
    return this.unitOfWork.transaction(tx =>
      new PostgresRuntimeRepository(tx).retryOutboxMessage(input));
  }
}
