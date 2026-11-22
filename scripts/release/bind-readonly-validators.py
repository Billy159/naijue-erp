"""Bind a locally packed application to its Catalog166 read-only deployment helpers."""

import argparse
import hashlib
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory


BASE_HELPER = 'e7d68496de2ca1318359af857412b5c4c45936bfa42aa06b6753039a65e4ec64'
FIRST_INSTALL = 'a260a63e8902cef99ccb6f1e44e88fb4cf015534fc0b1c93a46aa520c9970690'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def checked(path, digest):
    raw = path.read_bytes()
    if sha(raw) != digest:
        raise ValueError(f'Changed release input {path.name}')
    return raw


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Expected one occurrence of the release binding')
    return text.replace(old, new)


def bind(base, manifests, packed, destination):
    """Bind the reviewed read-only helpers to this Exact35 build and its current routes."""
    candidate_path = base / 'deploy-candidate.py'
    candidate = checked(candidate_path, BASE_HELPER).decode()
    first = checked(base / 'deploy-first-install.py', FIRST_INSTALL).decode()
    original = runpy.run_path(str(candidate_path))
    old = original['APP289_RELEASE']
    encode = original['encoded']
    pack_raw = (packed / 'pack-receipt.json').read_bytes()
    pack = json.loads(pack_raw)
    manifest_path = packed / 'release-manifest.json'
    manifest_raw = checked(manifest_path, pack['manifestSha256'])
    manifest = json.loads(manifest_raw)
    build_raw = (manifests / 'build-receipt.json').read_bytes()
    build = json.loads(build_raw)
    identity = {key: manifest[key] for key in ('sourceCommit', 'buildId')}
    if any(record[key] != value for record in (pack, build) for key, value in identity.items()):
        raise ValueError('Build, archive and manifest must identify the same release')
    for field, filename in [('sourceManifestSha256', 'source-manifest.json'), ('buildManifestSha256', 'build-manifest.json')]:
        checked(manifests / filename, manifest[field])
        if build[field] != manifest[field]:
            raise ValueError('Build receipt differs from release manifest')

    template = json.loads(checked(base / 'runtime-template.UNBOUND.json', old['runtimeTemplateSha256']))
    template['build'] = identity
    template_raw = (json.dumps(template, ensure_ascii=False, indent=2) + '\n').encode()
    payload = [{key: member[key] for key in ('path', 'bytes', 'sha256')} for member in manifest['members']]
    payload.append({'path': 'release-manifest.json', 'bytes': len(manifest_raw), 'sha256': sha(manifest_raw)})
    archive = pack['archive']
    pins = dict(identity, sourceManifestSha256=manifest['sourceManifestSha256'],
                buildManifestSha256=manifest['buildManifestSha256'], buildReceiptSha256=sha(build_raw),
                packReceiptSha256=sha(pack_raw), archiveBytes=archive['bytes'], archiveSha256=archive['sha256'],
                manifestSha256=sha(manifest_raw), manifestBytes=len(manifest_raw), normalizedManifestSha256=sha(encode(manifest)),
                nativeSourceSetSha256=manifest['native35']['sourceSetSha256'], nativeClosureMembers=len(manifest['native35']['pins']),
                nativeReferenceIndexSha256=manifest['native35']['referenceIndexSha256'],
                releasePayloadMembers=len(manifest['members']), packedMembers=len(payload),
                runtimeTemplateSha256=sha(template_raw),
                archivePayloadWithoutDependenciesSha256=sha(encode(sorted(payload, key=lambda row: row['path']))))
    if old.keys() != pins.keys() or identity['sourceCommit'] == old['sourceCommit'] or identity['buildId'] == old['buildId']:
        raise ValueError('A distinct successor application is required')
    for key, value in identity.items():
        candidate = replace_once(candidate, repr(old[key]), repr(value))
    for key in old.keys() - identity.keys():
        if old[key] != pins[key]:
            candidate = replace_once(candidate, f'{key!r}: {old[key]!r},', f'{key!r}: {pins[key]!r},')

    detail = "    '/transfers/detail/query',\n"
    candidate = replace_once(candidate, detail, detail + "    '/transfers/history/query',\n")
    candidate = replace_once(candidate, "    '/products/maintenance/detail/query',\n", "")
    # Catalog166 has its own embedded contract and read-only proxy. Its native
    # source layout differs from the older default contract in the same helper.
    contract_path = 'config/release-contract.json'
    contract_raw = (Path(__file__).resolve().parents[2] / contract_path).read_bytes()
    contract = json.loads(contract_raw)
    retired_budgets = {'/api/imported-history/sales/revise', '/api/imported-history/transfers/revise'}
    prior_contract = original['APP289_RELEASE_CONTRACT']
    budgets = [row for row in prior_contract['requestBodyBudgets'] if row['path'] not in retired_budgets]
    if contract != {**prior_contract, 'requestBodyBudgets': budgets}:
        raise ValueError('Unexpected changes to Catalog166 release contract')
    contract_source = dict(path=contract_path, bytes=len(contract_raw), sha256=sha(contract_raw))
    source_manifest = json.loads((manifests / 'source-manifest.json').read_bytes())
    if contract_source not in source_manifest['files']:
        raise ValueError('Packed application uses another release contract')
    candidate = replace_once(candidate, repr(original['APP289_RELEASE_CONTRACT_SOURCE']), repr(contract_source))
    old_budgets = prior_contract['requestBodyBudgets']
    candidate = replace_once(candidate, json.dumps(old_budgets, separators=(',', ':')),
                             json.dumps(budgets, separators=(',', ':')))
    # The generated pair belongs solely to this application. Archive recovery
    # continues to use the helpers issued alongside each original archive.
    plan_check = "    public_http_mode(p)\n"
    exact_plan = ("    need(app289_selected(p) and p.get('runtimeSelector') == 'exact35', "
                  "'EXPLICIT_CURRENT_EXACT35_PLAN_REQUIRED')\n")
    candidate = replace_once(candidate, plan_check, exact_plan + plan_check)
    first = replace_once(first, plan_check, exact_plan + plan_check)
    execute_header = "def execute(p, phase):\n"
    candidate = replace_once(candidate, execute_header, execute_header + exact_plan)
    first = replace_once(first, execute_header, execute_header + exact_plan)
    # These helpers ship with the successor APP. Refuse retired plans at read time,
    # before staging a release or touching the existing entry.
    plan_reader = "def read_plan(filename):\n    p = json_file(filename)\n"
    supported_plan = plan_reader + (
        "    if isinstance(p, dict) and p.get('runtimeSelector') in "
        "('exact26-r1', 'exact26-r2', 'exact26-r3', 'exact26-full'):\n"
        "        raise Refused('EXACT26_RUNTIME_RETIRED')\n"
    )
    candidate = replace_once(candidate, plan_reader, supported_plan)
    first = replace_once(first, plan_reader, supported_plan)
    first = replace_once(first, f'APP576_HELPER_SHA256 = {BASE_HELPER!r}',
                         f'APP576_HELPER_SHA256 = {sha(candidate.encode())!r}')
    view = {'publicHttpMode': original['VIEW_ONLY_HTTP_MODE'], 'runtimeSelector': 'exact35',
            'names': {'app': 'naijue-rewrite-fresh35-first-20261110-r3-app'}}
    previous = original['nginx_configuration_for_plan'](dict(view, sourceCommit=old['sourceCommit'], buildId=old['buildId']))
    rule = b'    "~^POST:/api/transfers/detail/query$" 1;\n'
    expected = replace_once(previous, rule, rule + rule.replace(b'/detail/', b'/history/'))
    expected = replace_once(expected, b'    "~^POST:/api/products/maintenance/detail/query$" 1;\n', b'')
    for route in retired_budgets:
        start = expected.index(f'    location = {route} {{\n'.encode())
        end = expected.index(b'    }\n', start) + len(b'    }\n')
        expected = expected[:start] + expected[end:]
    if destination.exists():
        raise FileExistsError(destination)
    with TemporaryDirectory(dir=destination.parent) as work:
        helper_dir = Path(work) / 'validators'
        helper_dir.mkdir()
        (helper_dir / 'deploy-candidate.py').write_text(candidate)
        (helper_dir / 'deploy-first-install.py').write_text(first)
        (helper_dir / 'runtime-template.UNBOUND.json').write_bytes(template_raw)
        archive_ref = {'path': str(packed / 'release.tar.gz'), 'sha256': archive['sha256'], 'bytes': archive['bytes']}
        manifest_ref = {'path': str(manifest_path), 'sha256': sha(manifest_raw)}
        for name in ('deploy-candidate.py', 'deploy-first-install.py'):
            helper = runpy.run_path(str(helper_dir / name))
            actual, entries = helper['verified_archive'](archive_ref, manifest_ref, identity['buildId'], identity['sourceCommit'])
            if actual != manifest or len(entries) != len(payload):
                raise ValueError('Release contents differ from the packed application')
            if helper['nginx_configuration_for_plan'](dict(view, **identity)) != expected:
                raise ValueError('Unexpected change to the Exact35 read-only gateway')
        helper_dir.rename(destination)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('base', 'manifests', 'packed', 'destination'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    bind(args.base.resolve(), args.manifests.resolve(), args.packed.resolve(), args.destination.resolve())
