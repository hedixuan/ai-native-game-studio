import { Context } from "@temporalio/activity";
import type {
  OperationPort,
  OperationResult,
  OperationIdentity,
} from "./contracts.ts";

export interface TemporalActivities {
  executeOperation(input: {
    identity: OperationIdentity;
    payload: Record<string, unknown>;
  }): Promise<OperationResult>;
}

export function createTemporalActivities(
  operationPort: OperationPort,
): TemporalActivities {
  return {
    async executeOperation(input) {
      const context = Context.current();
      context.heartbeat({
        phase: "operation-dispatch",
        operationKey: input.identity.operationKey,
      });
      return await operationPort.execute({
        identity: input.identity,
        payload: input.payload,
        signal: context.cancellationSignal,
        heartbeat: (details) => context.heartbeat(details),
      });
    },
  };
}
