from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import uuid
from typing import Any


class ContractError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def canonical_digest(value: Any) -> str:
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class OperationLedger:
    """In-memory reference semantics for operation identity, idempotency and events."""

    def __init__(self):
        self.operations: dict[str, dict[str, Any]] = {}
        self.idempotency: dict[tuple[str, str], tuple[str, str]] = {}
        self.event_log: dict[str, list[dict[str, Any]]] = {}

    def submit(self, adapter_id: str, idempotency_key: str, payload: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        fingerprint = canonical_digest(payload)
        key = (adapter_id, idempotency_key)

        if key in self.idempotency:
            old_fingerprint, old_operation_ref = self.idempotency[key]
            if old_fingerprint != fingerprint:
                raise ContractError("idempotency_conflict", "An idempotency key was reused with a different request.")
            return deepcopy(self.operations[old_operation_ref]), False

        operation_ref = "operation-" + uuid.uuid4().hex[:12]
        operation = {
            "operationRef": operation_ref,
            "adapterId": adapter_id,
            "requestFingerprint": fingerprint,
            "status": "accepted",
            "createdAt": utc_now(),
            "result": None,
        }
        self.operations[operation_ref] = operation
        self.idempotency[key] = (fingerprint, operation_ref)
        self.event_log[operation_ref] = []
        self.emit(operation_ref, "operation.accepted", {"status": "accepted"})
        return deepcopy(operation), True

    def emit(self, operation_ref: str, event_type: str, data: dict[str, Any]) -> dict[str, Any]:
        if operation_ref not in self.operations:
            raise ContractError("source_missing", "Operation does not exist.")
        events = self.event_log[operation_ref]
        event = {
            "eventId": "event-" + uuid.uuid4().hex[:12],
            "source": "urn:studio:fixture-adapter",
            "operationRef": operation_ref,
            "sequence": len(events) + 1,
            "eventType": event_type,
            "occurredAt": utc_now(),
            "observedAt": utc_now(),
            "data": deepcopy(data),
        }
        events.append(event)
        return deepcopy(event)

    def set_status(self, operation_ref: str, status: str, event_type: str, data: dict[str, Any] | None = None):
        if operation_ref not in self.operations:
            raise ContractError("source_missing", "Operation does not exist.")
        self.operations[operation_ref]["status"] = status
        self.emit(operation_ref, event_type, data or {"status": status})

    def complete(self, operation_ref: str, result: dict[str, Any]):
        self.operations[operation_ref]["result"] = deepcopy(result)
        self.set_status(operation_ref, "completed", "operation.completed", {"status": "completed"})

    def get_status(self, operation_ref: str) -> dict[str, Any]:
        if operation_ref not in self.operations:
            raise ContractError("source_missing", "Operation does not exist.")
        return deepcopy(self.operations[operation_ref])

    def events_after(self, operation_ref: str, sequence: int = 0) -> list[dict[str, Any]]:
        if operation_ref not in self.event_log:
            raise ContractError("source_missing", "Operation does not exist.")
        return [deepcopy(event) for event in self.event_log[operation_ref] if event["sequence"] > sequence]

    def request_cancel(self, operation_ref: str, capability: str) -> str:
        operation = self.get_status(operation_ref)
        if capability == "unsupported":
            return "unsupported"
        if operation["status"] in {"completed", "failed", "cancelled"}:
            return "too_late"
        self.set_status(operation_ref, "cancel_requested", "operation.cancel_requested", {"status": "cancel_requested"})
        # A request is not proof that the external process stopped.
        return "requested"

    def confirm_cancel(self, operation_ref: str):
        operation = self.get_status(operation_ref)
        if operation["status"] != "cancel_requested":
            raise ContractError("invalid_state", "Cancellation was not requested.")
        self.set_status(operation_ref, "cancelled", "operation.cancelled", {"status": "cancelled"})


class FixtureGeneratorAdapter:
    def __init__(self, ledger: OperationLedger, cancellation: str = "best-effort"):
        self.ledger = ledger
        self.cancellation = cancellation
        self.results: dict[str, dict[str, Any]] = {}

    def submit(self, request: dict[str, Any]) -> dict[str, Any]:
        operation, created = self.ledger.submit(
            "fixture.generator",
            request["idempotencyKey"],
            request
        )
        operation_ref = operation["operationRef"]

        if created:
            candidates = [
                {
                    "candidateRef": f"candidate:{operation_ref}:1",
                    "contentRef": f"content-ref:{operation_ref}:1",
                    "digest": canonical_digest({"candidate": 1, "operation": operation_ref}),
                    "provenance": {"provider": "fixture", "modelVersion": "fixture-v1"}
                },
                {
                    "candidateRef": f"candidate:{operation_ref}:2",
                    "contentRef": f"content-ref:{operation_ref}:2",
                    "digest": canonical_digest({"candidate": 2, "operation": operation_ref}),
                    "provenance": {"provider": "fixture", "modelVersion": "fixture-v1"}
                }
            ]
            self.results[operation_ref] = {"candidateSet": candidates}
            self.ledger.complete(operation_ref, self.results[operation_ref])

        return {
            "operation": self.ledger.get_status(operation_ref),
            "result": deepcopy(self.results.get(operation_ref))
        }

    def cancel(self, operation_ref: str) -> str:
        return self.ledger.request_cancel(operation_ref, self.cancellation)


class DeterministicRasterProcessor:
    """Metadata-only processor; it does not manipulate real pixels."""

    def plan(self, manifest: dict[str, Any], input_digest: str, recipe_version: str) -> dict[str, Any]:
        return {
            "planRef": "processing-plan:" + canonical_digest({
                "manifest": manifest,
                "inputDigest": input_digest,
                "recipeVersion": recipe_version
            }),
            "inputDigest": input_digest,
            "recipeVersion": recipe_version,
            "targetSchema": manifest["schemaRef"],
        }

    def execute(
        self,
        plan: dict[str, Any],
        manifest: dict[str, Any],
        current_input_digest: str
    ) -> dict[str, Any]:
        if current_input_digest != plan["inputDigest"]:
            raise ContractError("stale_plan", "The source content changed after the plan was created.")

        derived = deepcopy(manifest)
        source_mapping = []
        for layer in derived["layers"]:
            source_ref = layer["contentRef"]["ref"]
            derived_ref = source_ref + ":derived"
            source_mapping.append({
                "partId": layer["partId"],
                "sourceContentRef": source_ref,
                "derivedContentRef": derived_ref,
                "sourceBounds": deepcopy(layer["bounds"]),
                "preservedPivot": deepcopy(layer.get("pivot"))
            })
            layer["contentRef"]["ref"] = derived_ref
            layer["contentRef"]["digest"]["value"] = canonical_digest({
                "source": source_ref,
                "recipe": plan["recipeVersion"]
            })

        return {
            "derivedManifest": derived,
            "sourceDigest": current_input_digest,
            "recipeVersion": plan["recipeVersion"],
            "determinism": "deterministic",
            "sourceMapping": source_mapping
        }


class FixtureEngineImportAdapter:
    """In-memory engine importer demonstrating preview, conflicts and partial outcomes."""

    def __init__(self):
        self.workspace_revision = 1
        self.resources: dict[str, dict[str, Any]] = {
            "canopy": {
                "sourceArtifactVersionRef": "artifact-version:legacy-tree",
                "engineResourceRef": "engine-resource:legacy-canopy"
            }
        }
        self.plans: dict[str, dict[str, Any]] = {}
        self.results: dict[str, dict[str, Any]] = {}

    def plan(self, artifact_version_ref: str, manifest: dict[str, Any]) -> dict[str, Any]:
        actions = []
        conflicts = []
        for layer in manifest["layers"]:
            part_id = layer["partId"]
            current = self.resources.get(part_id)
            if current and current["sourceArtifactVersionRef"] != artifact_version_ref:
                item = {
                    "partId": part_id,
                    "action": "conflict",
                    "existingResourceRef": current["engineResourceRef"]
                }
                conflicts.append(item)
            else:
                actions.append({"partId": part_id, "action": "create-or-update"})

        plan_data = {
            "artifactVersionRef": artifact_version_ref,
            "workspaceRevision": self.workspace_revision,
            "actions": actions,
            "conflicts": conflicts
        }
        plan_ref = "import-plan:" + canonical_digest(plan_data)
        plan = {"planRef": plan_ref, **plan_data}
        self.plans[plan_ref] = deepcopy(plan)
        return plan

    def apply(self, plan_ref: str, approved: bool) -> dict[str, Any]:
        if plan_ref in self.results:
            return deepcopy(self.results[plan_ref])
        if plan_ref not in self.plans:
            raise ContractError("source_missing", "Import plan does not exist.")
        if not approved:
            raise ContractError("authorization_denied", "Import Apply requires explicit authorization.")

        plan = self.plans[plan_ref]
        if plan["workspaceRevision"] != self.workspace_revision:
            raise ContractError("stale_plan", "The engine workspace changed after preview.")

        created = []
        for action in plan["actions"]:
            part_id = action["partId"]
            engine_ref = "engine-resource:" + part_id + ":" + canonical_digest(plan["artifactVersionRef"])[:8]
            self.resources[part_id] = {
                "sourceArtifactVersionRef": plan["artifactVersionRef"],
                "engineResourceRef": engine_ref
            }
            created.append({
                "partId": part_id,
                "engineResourceRef": engine_ref
            })

        if created:
            self.workspace_revision += 1

        status = "partially_completed" if plan["conflicts"] else "completed"
        result = {
            "status": status,
            "createdOrUpdated": created,
            "conflicts": deepcopy(plan["conflicts"]),
            "workspaceRevision": self.workspace_revision
        }
        self.results[plan_ref] = deepcopy(result)
        return result
