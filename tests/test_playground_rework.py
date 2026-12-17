import json
import tempfile
import unittest
from pathlib import Path

from workbench.playground import Playground


class PlaygroundReworkImportTest(unittest.TestCase):
    def test_existing_database_imports_one_revision_without_rewriting_history(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "manifest.json"
            original_ids = ["p0-a", "p0-b", "p0-c", "p0-d"]
            original_file = root / "original.html"
            original_file.write_text("<p>Original map</p>", encoding="utf-8")
            original = {
                "variants": [
                    {"id": key, "title": key, "description": "Original direction",
                     "skill_ids": [], "artifacts": [
                         {"id": f"{key}-preview", "title": "Original map",
                          "type": "preview", "path": original_file.name},
                     ]}
                    for key in original_ids
                ],
            }
            manifest.write_text(json.dumps(original), encoding="utf-8")
            state_path = root / "state"
            before = Playground(state_path, manifest_path=manifest)
            before.mutate("review.submit", {
                "project_id": "infernum", "variant_id": "p0-a", "status": "approved",
            })
            previous = before.state("infernum")
            previous_blob = before.artifact("p0-a-preview")

            revision_file = root / "revision.html"
            revision = {
                "variants": [
                    {"id": "p0-a-rework", "parent_variant_id": "p0-a", "version": 2,
                     "title": "Reworked map", "description": "New direction", "actor": "codex",
                     "skill_ids": [], "artifacts": [
                         {"id": "p0-a-rework-preview", "title": "Reworked map",
                          "type": "preview", "path": revision_file.name},
                     ]},
                ],
            }
            (root / "manifest-rework.json").write_text(json.dumps(revision), encoding="utf-8")
            with self.assertRaises(FileNotFoundError):
                Playground(state_path, manifest_path=manifest).state("infernum")
            revision_file.write_text("<p>Reworked map</p>", encoding="utf-8")

            reopened = Playground(state_path, manifest_path=manifest)
            snapshot = reopened.state("infernum")
            self.assertEqual(snapshot["variants"][:-1], previous["variants"])
            self.assertEqual(snapshot["stages"], previous["stages"])
            self.assertEqual(reopened.artifact("p0-a-preview"), previous_blob)
            item = snapshot["variants"][-1]
            self.assertEqual((item["id"], item["parent_variant_id"], item["version"]),
                             ("p0-a-rework", "p0-a", 2))
            self.assertEqual((item["review_status"], item["actor"], item["stage_id"]), ("review", "codex", "p0"))
            self.assertEqual(len(snapshot["experiments"]), len(previous["experiments"]) + 1)
            run = reopened.run("infernum", item["run_id"])
            self.assertEqual(run["context"]["inputs"][0]["id"], "p0-a-preview")
            self.assertTrue(reopened.artifact(item["preview_id"])[0]["trusted"])

            again = Playground(state_path, manifest_path=manifest).state("infernum")
            self.assertEqual(again["variants"], snapshot["variants"])
            self.assertEqual(again["runs"], snapshot["runs"])
            self.assertEqual(again["events"], snapshot["events"])

            review = reopened.mutate("review.submit", {
                "project_id": "infernum", "variant_id": "p0-a-rework", "status": "revision_requested",
                "text": "Add a district map.",
            })
            reviewed = reopened.state("infernum")
            district = revision["variants"][0]
            third = {**district, "id": "p0-a-districts", "parent_variant_id": "p0-a-rework", "version": 3,
                     "link_parent_review": True,
                     "artifacts": [{**district["artifacts"][0], "id": "p0-a-districts-preview"}]}
            (root / "manifest-districts.json").write_text(json.dumps({"variants": [third]}), encoding="utf-8")
            upgraded = Playground(state_path, manifest_path=manifest)
            latest = upgraded.state("infernum")
            self.assertEqual(latest["variants"][:-1], reviewed["variants"])
            self.assertEqual(latest["reviews"], reviewed["reviews"])
            self.assertEqual(latest["variants"][-1]["review_status"], "review")
            context = upgraded.run("infernum", "p0-a-districts-run")["context"]
            self.assertEqual(context["experiment"]["review_id"], review["id"])
            self.assertEqual(context["review"]["text"], review["text"])
            self.assertEqual(context["inputs"][0]["id"], "p0-a-rework-preview")

            clean = Playground(root / "clean", manifest_path=manifest)
            self.assertEqual([item["version"] for item in clean.state("infernum")["variants"]],
                             [1, 1, 1, 1, 2, 3])
            self.assertIsNone(clean.run("infernum", "p0-a-districts-run")["context"]["review"])


if __name__ == "__main__":
    unittest.main()
