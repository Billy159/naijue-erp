"""Render the approved T15 topology in an independently mapped stage scope.

This is a local config generator. Observations must come from the privileged
operator's current readback. No filesystem probes or deployment are performed.
"""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path, PurePosixPath
import re

BASE_SHA = "bd0e73181eafe93eab837832a61a67b8086ed937c6fb438588f6220765b823b8"
BASE_ROOT = PurePosixPath("/srv/example-erp/stage")
NETWORKS = {"naijue-stage-ingress", "naijue-stage-front", "naijue-stage-data"}
DIRS = ("root", "database", "media", "secrets", "config")
IDS = ("clusterId", "instanceId", "accountStoreId", "sessionKeyId")
MiB = 2**20
GiB = 2**30


def require(value, code):
    if not value:
        raise ValueError(code)


def location(value):
    p = PurePosixPath(value)
    require(p.is_absolute() and p != PurePosixPath("/") and p.as_posix() == value
            and ".." not in p.parts and not any(c.isspace() or c in "$\\" for c in value),
            "NONCANONICAL_PATH")
    return p


def overlaps(a, b):
    return a == b or a in b.parents or b in a.parents


def positive(value):
    return type(value) is int and value > 0


def physical(value):
    return (isinstance(value, list) and len(value) == 2
            and all(type(number) is int and number >= 0 for number in value)
            and value[1] > 0)


def render(base_bytes, evidence):
    require(hashlib.sha256(base_bytes).hexdigest() == BASE_SHA, "UNRECOGNIZED_T15_TEMPLATE")
    base = json.loads(base_bytes)
    prod, stage = evidence["prod"], evidence["stage"]
    require(prod["name"] == "naijue-prod" and stage["name"] == "naijue-stage",
            "ENVIRONMENT_IDENTITY_MISMATCH")
    for key in IDS:
        require(all(isinstance(x[key], str) and x[key] for x in (prod, stage))
                and prod[key] != stage[key], "SHARED_" + key)
    require(set(stage["networks"]) == NETWORKS and set(prod["networks"])
            and not NETWORKS.intersection(prod["networks"]), "NETWORKS_NOT_SEPARATE")
    require(stage["databaseName"] == "demo_8877_stage_longterm"
            and stage["databaseName"] != prod["databaseName"], "DATABASE_NAME_MISMATCH")
    require(stage["databaseRolePrefix"] == "njstage"
            and stage["databaseRolePrefix"] != prod["databaseRolePrefix"], "ROLE_PREFIX_MISMATCH")
    paths = {}
    for profile in (prod, stage):
        locs = profile["storage"]
        require(set(locs) == set(DIRS), "INCOMPLETE_STORAGE")
        parsed = {k: location(row["realPath"]) for k, row in locs.items()}
        require(all(physical(row["identity"]) for row in locs.values())
                and len({tuple(row["identity"]) for row in locs.values()}) == len(DIRS)
                and all(parsed["root"] in parsed[k].parents for k in DIRS[1:]),
                "STORAGE_NOT_IN_OWN_ROOT")
        require(all(not overlaps(parsed[a], parsed[b])
                    for i, a in enumerate(DIRS[1:]) for b in DIRS[i + 2:]),
                "INTERNAL_STORAGE_OVERLAP")
        paths[profile["name"]] = parsed
    require(all(not overlaps(a, b) for a in paths[prod["name"]].values()
                for b in paths[stage["name"]].values())
            and not {tuple(x["identity"]) for x in prod["storage"].values()}.intersection(
                tuple(x["identity"]) for x in stage["storage"].values()), "SHARED_STORAGE")
    require(stage["fixturesOnly"] is True and stage["publicRoutePresent"] is False,
            "STAGE_DATA_OR_ROUTE_UNSAFE")

    limits = stage["limits"]
    cap, used, free, reserve, recover = (
        limits[k] for k in ("stageQuotaBytes", "stageUsedBytes", "freePoolBytes",
                            "reserveBytes", "restoreWorkspaceBytes")
    )
    require(all(positive(x) for x in (cap, free, reserve, recover))
            and type(used) is int and 0 <= used < cap
            and limits["quotaEffective"] is True and limits["quotaCoversStageStorage"] is True
            and free >= (cap - used) + reserve + recover, "INSUFFICIENT_DISK_OR_QUOTA")
    require(limits["reserveBytes"] >= max(2 * GiB, limits["poolTotalBytes"] // 4)
            and positive(limits["poolTotalBytes"]) and free <= limits["poolTotalBytes"],
            "DISK_RESERVE_TOO_SMALL")
    memory = limits["memoryBytes"]
    cpu = limits["cpuMilli"]
    require(set(memory) == set(cpu) == {"web", "app", "db"}
            and all(positive(value) for value in [*memory.values(), *cpu.values()])
            and all(memory[key] >= minimum for key, minimum in
                    (("web", 64 * MiB), ("app", 128 * MiB), ("db", 256 * MiB)))
            and sum(memory.values()) <= limits["availableAfterProdBytes"]
            and sum(cpu.values()) <= limits["availableAfterProdCpuMilli"], "RESOURCE_BUDGET_EXCEEDED")
    image = stage["appImage"]
    require(re.fullmatch(r"(?:[a-zA-Z0-9._:/-]+@)?sha256:[0-9a-f]{64}", image), "UNPINNED_IMAGE")

    services = deepcopy(base["services"])
    mapping = paths[stage["name"]]
    for name, service in services.items():
        service["mem_limit"] = memory[name]
        service["memswap_limit"] = memory[name]
        service["cpus"] = cpu[name] / 1000
        for mount in service["volumes"]:
            rel = PurePosixPath(mount["source"]).relative_to(BASE_ROOT)
            first, *rest = rel.parts
            source = {
                "postgres": mapping["database"], "media": mapping["media"],
                "secrets": mapping["secrets"], "config": mapping["config"]
            }[first]
            mount["source"] = str(source.joinpath(*rest))
    app, db = services["app"], services["db"]
    app["image"] = image
    app["environment"].update(
        POSTGRES_DB=stage["databaseName"], POSTGRES_USER="njstage_app",
        POSTGRES_ROLE_PREFIX="njstage", POSTGRES_CLUSTER_ID=stage["clusterId"],
        POSTGRES_INSTANCE_ID=stage["instanceId"])
    db["environment"].update(POSTGRES_DB=stage["databaseName"], POSTGRES_USER="njstage_bootstrap")
    db["healthcheck"]["test"] = ["CMD", "pg_isready", "-U", "njstage_bootstrap", "-d", stage["databaseName"]]
    return {
        "compose": {**base, "services": services},
        "stageContract": {
            "origin": "https://localhost:18443", "loopbackPort": 18081,
            "accountStoreId": stage["accountStoreId"], "sessionKeyId": stage["sessionKeyId"],
            "sessionKeyFile": str(mapping["secrets"] / "session.key"),
            "mustUseFixtureAccountsOnly": True, "mustKeepProductionRoutesSeparate": True,
            "mode": "MAINTENANCE_TEMPLATE_ONLY"
        }
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--template", type=Path, required=True)
    parser.add_argument("--observations", type=Path, required=True)
    opts = parser.parse_args()
    try:
        result = render(opts.template.read_bytes(), json.loads(opts.observations.read_bytes()))
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, str(error) + "\n")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
