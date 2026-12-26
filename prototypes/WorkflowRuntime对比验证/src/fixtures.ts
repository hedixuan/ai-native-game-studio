import type { WorkflowDefinition } from "./contracts.ts";

export const approvalAndRetryWorkflow: WorkflowDefinition = {
  workflowId: "fixture-approval-and-retry",
  version: 1,
  entryNodeId: "start",
  nodes: [
    { id: "start", type: "start" },
    {
      id: "prepare",
      type: "task",
      operationName: "project.prepare",
      input: { source: "starter-template" },
      risk: "R0",
    },
    {
      id: "approval",
      type: "approval",
      approvalKey: "approve-project-publish",
      expiresAfterMs: 60 * 60 * 1000,
    },
    {
      id: "publish",
      type: "task",
      operationName: "project.publish",
      input: { target: "preview" },
      risk: "R2",
    },
    { id: "end", type: "end" },
  ],
  edges: [
    { from: "start", to: "prepare", kind: "next" },
    { from: "prepare", to: "approval", kind: "next" },
    { from: "approval", to: "publish", kind: "next" },
    { from: "publish", to: "end", kind: "next" },
  ],
};

export const parallelJoinWorkflow: WorkflowDefinition = {
  workflowId: "fixture-parallel-join",
  version: 1,
  entryNodeId: "start",
  nodes: [
    { id: "start", type: "start" },
    {
      id: "parallel",
      type: "parallel",
      branchEntryNodeIds: ["art", "code"],
      joinNodeId: "join",
    },
    {
      id: "art",
      type: "task",
      operationName: "asset.generate",
      input: { assetType: "sprite" },
      risk: "R1",
    },
    {
      id: "code",
      type: "task",
      operationName: "code.implement",
      input: { feature: "inventory" },
      risk: "R1",
    },
    { id: "join", type: "join", policy: "all-succeeded" },
    { id: "verify", type: "task", operationName: "build.verify", input: {}, risk: "R0" },
    { id: "end", type: "end" },
  ],
  edges: [
    { from: "start", to: "parallel", kind: "next" },
    { from: "parallel", to: "art", kind: "branch" },
    { from: "parallel", to: "code", kind: "branch" },
    { from: "art", to: "join", kind: "next" },
    { from: "code", to: "join", kind: "next" },
    { from: "join", to: "verify", kind: "next" },
    { from: "verify", to: "end", kind: "next" },
  ],
};

export const conditionalWorkflow: WorkflowDefinition = {
  workflowId: "fixture-conditional",
  version: 1,
  entryNodeId: "start",
  nodes: [
    { id: "start", type: "start" },
    {
      id: "condition",
      type: "condition",
      inputPath: "build.passed",
      equals: true,
    },
    {
      id: "success",
      type: "task",
      operationName: "release.prepare",
      input: {},
      risk: "R0",
    },
    {
      id: "failure",
      type: "task",
      operationName: "issue.create",
      input: { severity: "high" },
      risk: "R0",
    },
    { id: "end", type: "end" },
  ],
  edges: [
    { from: "start", to: "condition", kind: "next" },
    { from: "condition", to: "success", kind: "true" },
    { from: "condition", to: "failure", kind: "false" },
    { from: "success", to: "end", kind: "next" },
    { from: "failure", to: "end", kind: "next" },
  ],
};
