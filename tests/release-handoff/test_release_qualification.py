from pathlib import Path
import hashlib
import tempfile
import unittest

from ops.release.qualification import CHAIN, qualified, verify_artifacts


class ReleaseQualification(unittest.TestCase):
    def test_only_one_complete_isolated_chain_qualifies_the_exact_same_package(self):
        index = {"archiveSha256": "a"*64, "manifestSha256": "b"*64, "sharedRuntimeSha256": "c"*64,
                 "stageIndexSha256": "d"*64, "buildId": "candidate-3"}
        receipt = {**index, "environment": "naijue-stage", "fixtureDataOnly": True,
                   "chain": [{"phase": p, "passed": True, "atMillis": i+1} for i,p in enumerate(CHAIN)]}
        self.assertEqual(qualified(index, receipt)["archiveSha256"], "a"*64)
        for changed in ({"archiveSha256": "e"*64}, {"sharedRuntimeSha256": "a"*64},
                        {"stageIndexSha256": "b"*64}, {"chain": receipt["chain"][:2]}):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                qualified(index, {**receipt, **changed})

    def test_actual_bound_file_must_match_the_sealed_old_or_new_digest(self):
        with tempfile.TemporaryDirectory() as path:
            file = Path(path) / "history.py"
            file.write_bytes(b"release-3")
            verify_artifacts(path, {"history.py": hashlib.sha256(b"release-3").hexdigest()})
            with self.assertRaisesRegex(ValueError, "ARTIFACT_PIN_MISMATCH"):
                verify_artifacts(path, {"history.py": hashlib.sha256(b"release-2").hexdigest()})
