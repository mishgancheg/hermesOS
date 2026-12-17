import base64
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from workbench.playground import Playground


class PlaygroundTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.state_path = self.root / "state"
        self.playground = Playground(self.state_path, manifest_path=None)

    def project(self):
        return self.playground.mutate("project.create", {
            "title": "Transit dashboard", "type": "analytics", "description": "Compare route summaries",
            "constraints": ["Use synthetic input"],
        })

    def action(self, project_id, action, actor="owner", **payload):
        return self.playground.mutate(action, {"project_id": project_id, **payload}, actor)

    def finish(self):
        for _ in range(50):
            if not self.playground.work_once():
                return
        self.fail("Playground queue did not become idle")

    def install_fixture(self):
        directory = self.root / "fixtures"
        directory.mkdir()
        (directory / "map.html").write_text("<!doctype html><title>Map preview</title>", encoding="utf-8")
        (directory / "scroll.html").write_text("<!doctype html><button>Open scroll</button>", encoding="utf-8")
        manifest_path = directory / "manifest.json"
        manifest_path.write_text(json.dumps({
            "skills": [{"id": "sample-skill", "title": "Sample skill", "version": "1"}],
            "references": [{"id": "reference", "title": "Source", "url": "https://example.com"}],
            "variants": [{"id": "p0-a", "label": "A", "title": "Baseline", "description": "Prototype source",
                          "skill_ids": ["sample-skill"], "seed": 120,
                          "artifacts": [
                              {"id": "p0-a-preview", "type": "preview", "title": "Map", "path": "map.html"},
                              {"id": "p0-a-component", "type": "component", "title": "Scroll", "path": "scroll.html",
                               "step_skill_id": "sample-skill"},
                          ]}],
        }), encoding="utf-8")
        self.playground = Playground(self.state_path, manifest_path=manifest_path)
        self.playground.prepare()
        return manifest_path

    def test_generic_project_persists_and_reopens_a_running_experiment(self):
        project = self.project()
        project_id = project["id"]
        stage = self.action(project_id, "stage.add", title="Data review")
        requirement = self.action(project_id, "requirement.add", title="Compare two routes", stage_id=stage["id"])
        comment = self.action(project_id, "comment.add", text="Keep overflow visible", stage_id=stage["id"])
        artifact = self.action(project_id, "artifact.upload", filename="routes.json", mime_type="application/json",
                               content=base64.b64encode(b'{"routes":["1","2"]}').decode("ascii"), stage_id=stage["id"])
        experiment = self.action(project_id, "experiment.create", title="Compare", description="Verify the fixture", seed=9,
                                 stage_id=stage["id"], input_ids=[artifact["id"]], parameters={"viewport": "mobile"})
        run = self.action(project_id, "run.queue", experiment_id=experiment["id"])
        self.assertEqual(run["status"], "queued")
        self.assertEqual(run["context"]["requirements"][0]["id"], requirement["id"])
        self.assertEqual(run["context"]["inputs"][0]["checksum"], artifact["checksum"])
        self.assertTrue(self.playground.work_once())
        self.assertEqual(self.playground.run(project_id, run["id"])["status"], "running")

        self.playground = Playground(self.state_path, manifest_path=None)
        self.finish()
        snapshot = self.playground.state(project_id)
        self.assertEqual(snapshot["project"]["current_stage_id"], stage["id"])
        self.assertEqual(snapshot["comments"][0]["id"], comment["id"])
        self.assertIn("infernum", [item["id"] for item in snapshot["projects"]])
        result = snapshot["runs"][0]
        self.assertEqual(result["status"], "succeeded")
        self.assertEqual(result["seed"], 9)
        report = json.loads(self.playground.artifact(result["result_ids"][0])[1])
        self.assertEqual(report["inputs"]["parameters"], {"viewport": "mobile"})
        self.assertEqual(report["inputs"]["project"]["constraints"], ["Use synthetic input"])
        self.assertEqual([event["type"] for event in self.playground.events(project_id=project_id)
                          if event["correlation_id"] == run["id"]],
                         ["experiment.requested", "run.started", "run.completed"])
        with self.assertRaises(ValueError):
            self.action("infernum", "comment.add", artifact_id=artifact["id"], text="Other project")

    def test_cancel_failure_retry_and_idempotent_request(self):
        project_id = self.project()["id"]
        encoded = base64.b64encode(b"real input").decode("ascii")
        artifact = self.action(project_id, "artifact.upload", filename="input.txt", content=encoded)
        experiment = self.action(project_id, "experiment.create", title="Input test", description="Check bytes",
                                 input_ids=[artifact["id"]])
        run = self.action(project_id, "run.queue", experiment_id=experiment["id"], request_id="cancel-test")
        self.assertEqual(run, self.action(project_id, "run.queue", experiment_id=experiment["id"], request_id="cancel-test"))
        with self.assertRaises(ValueError):
            self.action(project_id, "run.queue", experiment_id=experiment["id"], seed=2, request_id="cancel-test")
        self.playground.work_once()
        self.assertEqual(self.action(project_id, "run.cancel", run_id=run["id"])["status"], "cancelled")

        with self.playground.connection(write=True) as conn:
            conn.execute("UPDATE blobs SET content=? WHERE checksum=?", (b"corrupted", artifact["checksum"]))
        retry = self.action(project_id, "run.retry", run_id=run["id"])
        self.finish()
        failure = self.playground.run(project_id, retry["id"])
        self.assertEqual(failure["status"], "failed")
        self.assertIn("Контрольная сумма", failure["error"])
        with self.playground.connection(write=True) as conn:
            conn.execute("UPDATE blobs SET content=? WHERE checksum=?", (b"real input", artifact["checksum"]))
        recovery = self.action(project_id, "run.retry", run_id=retry["id"], seed=4)
        self.finish()
        self.assertEqual(self.playground.run(project_id, recovery["id"])["status"], "succeeded")
        self.assertEqual(recovery["seed"], 4)
        self.assertEqual(recovery["retry_of"], retry["id"])
        self.assertEqual(recovery["context"]["inputs"], run["context"]["inputs"])

    def test_hermes_proposal_permissions_and_revision_branch(self):
        self.install_fixture()
        proposal = self.action("infernum", "proposal.submit", "hermes", title="Investigate links",
                               description="Try a compact view", request_id="h-proposal", stage_id="p0")
        self.assertEqual(proposal["actor"], "hermes")
        with self.assertRaises(PermissionError):
            self.action("infernum", "review.submit", "hermes", variant_id="p0-a", status="approved")
        with self.assertRaises(ValueError):
            self.action("infernum", "stage.activate", stage_id="p1")
        review = self.action("infernum", "review.submit", variant_id="p0-a", status="revision_requested",
                             text="Keep the map. Shorten the scroll.", scores={"retro": 4})
        branch = self.action("infernum", "experiment.create", title="Revision", description=review["text"],
                             parent_variant_id="p0-a", review_id=review["id"])
        run = self.action("infernum", "run.queue", experiment_id=branch["id"])
        self.assertEqual(run["context"]["review"]["status"], "revision_requested")
        self.assertEqual({item["id"] for item in run["context"]["inputs"]}, {"p0-a-preview", "p0-a-component"})
        self.finish()
        view = self.playground.state("infernum")
        self.assertEqual(view["variants"][0]["review_status"], "revision_requested")
        self.assertEqual(view["variants"][1]["parent_variant_id"], "p0-a")
        approved = self.action("infernum", "review.submit", variant_id="p0-a", status="approved")
        self.action("infernum", "review.submit", variant_id="p0-a", status="review", scores={"style": 5})
        self.assertEqual(self.playground.state()["variants"][0]["review_status"], "approved")
        self.assertEqual(self.playground.state()["stages"][0]["approved_version_id"], approved["approved_version_id"])
        self.assertEqual(self.action("infernum", "stage.activate", stage_id="p1")["status"], "active")

    def test_approved_component_packaging_diff_activation_and_rollback(self):
        manifest = self.install_fixture()
        review = self.action("infernum", "review.submit", variant_id="p0-a", status="approved", scope="component")
        self.assertEqual(self.playground.state("infernum")["promotions"], [])
        first = self.action("infernum", "promotion.request", approved_version_id=review["approved_version_id"],
                            target_id="component-library")
        self.assertEqual(first["changes"][0]["status"], "added")
        with self.assertRaises(ValueError):
            self.action("infernum", "promotion.promote", promotion_id=first["id"])
        stage = self.action("infernum", "promotion.stage", promotion_id=first["id"])
        package, content = self.playground.artifact(stage["package_id"])
        self.assertEqual(package["checksum"], stage["package_checksum"])
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            self.assertIn(b"Open scroll", archive.read("files/scroll.html"))
            self.assertEqual(json.loads(archive.read("playground-package.json"))["version"]["artifact_ids"], ["p0-a-component"])
        self.action("infernum", "promotion.promote", promotion_id=stage["id"])

        second = self.action("infernum", "promotion.request", approved_version_id=review["approved_version_id"],
                             target_id="component-library")
        self.assertEqual(second["changes"][0]["status"], "unchanged")
        self.action("infernum", "promotion.stage", promotion_id=second["id"])
        self.action("infernum", "promotion.promote", promotion_id=second["id"])
        self.action("infernum", "promotion.revert", promotion_id=second["id"])
        reopened = Playground(self.state_path, manifest_path=manifest)
        promotions = reopened.state()["promotions"]
        self.assertEqual([(item["status"], item["active"]) for item in promotions], [("promoted", True), ("reverted", False)])
        self.assertTrue(reopened.artifact("p0-a-preview")[0]["trusted"])

    def test_registered_run_retry_keeps_artifact_content_and_records_new_executor(self):
        self.install_fixture()
        baseline = self.playground.run("infernum", "p0-a-run")
        repeated = self.action("infernum", "run.retry", run_id=baseline["id"], seed=27)
        self.assertEqual(repeated["context"]["executor"]["id"], "local")
        self.assertEqual(baseline["context"]["executor"]["id"], "repository-import")
        self.finish()
        snapshot = self.playground.state("infernum")
        variant = snapshot["variants"][-1]
        old_preview = self.playground.artifact("p0-a-preview")[0]
        new_preview = self.playground.artifact(variant["preview_id"])[0]
        self.assertNotEqual(old_preview["id"], new_preview["id"])
        self.assertEqual(old_preview["checksum"], new_preview["checksum"])
        self.assertEqual(variant["seed"], 27)
        self.assertEqual(variant["screenshot_seed"], 120)
        self.assertEqual(variant["parent_variant_id"], "p0-a")

    def test_stage_dependencies_and_filtered_board_order_survive_reload(self):
        project_id = self.project()["id"]
        root = self.action(project_id, "stage.add", title="Research")
        sibling = self.action(project_id, "stage.add", title="Parallel work")
        final = self.action(project_id, "stage.add", title="Integration", depends_on=[root["id"], sibling["id"]])
        with self.assertRaisesRegex(ValueError, "цикл"):
            self.action(project_id, "stage.update", stage_id=root["id"], depends_on=[final["id"]])
        self.action(project_id, "stage.activate", stage_id=sibling["id"])
        a = self.action(project_id, "variant.create", title="First", stage_id=root["id"])
        b = self.action(project_id, "reference.add", title="Source", url="https://example.test")
        c = self.action(project_id, "variant.create", title="Third", stage_id=sibling["id"])
        reorder = [f"variant:{c['id']}", f"variant:{a['id']}"]
        self.action(project_id, "board.reorder", order=reorder)
        with self.assertRaises(ValueError):
            self.action(project_id, "board.reorder", order=["variant:p0-a"])
        reopened = Playground(self.state_path, manifest_path=None).state(project_id)
        self.assertEqual(reopened["board_order"], [reorder[0], f"reference:{b['id']}", reorder[1]])
        self.assertEqual(reopened["stage_order"], [root["id"], sibling["id"], final["id"]])
        self.assertEqual([stage["status"] for stage in reopened["stages"]], ["active", "active", "planned"])

    def test_standalone_artifact_versions_and_review_package(self):
        project_id = self.project()["id"]
        stage = self.action(project_id, "stage.add", title="Source review")
        upload = {"filename": "source.txt", "mime_type": "text/plain",
                  "content": base64.b64encode(b"first").decode("ascii")}
        first = self.action(project_id, "artifact.upload", actor="hermes", stage_id=stage["id"], **upload)
        self.assertEqual(first["actor"], "hermes")
        self.action(project_id, "artifact.update", artifact_id=first["id"], title="First version", tags=["source"])
        upload["content"] = base64.b64encode(b"second").decode("ascii")
        second = self.action(project_id, "artifact.version", artifact_id=first["id"], **upload)
        self.assertEqual(second["stage_id"], stage["id"])
        self.assertEqual(second["parent_artifact_id"], first["id"])
        original, original_content = self.playground.artifact(first["id"])
        self.assertEqual(original_content, b"first")
        self.assertEqual(original["superseded_by"], second["id"])
        self.assertIsNotNone(self.action(project_id, "artifact.archive", artifact_id=second["id"])["archived_at"])
        self.action(project_id, "artifact.restore", artifact_id=second["id"])
        self.action(project_id, "review.submit", "hermes", artifact_id=second["id"], status="review")
        with self.assertRaises(PermissionError):
            self.action(project_id, "review.submit", "hermes", artifact_id=second["id"], status="approved")
        review = self.action(project_id, "review.submit", artifact_id=second["id"], status="approved")
        with self.assertRaises(PermissionError):
            self.action(project_id, "review.submit", "hermes", artifact_id=second["id"], status="review")
        with self.assertRaises(PermissionError):
            self.action(project_id, "artifact.archive", "hermes", artifact_id=second["id"])
        ready = self.action(project_id, "promotion.request", approved_version_id=review["approved_version_id"],
                            target_id="workbench-staging")
        package = self.action(project_id, "promotion.stage", promotion_id=ready["id"])
        with zipfile.ZipFile(io.BytesIO(self.playground.artifact(package["package_id"])[1])) as archive:
            self.assertEqual(archive.read("files/source.txt"), b"second")


if __name__ == "__main__":
    unittest.main()
