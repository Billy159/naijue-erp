"""Read-only decision and acceptance checks for rollback/recovery rehearsals.

No service, database, route, backup or notification actions are implemented.
The operator supplies authenticated observations and uses existing controls.
"""
import argparse
import json
from pathlib import Path
import re

SHA = re.compile(r"[0-9a-f]{64}")
RECOVERY_LIMIT_SECONDS = 900


def require(value, code):
    if not value:
        raise ValueError(code)


def timestamp(value):
    return type(value) is int and value > 0


def oid(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[A-Za-z0-9._:-]{1,255}", value))


def artifact(value):
    return isinstance(value, str) and bool(SHA.fullmatch(value))


def backup_group(source, snapshot):
    require(oid(source) and snapshot["sourceCluster"] == source, "BACKUP_SOURCE_MISMATCH")
    pair = snapshot["pairId"]
    require(oid(pair) and timestamp(snapshot["atUnix"])
            and all(snapshot[k]["pairId"] == pair and artifact(snapshot[k]["sha256"])
                    for k in ("database", "wal", "media", "configuration")), "BACKUP_PAIR_MISMATCH")
    require(snapshot["walContinuous"] is True and snapshot["verifiedReadable"] is True
            and snapshot["keysAvailable"] is True, "BACKUP_NOT_RECOVERABLE")
    return pair


def recommend(current, previous):
    """Never recommends replacing a live data volume with an older snapshot."""
    if (current["schemaCompatibleWithPrevious"] is True
            and previous["authorizedQueryVerified"] is True
            and oid(current["clusterId"]) and current["clusterId"] == previous["clusterId"]
            and oid(current["dataVolumeId"]) and current["dataVolumeId"] == previous["dataVolumeId"]
            and oid(current["mediaVolumeId"]) and current["mediaVolumeId"] == previous["mediaVolumeId"]
            and artifact(previous["buildSha256"]) and oid(previous["routeId"])):
        return "PROGRAM_ROLLBACK_SAME_DATA"
    if current["businessWritesSinceChange"] is not False:
        return "PRESERVE_AND_REVIEW_WRITES"
    return "ISOLATED_RESTORE_ONLY"


def verify_program_rollback(previous, receipt):
    require(previous["authorizedQueryVerified"] is True and artifact(previous["buildSha256"])
            and all(receipt[k] == previous[k] and oid(previous[k])
                    for k in ("clusterId", "dataVolumeId", "mediaVolumeId", "routeId"))
            and receipt["buildSha256"] == previous["buildSha256"], "PROGRAM_ROLLBACK_BINDING_MISMATCH")
    require(all(receipt[k] is True for k in ("ownGenerationStopped", "ownerLockPreserved", "authorizedQueryVerified",
                                             "knownRecentDataStillVisible", "mediaReadable", "rolesUnchanged"))
            and receipt["restoredBackup"] is False, "PROGRAM_ROLLBACK_INCOMPLETE")
    require(timestamp(receipt["startedUnix"]) and timestamp(receipt["firstQueryUnix"])
            and receipt["firstQueryUnix"] >= receipt["startedUnix"], "BAD_RECOVERY_TIMELINE")
    return {"status": "PROGRAM_ROLLBACK_VERIFIED", "queryAvailableAfterSeconds":
            receipt["firstQueryUnix"] - receipt["startedUnix"]}


def verify_recovery(expected, snapshot, receipt):
    pair = backup_group(expected["clusterId"], snapshot)
    require(receipt["pairId"] == pair and receipt["sourceCluster"] == expected["clusterId"]
            and receipt["targetClass"] == "restricted-recovery" and receipt["publicRoutePresent"] is False
            and receipt["dailyStageUsed"] is False, "ISOLATED_TARGET_REQUIRED")
    for target_key, source_key in (("targetInstanceId", "instanceId"), ("targetVolumeId", "dataVolumeId"),
                                   ("targetMediaVolumeId", "mediaVolumeId")):
        require(oid(receipt[target_key]) and oid(expected[source_key])
                and receipt[target_key] != expected[source_key], "SOURCE_TARGET_NOT_DISTINCT")
    require(all(receipt[k] is True for k in
                ("sourceVolumePreserved", "replayReachedPair", "matchedRoles",
                 "authorizedQueryVerified", "documentTotalsMatch", "mediaHashesMatch", "configurationMatches")),
            "RECOVERY_EVIDENCE_INCOMPLETE")
    require(timestamp(receipt["incidentUnix"]) and timestamp(receipt["firstQueryUnix"])
            and snapshot["atUnix"] <= receipt["incidentUnix"] <= receipt["firstQueryUnix"], "BAD_RECOVERY_TIMELINE")
    loss = receipt["incidentUnix"] - snapshot["atUnix"]
    return {"status": "ISOLATED_RECOVERY_VERIFIED", "lossExposureSeconds": loss,
            "recoverySeconds": receipt["firstQueryUnix"] - receipt["incidentUnix"],
            "pointWithin15Minutes": loss <= RECOVERY_LIMIT_SECONDS}


def alert(previous, expected_source, current, now, *, operational):
    """Returns a deduplicated operator notification decision, never sends it."""
    require(previous in {"UNKNOWN", "HEALTHY", "DEGRADED"} and timestamp(now), "INVALID_MONITOR_STATE")
    issues = []
    try:
        backup_group(expected_source, current)
        age = now - current["atUnix"]
        require(age >= 0, "BACKUP_TIME_IN_FUTURE")
        if age > RECOVERY_LIMIT_SECONDS:
            issues.append("RECOVERY_POINT_STALE")
    except (ValueError, KeyError, TypeError):
        issues.append("NO_TRUSTED_RECOVERY_POINT")
    for key, code in (("diskReserveOK", "LOW_DISK_RESERVE"), ("raidHealthy", "RAID_NOT_HEALTHY"),
                      ("productionServiceOK", "SERVICE_NOT_HEALTHY")):
        if operational.get(key) is not True:
            issues.append(code)
    state = "DEGRADED" if issues else "HEALTHY"
    notice = ("ALERT" if state == "DEGRADED" else "RESOLVED") if state != previous and (
        state == "DEGRADED" or previous == "DEGRADED") else None
    return {"state": state, "notice": notice, "issues": issues}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("decide", "program", "recovery", "alert"))
    parser.add_argument("observed", type=Path)
    args = parser.parse_args()
    try:
        r = json.loads(args.observed.read_bytes())
        if args.action == "decide":
            result = {"action": recommend(r["current"], r["previous"])}
        elif args.action == "program":
            result = verify_program_rollback(r["previous"], r["receipt"])
        elif args.action == "recovery":
            result = verify_recovery(r["expected"], r["snapshot"], r["receipt"])
        else:
            result = alert(r["previousState"], r["expectedCluster"], r["snapshot"], r["nowUnix"],
                           operational=r["operational"])
    except (ValueError, KeyError, TypeError, OSError) as error:
        parser.exit(1, str(error) + "\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
