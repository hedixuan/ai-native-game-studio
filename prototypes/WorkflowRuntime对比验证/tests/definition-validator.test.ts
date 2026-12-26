import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalAndRetryWorkflow,
  conditionalWorkflow,
  parallelJoinWorkflow,
} from "../src/fixtures.ts";
import { validateWorkflowDefinition } from "../src/definition-validator.ts";

test("accepts the approval and retry workflow fixture", () => {
  assert.deepEqual(validateWorkflowDefinition(approvalAndRetryWorkflow), []);
});

test("accepts the parallel and join workflow fixture", () => {
  assert.deepEqual(validateWorkflowDefinition(parallelJoinWorkflow), []);
});

test("accepts the conditional workflow fixture", () => {
  assert.deepEqual(validateWorkflowDefinition(conditionalWorkflow), []);
});

test("rejects duplicate node IDs and invalid edge references", () => {
  const invalid = {
    ...conditionalWorkflow,
    nodes: [
      ...conditionalWorkflow.nodes,
      { id: "success", type: "end" as const },
    ],
    edges: [
      ...conditionalWorkflow.edges,
      { from: "missing", to: "success", kind: "next" as const },
    ],
  };

  const issues = validateWorkflowDefinition(invalid);
  assert.ok(issues.some((issue) => issue.code === "node_id_duplicate"));
  assert.ok(issues.some((issue) => issue.code === "edge_references_unknown_node"));
});

test("rejects cycles rather than silently accepting unbounded loops", () => {
  const invalid = {
    ...conditionalWorkflow,
    edges: [
      ...conditionalWorkflow.edges,
      { from: "success", to: "condition", kind: "next" as const },
    ],
  };

  const issues = validateWorkflowDefinition(invalid);
  assert.ok(issues.some((issue) => issue.code === "workflow_cycle_not_supported"));
});

test("rejects a parallel node whose join reference does not target a Join node", () => {
  const invalid = {
    ...parallelJoinWorkflow,
    nodes: parallelJoinWorkflow.nodes.map((node) =>
      node.id === "parallel" && node.type === "parallel"
        ? { ...node, joinNodeId: "end" }
        : node,
    ),
  };

  const issues = validateWorkflowDefinition(invalid);
  assert.ok(issues.some((issue) => issue.code === "parallel_join_node_invalid"));
});
