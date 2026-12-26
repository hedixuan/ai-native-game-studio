import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from "./contracts.ts";

export interface DefinitionIssue {
  code: string;
  subjectId?: string;
}

function outgoing(edges: WorkflowEdge[], from: string): WorkflowEdge[] {
  return edges.filter((edge) => edge.from === from);
}

function incoming(edges: WorkflowEdge[], to: string): WorkflowEdge[] {
  return edges.filter((edge) => edge.to === to);
}

function expectedEdgeKinds(node: WorkflowNode): string[] {
  switch (node.type) {
    case "condition":
      return ["true", "false"];
    case "parallel":
      return ["branch"];
    case "end":
      return [];
    default:
      return ["next"];
  }
}

export function validateWorkflowDefinition(
  definition: WorkflowDefinition,
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const nodeById = new Map<string, WorkflowNode>();

  if (!definition.workflowId.trim()) {
    issues.push({ code: "workflow_id_required" });
  }
  if (!Number.isInteger(definition.version) || definition.version <= 0) {
    issues.push({ code: "workflow_version_invalid" });
  }

  for (const node of definition.nodes) {
    if (!node.id.trim()) {
      issues.push({ code: "node_id_required" });
      continue;
    }
    if (nodeById.has(node.id)) {
      issues.push({ code: "node_id_duplicate", subjectId: node.id });
      continue;
    }
    nodeById.set(node.id, node);

    if (node.type === "timer" && (!Number.isFinite(node.durationMs) || node.durationMs < 0)) {
      issues.push({ code: "timer_duration_invalid", subjectId: node.id });
    }
    if (node.type === "approval" && (
      !node.approvalKey.trim() ||
      !Number.isFinite(node.expiresAfterMs) ||
      node.expiresAfterMs <= 0
    )) {
      issues.push({ code: "approval_configuration_invalid", subjectId: node.id });
    }
    if (node.type === "parallel" && (
      node.branchEntryNodeIds.length < 2 ||
      new Set(node.branchEntryNodeIds).size !== node.branchEntryNodeIds.length ||
      !node.joinNodeId.trim()
    )) {
      issues.push({ code: "parallel_configuration_invalid", subjectId: node.id });
    }
  }

  const startNodes = definition.nodes.filter((node) => node.type === "start");
  if (startNodes.length !== 1) {
    issues.push({ code: "exactly_one_start_node_required" });
  } else if (startNodes[0]?.id !== definition.entryNodeId) {
    issues.push({ code: "entry_node_must_reference_start_node", subjectId: definition.entryNodeId });
  }
  if (!nodeById.has(definition.entryNodeId)) {
    issues.push({ code: "entry_node_not_found", subjectId: definition.entryNodeId });
  }
  if (!definition.nodes.some((node) => node.type === "end")) {
    issues.push({ code: "at_least_one_end_node_required" });
  }

  const edgeKeys = new Set<string>();
  for (const edge of definition.edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) {
      issues.push({ code: "edge_references_unknown_node", subjectId: edge.from });
      continue;
    }
    const key = `${edge.from}:${edge.kind}:${edge.to}`;
    if (edgeKeys.has(key)) {
      issues.push({ code: "edge_duplicate", subjectId: edge.from });
    }
    edgeKeys.add(key);
  }

  for (const node of definition.nodes) {
    const edges = outgoing(definition.edges, node.id);
    const expected = expectedEdgeKinds(node);
    if (node.type === "parallel") {
      const branchTargets = edges.filter((edge) => edge.kind === "branch").map((edge) => edge.to);
      if (
        branchTargets.length !== node.branchEntryNodeIds.length ||
        node.branchEntryNodeIds.some((id) => !branchTargets.includes(id))
      ) {
        issues.push({ code: "parallel_branch_edges_mismatch", subjectId: node.id });
      }
      if (edges.some((edge) => edge.kind !== "branch")) {
        issues.push({ code: "parallel_has_invalid_edge_kind", subjectId: node.id });
      }
      if (!nodeById.has(node.joinNodeId) || nodeById.get(node.joinNodeId)?.type !== "join") {
        issues.push({ code: "parallel_join_node_invalid", subjectId: node.id });
      }
      continue;
    }
    if (edges.length !== expected.length || expected.some((kind) => !edges.some((edge) => edge.kind === kind))) {
      issues.push({ code: "node_outgoing_edges_invalid", subjectId: node.id });
    }
    if (node.type !== "start" && incoming(definition.edges, node.id).length === 0) {
      issues.push({ code: "non_start_node_has_no_incoming_edge", subjectId: node.id });
    }
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (nodeId: string) => {
    if (visiting.has(nodeId)) {
      issues.push({ code: "workflow_cycle_not_supported", subjectId: nodeId });
      return;
    }
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    for (const edge of outgoing(definition.edges, nodeId)) visit(edge.to);
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  if (nodeById.has(definition.entryNodeId)) visit(definition.entryNodeId);
  for (const node of definition.nodes) {
    if (!visited.has(node.id)) {
      issues.push({ code: "node_unreachable_from_entry", subjectId: node.id });
    }
  }

  return issues;
}
