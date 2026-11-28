from pathlib import Path
import json
import subprocess
import sys
import tempfile
import unittest

from ops.recovery.review import alert, recommend, verify_program_rollback, verify_recovery

BEFORE = {"clusterId": "cluster-current", "dataVolumeId": "data-original",
          "mediaVolumeId": "media-original", "routeId": "public-original",
          "buildSha256": "a" * 64, "authorizedQueryVerified": True}
NOW = {**BEFORE, "schemaCompatibleWithPrevious": True, "businessWritesSinceChange": True}
SNAPSHOT = {"pairId": "pair-1", "sourceCluster": "cluster-current", "atUnix": 1000,
            "walContinuous": True, "verifiedReadable": True, "keysAvailable": True,
            **{k: {"pairId": "pair-1", "sha256": "b" * 64}
               for k in ("database", "wal", "media", "configuration")}}
RUNTIME = {"diskReserveOK": True, "raidHealthy": True, "productionServiceOK": True}
EXPECTED = {**BEFORE, "instanceId": "primary"}
RESTORE = {"pairId": "pair-1", "sourceCluster": "cluster-current",
           "targetClass": "restricted-recovery", "publicRoutePresent": False, "dailyStageUsed": False,
           "targetInstanceId": "restored", "targetVolumeId": "recovery-data",
           "targetMediaVolumeId": "recovery-media", "incidentUnix": 1600, "firstQueryUnix": 1720,
           **dict.fromkeys(("sourceVolumePreserved", "replayReachedPair", "matchedRoles",
                           "authorizedQueryVerified", "documentTotalsMatch", "mediaHashesMatch",
                           "configurationMatches"), True)}


class RecoveryReview(unittest.TestCase):
    def test_compatible_program_switch_keeps_current_data_and_existing_route(self):
        self.assertEqual(recommend(NOW, BEFORE), "PROGRAM_ROLLBACK_SAME_DATA")
        receipt = {**BEFORE, "startedUnix": 1000, "firstQueryUnix": 1101, "restoredBackup": False,
                   **dict.fromkeys(("ownGenerationStopped", "ownerLockPreserved",
                                   "knownRecentDataStillVisible", "mediaReadable", "rolesUnchanged"), True)}
        self.assertEqual(verify_program_rollback(BEFORE, receipt), {
            "status": "PROGRAM_ROLLBACK_VERIFIED", "queryAvailableAfterSeconds": 101})
        for changed in ({"knownRecentDataStillVisible": False}, {"restoredBackup": True},
                        {"dataVolumeId": "restored-from-old"}):
            with self.assertRaises(ValueError):
                verify_program_rollback(BEFORE, {**receipt, **changed})

    def test_incompatible_change_with_new_writes_requests_preservation_not_overwrite(self):
        current = {**NOW, "schemaCompatibleWithPrevious": False}
        self.assertEqual(recommend(current, BEFORE), "PRESERVE_AND_REVIEW_WRITES")
        self.assertEqual(recommend({**current, "businessWritesSinceChange": None}, BEFORE),
                         "PRESERVE_AND_REVIEW_WRITES")
        self.assertEqual(recommend({**current, "businessWritesSinceChange": False}, BEFORE),
                         "ISOLATED_RESTORE_ONLY")

    def test_independent_paired_recovery_computes_loss_and_recovery_time(self):
        result = verify_recovery(EXPECTED, SNAPSHOT, RESTORE)
        self.assertEqual(result, {"status": "ISOLATED_RECOVERY_VERIFIED", "lossExposureSeconds": 600,
                                  "recoverySeconds": 120, "pointWithin15Minutes": True})
        over = verify_recovery(EXPECTED, SNAPSHOT, {**RESTORE, "incidentUnix": 1920, "firstQueryUnix": 2000})
        self.assertEqual(over["lossExposureSeconds"], 920)
        self.assertFalse(over["pointWithin15Minutes"])

    def test_missing_wal_mixed_media_public_target_and_daily_stage_fail(self):
        for changed in ({"walContinuous": False}, {"media": {"pairId": "elsewhere","sha256": "a"*64}},
                        {"keysAvailable": False}):
            with self.assertRaises(ValueError):
                verify_recovery(EXPECTED, {**SNAPSHOT, **changed}, RESTORE)
        for changed in ({"targetVolumeId": BEFORE["dataVolumeId"]}, {"dailyStageUsed": True},
                        {"publicRoutePresent": True}, {"replayReachedPair": False}):
            with self.assertRaises(ValueError):
                verify_recovery(EXPECTED, SNAPSHOT, {**RESTORE, **changed})

    def test_notification_fires_once_on_stale_then_once_on_real_recovery(self):
        def tick(state, now, operational=RUNTIME, snapshot=SNAPSHOT):
            return alert(state, "cluster-current", snapshot, now, operational=operational)
        self.assertIsNone(tick("HEALTHY", 1900)["notice"])
        self.assertEqual(tick("HEALTHY", 1901)["notice"], "ALERT")
        self.assertIsNone(tick("DEGRADED", 1920)["notice"])
        self.assertEqual(tick("DEGRADED", 1600)["notice"], "RESOLVED")
        self.assertEqual(tick("HEALTHY", 1001, snapshot={**SNAPSHOT, "sourceCluster": "stage"})["issues"],
                         ["NO_TRUSTED_RECOVERY_POINT"])

    def test_cli_outputs_decision_only(self):
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "review.json"
            file.write_text(json.dumps({"current": NOW, "previous": BEFORE}))
            out = subprocess.check_output([sys.executable, "-B", "-m", "ops.recovery.review", "decide", str(file)])
        self.assertEqual(json.loads(out), {"action": "PROGRAM_ROLLBACK_SAME_DATA"})
