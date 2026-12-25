from __future__ import annotations

import json
from pathlib import Path
import unittest

from jsonschema import Draft202012Validator, FormatChecker

from contract_harness import (
    ContractError,
    DeterministicRasterProcessor,
    FixtureEngineImportAdapter,
    FixtureGeneratorAdapter,
    OperationLedger,
)


ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = ROOT / "schema"
FIXTURE_DIR = ROOT / "fixtures"


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def validate_fixture(schema_name: str, fixture_name: str):
    schema = load_json(SCHEMA_DIR / schema_name)
    fixture = load_json(FIXTURE_DIR / fixture_name)
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    errors = list(validator.iter_errors(fixture))
    return errors


class SchemaContractTests(unittest.TestCase):
    def test_all_schema_documents_are_valid(self):
        for path in SCHEMA_DIR.glob("*.schema.json"):
            with self.subTest(schema=path.name):
                Draft202012Validator.check_schema(load_json(path))

    def test_layered_sprite_fixture_is_valid(self):
        errors = validate_fixture("2D-分层Sprite.schema.json", "树木分层Sprite.manifest.json")
        self.assertEqual(errors, [])

    def test_invalid_layered_sprite_fixture_is_rejected(self):
        errors = validate_fixture("2D-分层Sprite.schema.json", "无效树木分层Sprite.manifest.json")
        self.assertGreater(len(errors), 0)

    def test_adapter_descriptor_and_event_are_valid(self):
        descriptor_schema = load_json(SCHEMA_DIR / "适配器能力描述.schema.json")
        event_schema = load_json(SCHEMA_DIR / "适配器操作事件.schema.json")
        Draft202012Validator(descriptor_schema, format_checker=FormatChecker()).validate(load_json(FIXTURE_DIR / "适配器描述.json"))
        Draft202012Validator(event_schema, format_checker=FormatChecker()).validate(load_json(FIXTURE_DIR / "操作事件.json"))

    def test_generation_processing_and_import_requests_are_valid(self):
        cases = [
            ("生成请求.schema.json", "树木生成请求.json"),
            ("加工请求.schema.json", "树木处理请求.json"),
            ("引擎导入请求.schema.json", "树木引擎导入请求.json"),
        ]
        for schema_name, fixture_name in cases:
            with self.subTest(schema=schema_name):
                schema = load_json(SCHEMA_DIR / schema_name)
                fixture = load_json(FIXTURE_DIR / fixture_name)
                Draft202012Validator(schema, format_checker=FormatChecker()).validate(fixture)

    def test_static_sprite_manifest_is_valid(self):
        schema = load_json(SCHEMA_DIR / "2D-Sprite.schema.json")
        fixture = load_json(FIXTURE_DIR / "静态树木Sprite.manifest.json")
        Draft202012Validator(schema, format_checker=FormatChecker()).validate(fixture)

    def test_sprite_animation_schema_accepts_animation_manifest(self):
        schema = load_json(SCHEMA_DIR / "2D-Sprite-动画.schema.json")
        fixture = load_json(FIXTURE_DIR / "行走动画.manifest.json")
        Draft202012Validator(schema, format_checker=FormatChecker()).validate(fixture)


class AdapterContractTests(unittest.TestCase):
    def setUp(self):
        self.ledger = OperationLedger()
        self.generator = FixtureGeneratorAdapter(self.ledger)

    def test_generation_is_idempotent(self):
        request = {
            "idempotencyKey": "tree-generation-001",
            "target": {"assetTypeId": "2d.layered-sprite", "schemaVersion": "0.1.0"},
            "brief": {"prompt": "stylized oblique-view tree"},
            "parameters": {"count": 2}
        }
        first = self.generator.submit(request)
        second = self.generator.submit(request)
        self.assertEqual(first["operation"]["operationRef"], second["operation"]["operationRef"])
        self.assertEqual(first["result"], second["result"])
        self.assertEqual(len(first["result"]["candidateSet"]), 2)

    def test_reusing_idempotency_key_with_different_payload_fails(self):
        first = {
            "idempotencyKey": "same-key",
            "target": {"assetTypeId": "2d.layered-sprite"},
            "brief": {"prompt": "tree"}
        }
        second = {
            "idempotencyKey": "same-key",
            "target": {"assetTypeId": "2d.layered-sprite"},
            "brief": {"prompt": "rock"}
        }
        self.generator.submit(first)
        with self.assertRaises(ContractError) as ctx:
            self.generator.submit(second)
        self.assertEqual(ctx.exception.code, "idempotency_conflict")

    def test_events_have_monotonic_sequence_and_can_resume(self):
        request = {
            "idempotencyKey": "event-test",
            "target": {"assetTypeId": "2d.layered-sprite"},
            "brief": {"prompt": "tree"}
        }
        result = self.generator.submit(request)
        operation_ref = result["operation"]["operationRef"]
        events = self.ledger.events_after(operation_ref)
        self.assertEqual([e["sequence"] for e in events], [1, 2])
        resumed = self.ledger.events_after(operation_ref, sequence=1)
        self.assertEqual([e["sequence"] for e in resumed], [2])

    def test_cancel_request_is_not_reported_as_cancelled(self):
        request = {
            "idempotencyKey": "cancel-test",
            "target": {"assetTypeId": "2d.layered-sprite"},
            "brief": {"prompt": "tree"}
        }
        result = self.generator.submit(request)
        operation_ref = result["operation"]["operationRef"]
        # Use a fresh non-terminal operation to exercise cancel semantics.
        operation, _ = self.ledger.submit("fixture.pending", "pending-key", {"job": "long-running"})
        pending_ref = operation["operationRef"]
        self.assertEqual(self.ledger.request_cancel(pending_ref, "best-effort"), "requested")
        self.assertEqual(self.ledger.get_status(pending_ref)["status"], "cancel_requested")
        self.ledger.confirm_cancel(pending_ref)
        self.assertEqual(self.ledger.get_status(pending_ref)["status"], "cancelled")
        self.assertEqual(self.ledger.request_cancel(operation_ref, "unsupported"), "unsupported")


class ProcessingContractTests(unittest.TestCase):
    def setUp(self):
        self.manifest = load_json(FIXTURE_DIR / "树木分层Sprite.manifest.json")
        self.processor = DeterministicRasterProcessor()
        self.source_digest = "input-hash-v1"

    def test_plan_is_invalidated_when_source_changes(self):
        plan = self.processor.plan(self.manifest, self.source_digest, "raster-1.0.0")
        with self.assertRaises(ContractError) as ctx:
            self.processor.execute(plan, self.manifest, "input-hash-v2")
        self.assertEqual(ctx.exception.code, "stale_plan")

    def test_processing_preserves_source_coordinates_and_pivot(self):
        plan = self.processor.plan(self.manifest, self.source_digest, "raster-1.0.0")
        result = self.processor.execute(plan, self.manifest, self.source_digest)
        source_layer = self.manifest["layers"][0]
        derived_layer = result["derivedManifest"]["layers"][0]
        self.assertEqual(source_layer["bounds"], derived_layer["bounds"])
        self.assertEqual(source_layer["pivot"], derived_layer["pivot"])
        self.assertNotEqual(
            source_layer["contentRef"]["ref"],
            derived_layer["contentRef"]["ref"]
        )
        self.assertEqual(result["sourceMapping"][0]["partId"], source_layer["partId"])


class EngineImportContractTests(unittest.TestCase):
    def setUp(self):
        self.manifest = load_json(FIXTURE_DIR / "树木分层Sprite.manifest.json")
        self.engine = FixtureEngineImportAdapter()

    def test_preview_has_no_side_effect_and_apply_requires_approval(self):
        initial_revision = self.engine.workspace_revision
        plan = self.engine.plan("artifact-version:tree-v1", self.manifest)
        self.assertEqual(self.engine.workspace_revision, initial_revision)
        with self.assertRaises(ContractError) as ctx:
            self.engine.apply(plan["planRef"], approved=False)
        self.assertEqual(ctx.exception.code, "authorization_denied")
        self.assertEqual(self.engine.workspace_revision, initial_revision)

    def test_partial_import_reports_conflict_and_successes(self):
        plan = self.engine.plan("artifact-version:tree-v2", self.manifest)
        result = self.engine.apply(plan["planRef"], approved=True)
        self.assertEqual(result["status"], "partially_completed")
        self.assertEqual(len(result["conflicts"]), 1)
        self.assertGreaterEqual(len(result["createdOrUpdated"]), 1)

    def test_workspace_change_invalidates_preview(self):
        plan = self.engine.plan("artifact-version:tree-v3", self.manifest)
        self.engine.workspace_revision += 1
        with self.assertRaises(ContractError) as ctx:
            self.engine.apply(plan["planRef"], approved=True)
        self.assertEqual(ctx.exception.code, "stale_plan")


if __name__ == "__main__":
    unittest.main()
