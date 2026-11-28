from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from ops.environments.stage import DIRS, GiB, MiB, render

TEMPLATE = Path("ops/environments/t15-stage.template.json")


def observed():
    def profile(kind, num):
        root = f"/isolated/{kind}"
        return {
            "name": "naijue-" + kind,
            "clusterId": f"cluster-{num}", "instanceId": f"instance-{num}",
            "accountStoreId": f"accounts-{num}", "sessionKeyId": f"key-{num}",
            "storage": {name: {"realPath": root if name == "root" else root + "/" + name,
                               "identity": [1, num + i]} for i, name in enumerate(DIRS)}
        }
    prod, stage = profile("prod", 100), profile("stage", 200)
    prod.update(databaseName="erp", databaseRolePrefix="erp", networks=["prod-private"])
    stage.update(databaseName="demo_8877_stage_longterm", databaseRolePrefix="njstage",
                 networks=["naijue-stage-ingress", "naijue-stage-front", "naijue-stage-data"],
                 publicRoutePresent=False, fixturesOnly=True, appImage="sha256:" + "a" * 64,
                 limits={
                     "stageQuotaBytes": 4 * GiB, "stageUsedBytes": GiB, "freePoolBytes": 40 * GiB,
                     "reserveBytes": 25 * GiB, "restoreWorkspaceBytes": 10 * GiB,
                     "poolTotalBytes": 100 * GiB, "quotaEffective": True, "quotaCoversStageStorage": True,
                     "availableAfterProdBytes": 2 * GiB, "availableAfterProdCpuMilli": 2000,
                     "memoryBytes": {"web": 192 * MiB, "app": 256 * MiB, "db": GiB},
                     "cpuMilli": {"web": 250, "app": 500, "db": 750}})
    return {"prod": prod, "stage": stage}


class StageConfiguration(unittest.TestCase):
    def test_renderer_binds_only_stage_settings_and_preserves_loopback(self):
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "observed.json"
            file.write_text(json.dumps(observed()))
            raw = subprocess.check_output([sys.executable, "-B", "-m", "ops.environments.stage",
                "--template", str(TEMPLATE), "--observations", str(file)])
        doc = json.loads(raw)
        compose, contract = doc["compose"], doc["stageContract"]
        self.assertEqual(compose["name"], "naijue-stage")
        self.assertTrue(compose["networks"]["data"]["internal"])
        self.assertTrue(compose["networks"]["front"]["internal"])
        web, app, db = (compose["services"][k] for k in ("web", "app", "db"))
        self.assertEqual(web["ports"][0]["host_ip"], "127.0.0.1")
        self.assertEqual(web["ports"][0]["published"], "18081")
        self.assertNotIn("ports", app)
        self.assertNotIn("ports", db)
        self.assertNotIn("/isolated/prod", raw.decode())
        self.assertEqual(app["environment"]["POSTGRES_HOST"], "db")
        self.assertEqual(db["environment"]["POSTGRES_DB"], app["environment"]["POSTGRES_DB"])
        self.assertEqual(db["volumes"][0]["source"], "/isolated/stage/database")
        self.assertEqual(db["mem_limit"], db["memswap_limit"])
        self.assertEqual(contract["sessionKeyFile"], "/isolated/stage/secrets/session.key")
        self.assertEqual(contract["mode"], "MAINTENANCE_TEMPLATE_ONLY")

    def test_mixed_identity_routing_and_insufficient_resource_evidence_fail_closed(self):
        base = TEMPLATE.read_bytes()
        for key in ("accountStoreId", "sessionKeyId", "clusterId", "instanceId"):
            data = observed()
            data["stage"][key] = data["prod"][key]
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "SHARED_"):
                render(base, data)
        for key, value, error in (("publicRoutePresent", True, "STAGE_DATA_OR_ROUTE_UNSAFE"),
                                  ("fixturesOnly", False, "STAGE_DATA_OR_ROUTE_UNSAFE")):
            data = observed()
            data["stage"][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, error):
                render(base, data)
        for key, value, error in (("quotaEffective", False, "INSUFFICIENT_DISK_OR_QUOTA"),
                                  ("freePoolBytes", 35 * GiB, "INSUFFICIENT_DISK_OR_QUOTA"),
                                  ("availableAfterProdBytes", GiB, "RESOURCE_BUDGET_EXCEEDED")):
            data = observed()
            data["stage"]["limits"][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, error):
                render(base, data)

    def test_aliases_to_production_storage_and_modified_base_are_rejected(self):
        data = observed()
        data["stage"]["storage"]["database"]["identity"] = deepcopy(data["prod"]["storage"]["database"]["identity"])
        with self.assertRaisesRegex(ValueError, "SHARED_STORAGE"):
            render(TEMPLATE.read_bytes(), data)
        with self.assertRaisesRegex(ValueError, "UNRECOGNIZED_T15_TEMPLATE"):
            render(TEMPLATE.read_bytes() + b" ", observed())
