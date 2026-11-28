"""Compare sealed observations; this code neither creates evidence nor activates an app."""
import hashlib
from pathlib import Path, PurePosixPath
import re

SHA = re.compile(r"[a-f0-9]{64}")
CHAIN = ("db_ready", "app_assembled", "historical_views_loaded", "app_ready",
         "readonly_gateway_ready", "authenticated_query", "release_checks")


def need(condition, code):
    if not condition:
        raise ValueError(code)


def verify_artifacts(root, expected):
    """The caller must obtain expected pins from the sealed independent index."""
    root = Path(root).resolve(strict=True)
    need(isinstance(expected, dict) and bool(expected), "MISSING_SEALED_PINS")
    for name, pin in expected.items():
        require_path = PurePosixPath(name)
        need(bool(require_path.parts) and not require_path.is_absolute() and ".." not in require_path.parts
             and require_path.as_posix() == name and isinstance(pin, str) and SHA.fullmatch(pin),
             "INVALID_SEALED_PIN")
        file = root / require_path
        need(file.resolve(strict=True) == file and file.is_file(), "UNBOUND_ARTIFACT_PATH")
        actual = hashlib.sha256()
        with file.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                actual.update(chunk)
        need(actual.hexdigest() == pin, "ARTIFACT_PIN_MISMATCH")


def qualified(index, stage_receipt):
    """Only accept original receipts already authenticated by the owner."""
    need(stage_receipt["environment"] == "naijue-stage" and stage_receipt["fixtureDataOnly"] is True,
         "WRONG_TEST_ENVIRONMENT")
    keys = ("archiveSha256", "manifestSha256", "sharedRuntimeSha256", "buildId")
    need(all(isinstance(index[k], str) and bool(index[k]) and stage_receipt[k] == index[k] for k in keys)
         and all(SHA.fullmatch(index[k]) for k in keys[:3]), "STAGE_RELEASE_IDENTITY_MISMATCH")
    need(stage_receipt["stageIndexSha256"] == index["stageIndexSha256"]
         and SHA.fullmatch(index["stageIndexSha256"]), "STAGE_INDEX_MISMATCH")
    evidence = stage_receipt["chain"]
    need(isinstance(evidence, list) and tuple(step["phase"] for step in evidence) == CHAIN
         and all(step["passed"] is True for step in evidence), "INCOMPLETE_STAGE_CHAIN")
    times = [step["atMillis"] for step in evidence]
    need(all(type(x) is int and x > 0 for x in times) and times == sorted(times), "INVALID_STAGE_TIMELINE")
    return {k: index[k] for k in keys}
