import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest


DEPLOY = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'scripts/release/deploy-candidate.py'))
BUILD = 'workflow-test'
COMMIT = 'a' * 40


class PortableArchive(unittest.TestCase):
    def check_archive(self, root, origin):
        members = {
            'package.json': b'{}',
            'package-lock.json': b'{}',
            'web/index.html': b'<html/>',
            DEPLOY['RELEASE_CONTRACT']['entrypoints']['backend']['member']: b'export {};',
        }
        rows = [{'path': name, 'bytes': len(raw), 'sha256': DEPLOY['digest'](raw)}
                for name, raw in members.items()]
        manifest = dict(format='naijue-release-v1', buildId=BUILD, sourceCommit=COMMIT,
                        apiPrefix='/api', members=rows, **origin)
        manifest_bytes = json.dumps(manifest).encode()
        manifest_path = root / 'release-manifest.json'
        manifest_path.write_bytes(manifest_bytes)
        members['release-manifest.json'] = manifest_bytes
        archive = root / 'release.tar.gz'
        with tarfile.open(archive, 'w:gz') as output:
            for name, raw in members.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(raw)
                output.addfile(entry, io.BytesIO(raw))
        parsed, content = DEPLOY['verified_archive'](
            {'path': str(archive), 'bytes': archive.stat().st_size, 'sha256': DEPLOY['digest'](archive.read_bytes())},
            {'path': str(manifest_path), 'sha256': DEPLOY['digest'](manifest_bytes)}, BUILD, COMMIT)
        self.assertEqual(parsed, manifest)
        self.assertEqual(content, members)

    def test_deployment_accepts_both_exact_manifest_encodings(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            self.check_archive(root, {'publicOrigin': DEPLOY['ORIGIN']})
            self.check_archive(root, {'originMode': 'same-origin', 'assetBasePath': f'/assets/{BUILD}/'})

    def test_deployment_rejects_mixed_origin_or_wrong_asset_namespace(self):
        portable = {'originMode': 'same-origin', 'assetBasePath': f'/assets/{BUILD}/'}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            for origin in ({**portable, 'publicOrigin': DEPLOY['ORIGIN']},
                           {**portable, 'assetBasePath': '/assets/another-build/'},
                           {'publicOrigin': 'https://other.example'}):
                with self.subTest(origin=origin), self.assertRaisesRegex(DEPLOY['Refused'], 'RELEASE_IDENTITY_MISMATCH'):
                    self.check_archive(root, origin)
