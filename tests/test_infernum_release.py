import base64
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from workbench import api, playground, playground_runner, store as workbench_store


PROJECT = "infernum"
TARGET = "workbench-staging"
P3_VARIANT = "p3-citadel-book"
P3_PREVIEW = "p3-citadel-preview"
P3_PREVIEW_SHA256 = "43079d16d180b7878e438f99b770aac3a3f45682be4d8330f7d4d6aaaf5635ae"
P7_VARIANT = "p7-citadel-release-candidate"
P7_PREVIEW = "p7-operations-preview"
P7_ARTIFACTS = {
    "p7-operations-preview", "p7-operations-mobile", "p7-operations-notes",
    "p7-operations-references", "p7-operations-portal", "p7-operations-guide",
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class InfernumReleaseTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.state_path = Path(temporary.name) / "playground"

    def action(self, store, action, **payload):
        return store.mutate(action, {"project_id": PROJECT, **payload})

    def p3_history(self, store):
        state = store.state(PROJECT)
        variant = next(item for item in state["variants"] if item["id"] == P3_VARIANT)
        run = store.run(PROJECT, variant["run_id"])
        return {
            "variant": variant,
            "run": run,
            "artifacts": [item for item in state["artifacts"] if item["variant_id"] == P3_VARIANT],
            "reviews": [item for item in state["reviews"] if item.get("variant_id") == P3_VARIANT],
            "events": [item for item in store.events(project_id=PROJECT, limit=250)
                       if item["correlation_id"] == run["id"] or item["data"].get("variant_id") == P3_VARIANT],
        }

    def installations(self, store):
        with store.connection() as conn:
            return [tuple(row) for row in conn.execute(
                "SELECT project_id,target_id,slot,promotion_id FROM installations"
            )]

    def assert_board_order(self, state):
        self.assertEqual(state["stage_order"], [f"p{number}" for number in range(8)])
        rank = {key: index for index, key in enumerate(state["stage_order"])}
        rows = {f"{kind}:{item['id']}": rank.get(item.get("stage_id"), len(rank))
                for kind in ("variant", "reference", "artifact") for item in state[f"{kind}s"]}
        board = state["board_order"]
        self.assertCountEqual(board, rows.keys())
        self.assertEqual([rows[key] for key in board], sorted(rows.values()))

    def test_import_preserves_existing_p3_history_and_orders_real_release_board(self):
        revisions = playground.MANIFEST_REVISIONS
        p3_index = next(index for index, (suffix, _) in enumerate(revisions) if suffix == "citadel-book")
        with patch.object(playground, "MANIFEST_REVISIONS", revisions[:p3_index + 1]):
            historical = playground.Playground(self.state_path)
            self.assertNotIn(P7_VARIANT, {item["id"] for item in historical.state(PROJECT)["variants"]})
            p3_before = self.p3_history(historical)
            self.assertTrue(p3_before["events"])

        preview_before = historical.artifact(P3_PREVIEW)
        self.assertEqual(sha256(preview_before[1]), P3_PREVIEW_SHA256)
        self.assertEqual(preview_before[0]["checksum"], P3_PREVIEW_SHA256)
        self.assertEqual(preview_before[0]["preview_profile"], "infernum-citadel")

        store = playground.Playground(self.state_path)
        state = store.state(PROJECT)
        self.assert_board_order(state)
        self.assertEqual(self.p3_history(store), p3_before)
        self.assertEqual(store.artifact(P3_PREVIEW), preview_before)
        release = next(item for item in state["variants"] if item["id"] == P7_VARIANT)
        self.assertEqual(release["stage_id"], "p7")
        self.assertEqual(release["review_status"], "review")
        self.assertEqual(release["parent_variant_id"], "p6-citadel-observation")
        self.assertFalse(any(item["variant_id"] == P7_VARIANT for item in state["approved_versions"]))

    def test_reviewed_release_package_activates_and_rolls_back_in_isolated_staging(self):
        store = playground.Playground(self.state_path)
        state = store.state(PROJECT)
        self.assert_board_order(state)
        p3_before = self.p3_history(store)
        preview_before = store.artifact(P3_PREVIEW)
        event_cursor = state["events"][0]["id"]
        self.assertEqual(self.installations(store), [])
        self.assertEqual(state["promotions"], [])

        review = self.action(store, "review.submit", variant_id=P7_VARIANT, status="approved")
        version_id = review["approved_version_id"]
        ready = self.action(store, "promotion.request", approved_version_id=version_id, target_id=TARGET)
        self.assertEqual(ready["status"], "ready")
        self.assertIsNone(ready["previous_promotion_id"])
        self.assertTrue(ready["checks"] and all(check["ok"] for check in ready["checks"]))
        self.assertEqual({change["status"] for change in ready["changes"]}, {"added"})
        promotion_id = ready["id"]
        with self.assertRaises(ValueError):
            self.action(store, "promotion.promote", promotion_id=promotion_id)

        staged = self.action(store, "promotion.stage", promotion_id=promotion_id)
        self.assertEqual(staged["status"], "staged")
        self.assertEqual(self.installations(store), [])
        package, content = store.artifact(staged["package_id"])
        self.assertEqual(sha256(content), staged["package_checksum"])
        self.assertEqual(package["checksum"], staged["package_checksum"])
        self.assertEqual(package["mime_type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            self.assertIsNone(archive.testzip())
            manifest = json.loads(archive.read("playground-package.json"))
            self.assertEqual((manifest["project_id"], manifest["target_id"]), (PROJECT, TARGET))
            self.assertEqual(manifest["version"]["id"], version_id)
            self.assertEqual(manifest["version"]["variant_id"], P7_VARIANT)
            self.assertCountEqual(manifest["version"]["artifact_ids"], P7_ARTIFACTS)
            files = manifest["files"]
            self.assertEqual(files, staged["files"])
            self.assertCountEqual([entry["artifact_id"] for entry in files.values()], P7_ARTIFACTS)
            expected_members = ["playground-package.json", "READ-ME.txt", *(f"files/{filename}" for filename in files)]
            self.assertCountEqual(archive.namelist(), expected_members)
            for filename, entry in files.items():
                with self.subTest(filename=filename):
                    artifact_id = entry["artifact_id"]
                    artifact, original = store.artifact(artifact_id)
                    packed = archive.read(f"files/{filename}")
                    self.assertEqual(packed, original)
                    self.assertEqual(entry["size"], len(packed))
                    self.assertEqual(entry["checksum"], sha256(packed))
                    self.assertEqual(entry["checksum"], manifest["version"]["artifact_checksums"][artifact_id])
                    self.assertEqual(entry["checksum"], artifact["checksum"])
            raster_portal = b"data:image/webp;base64," + base64.b64encode(archive.read("files/internet.webp"))
            self.assertIn(raster_portal, archive.read("files/citadel-operations.html"))
            self.assertNotIn(raster_portal, preview_before[1])

        activated = self.action(store, "promotion.promote", promotion_id=promotion_id)
        self.assertEqual(activated["status"], "promoted")
        self.assertEqual(self.installations(store), [(PROJECT, TARGET, staged["slot"], promotion_id)])
        self.assertTrue(store.state(PROJECT)["promotions"][0]["active"])
        self.assertIsNone(store.devils_citadel())

        reverted = self.action(store, "promotion.revert", promotion_id=promotion_id)
        self.assertEqual(reverted["status"], "reverted")
        reopened = playground.Playground(self.state_path)
        self.assertEqual(self.installations(reopened), [])
        state = reopened.state(PROJECT)
        self.assertEqual([(item["status"], item["active"]) for item in state["promotions"]], [("reverted", False)])
        self.assertEqual(reopened.artifact(staged["package_id"]), (package, content))
        events = [item["type"] for item in reopened.events(after=event_cursor, project_id=PROJECT)
                  if item["correlation_id"] == promotion_id]
        self.assertEqual(events, ["promotion.requested", "promotion.staged", "promotion.completed", "promotion.reverted"])
        self.assertEqual(self.p3_history(reopened), p3_before)
        self.assertEqual(reopened.artifact(P3_PREVIEW), preview_before)

    def test_devils_citadel_serves_only_the_owner_promoted_p7_snapshot(self):
        store = playground.Playground(self.state_path)
        target = "workbench-devils"
        descriptor = "/api/devils/citadel"
        preview = descriptor + "/map"
        state = store.state(PROJECT)
        self.assertIn(target, {item["id"] for item in state["integration_targets"]})

        with patch.object(workbench_store, "ROOT", self.state_path.parent), \
             patch.object(playground_runner, "workspace", return_value=store):
            client = TestClient(api.app)
            self.addCleanup(client.close)
            self.assertEqual(client.get(descriptor).status_code, 401)
            self.assertEqual(client.get(preview).status_code, 401)
            client.cookies.set(api.COOKIE, api.access_key())
            self.assertEqual(client.get(descriptor).json(), {"active": False})
            self.assertEqual(client.get(preview).status_code, 404)

            old_review = self.action(store, "review.submit", variant_id=P3_VARIANT, status="approved")
            with self.assertRaises(ValueError):
                self.action(store, "promotion.request", approved_version_id=old_review["approved_version_id"], target_id=target)

            review = self.action(store, "review.submit", variant_id=P7_VARIANT, status="approved")
            version_id = review["approved_version_id"]
            request = {"project_id": PROJECT, "approved_version_id": version_id, "target_id": target}
            with self.assertRaises(PermissionError):
                store.mutate("promotion.request", request, actor="hermes")
            with patch.object(playground, "DEVILS_PREVIEW_SHA256", "0" * 64):
                with self.assertRaises(ValueError):
                    store.mutate("promotion.request", request)

            ready = store.mutate("promotion.request", request)
            self.assertEqual(ready["slot"], "citadel")
            promotion_id = ready["id"]
            self.action(store, "promotion.stage", promotion_id=promotion_id)
            self.assertEqual(client.get(descriptor).json(), {"active": False})
            self.assertEqual(client.get(preview).status_code, 404)

            self.action(store, "promotion.promote", promotion_id=promotion_id)
            self.assertEqual(self.installations(store), [(PROJECT, target, "citadel", promotion_id)])
            self.assertEqual(client.get(descriptor).json(), {"active": True})
            response = client.get(preview)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.content, store.artifact(P7_PREVIEW)[1])
            self.assertEqual(sha256(response.content), playground.DEVILS_PREVIEW_SHA256)
            self.assertEqual(response.headers["Content-Security-Policy"], api.PREVIEW_CSP + "; worker-src blob:")
            self.assertEqual(response.headers["Cache-Control"], "no-store")

            demolition_review = self.action(
                store, "review.submit", variant_id=playground.DEVILS_DEMOLITION_VARIANT, status="approved",
            )
            demolition = self.action(store, "promotion.request",
                                     approved_version_id=demolition_review["approved_version_id"], target_id=target)
            self.assertEqual(demolition["previous_promotion_id"], promotion_id)
            self.action(store, "promotion.stage", promotion_id=demolition["id"])
            self.assertEqual(sha256(client.get(preview).content), playground.DEVILS_PREVIEW_SHA256)
            self.action(store, "promotion.promote", promotion_id=demolition["id"])
            self.assertEqual(sha256(client.get(preview).content), playground.DEVILS_DEMOLITION_SHA256)
            self.action(store, "promotion.revert", promotion_id=demolition["id"])
            self.assertEqual(sha256(client.get(preview).content), playground.DEVILS_PREVIEW_SHA256)

            self.action(store, "promotion.revert", promotion_id=promotion_id)
            self.assertEqual(self.installations(store), [])
            self.assertEqual(client.get(descriptor).json(), {"active": False})
            self.assertEqual(client.get(preview).status_code, 404)
