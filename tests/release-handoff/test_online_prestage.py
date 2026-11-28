"""Only synthetic data and a local, loopback old application."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
from threading import Thread
from time import monotonic_ns
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen

from ops.release.candidate import CandidateError, CandidateStore, Binding, Withdrawn


def sha(data):
    return hashlib.sha256(data).hexdigest()


class OldApp(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/orders" or self.headers.get("Cookie") != "session=synthetic":
            self.send_error(401)
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"release":"old","rows":[{"id":"example-order"}]}')

    def log_message(self, *args):
        pass


def example(build="candidate-1", payload=b"new frontend"):
    manifest = json.dumps({
        "format": "naijue-release-v1", "buildId": build,
        "members": [{"path": "web/index.html", "bytes": len(payload), "sha256": sha(payload)}]
    }).encode()
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        root = tarfile.TarInfo(".")
        root.type = tarfile.DIRTYPE
        tar.addfile(root)
        for name, data in (("release-manifest.json", manifest), ("web/index.html", payload)):
            member = tarfile.TarInfo(name)
            member.size = len(data)
            tar.addfile(member, io.BytesIO(data))
    archive = buf.getvalue()
    index = b'{"testOnly":true}'
    return Binding(build, len(archive), sha(archive), sha(manifest), sha(index)), archive, manifest, index


class OnlinePrestage(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.store = CandidateStore(self.root)
        self.binding, self.archive, self.manifest, self.index = example()

    def test_old_authenticated_query_remains_available_until_candidate_ready(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), OldApp) as server:
            worker = Thread(target=server.serve_forever)
            worker.start()
            try:
                def check_old():
                    req = Request(f"http://127.0.0.1:{server.server_port}/orders",
                                  headers={"Cookie": "session=synthetic"})
                    with urlopen(req, timeout=3) as response:
                        return monotonic_ns(), response.status, json.load(response)

                before = check_old()
                self.store.begin("op-1", self.binding)
                first, rest = self.archive[:30], self.archive[30:]
                self.store.append("op-1", 0, first, sha(b""))
                during_upload = check_old()
                self.store.append("op-1", len(first), rest, sha(first))
                self.assertEqual(self.store.finalize("op-1", self.manifest, self.index)["phase"],
                                 "ARCHIVE_VERIFIED")
                observed = []

                def authority(evidence):
                    observed.append(check_old())
                    self.assertEqual(evidence["phase"], "MATERIALIZED")
                    return Withdrawn("op-1", evidence["binding"], tuple(evidence["directoryIdentity"]),
                                     "synthetic-policy-readback")

                self.assertEqual(self.store.prepare("op-1")["phase"], "MATERIALIZED")
                receipt = self.store.prepare("op-1", authority)
                after = check_old()
                self.assertEqual(receipt["phase"], "CANDIDATE_READY")
                self.assertEqual(receipt["withdrawalProof"], "synthetic-policy-readback")
                self.assertEqual((self.root / receipt["directory"] / "web/index.html").read_bytes(),
                                 b"new frontend")
                self.assertEqual(self.store.status("op-1"), receipt)
                points = [before, during_upload, *observed, after]
                self.assertEqual(len(points), 4)
                self.assertEqual([p[0] for p in points], sorted(p[0] for p in points))
                if os.environ.get("NAIJUE_TEST_TIMELINE") == "1":
                    labels = ("before", "during_upload", "after_materialization_before_ready", "after_ready")
                    print("old-query evidence:", json.dumps([
                        {"phase": label, "elapsedMs": round((point[0] - before[0]) / 1e6, 3),
                         "http": point[1], "bodySha256": sha(json.dumps(point[2], sort_keys=True).encode())}
                        for label, point in zip(labels, points)
                    ]))
                for _, status, old in points:
                    self.assertEqual((status, old), (200, {"release": "old", "rows": [{"id": "example-order"}]}))
            finally:
                server.shutdown()
                worker.join()


    def upload(self, archive=None):
        raw = self.archive if archive is None else archive
        self.store.begin("op-1", self.binding)
        return self.store.append("op-1", 0, raw, sha(b""))

    def test_lost_reply_restart_and_replaying_same_segment(self):
        state = self.store.begin("op-1", self.binding)
        self.assertEqual(state["offset"], 0)
        first, second = self.archive[:23], self.archive[23:]
        initial = self.store.append("op-1", 0, first, sha(b""))
        # New writer instance, no cached knowledge of the first acknowledgement.
        store = CandidateStore(self.root)
        self.assertEqual(store.status("op-1"), initial)
        self.assertEqual(store.append("op-1", 0, first, sha(b"")), initial)
        with self.assertRaisesRegex(CandidateError, "^PREFIX_MISMATCH$"):
            store.append("op-1", 23, second, sha(b"wrong"))
        with self.assertRaisesRegex(CandidateError, "^RETRY_CONTENT_CHANGED$"):
            store.append("op-1", 0, b"x" * 23, sha(b""))
        self.assertEqual(store.status("op-1"), initial)
        complete = store.append("op-1", 23, second, sha(first))
        self.assertEqual((complete["offset"], complete["prefixSha256"]),
                         (len(self.archive), sha(self.archive)))

    def test_concurrent_same_candidate_reuses_operation_but_different_package_cannot_replace_it(self):
        def begin(i):
            return CandidateStore(self.root).begin(f"op-{i}", self.binding)
        with ThreadPoolExecutor(max_workers=6) as pool:
            receipts = list(pool.map(begin, range(12)))
        receipt = receipts[0]
        self.assertTrue(all(row == receipt for row in receipts))
        self.assertEqual(self.store.status(receipt["operation"]), receipt)
        different, *_ = example(payload=b"other frontend")
        with self.assertRaisesRegex(CandidateError, "^BUILD_ALREADY_BOUND$"):
            self.store.begin("op-different", different)
        self.assertEqual(self.store.status(receipt["operation"]), receipt)

    def test_corrupt_upload_never_becomes_a_candidate(self):
        self.upload(self.archive[:-1] + bytes([self.archive[-1] ^ 1]))
        with self.assertRaisesRegex(CandidateError, "^ARCHIVE_DIGEST_MISMATCH$"):
            self.store.finalize("op-1", self.manifest, self.index)
        self.assertEqual(self.store.status("op-1")["phase"], "REJECTED")
        self.assertFalse(list(self.root.glob("build-*/payload-*")))

    def test_bad_metadata_and_incomplete_upload_cannot_advance(self):
        self.store.begin("op-1", self.binding)
        with self.assertRaisesRegex(CandidateError, "^INCOMPLETE_ARCHIVE$"):
            self.store.finalize("op-1", self.manifest, self.index)
        self.upload()
        for manifest, index in ((b"{}", self.index), (self.manifest, b"{}")):
            with self.assertRaisesRegex(CandidateError, "^METADATA_DIGEST_MISMATCH$"):
                self.store.finalize("op-1", manifest, index)
        self.assertEqual(self.store.status("op-1")["phase"], "RECEIVING")
        self.assertEqual(self.store.finalize("op-1", self.manifest, self.index)["phase"],
                         "ARCHIVE_VERIFIED")

    def test_wrong_withdrawal_never_publishes_and_retry_is_stable(self):
        self.upload()
        self.store.finalize("op-1", self.manifest, self.index)
        def wrong(state):
            return Withdrawn(state["operation"], state["binding"], (1, 2), "different-directory")
        with self.assertRaisesRegex(CandidateError, "^WITHDRAWAL_NOT_VERIFIED$"):
            self.store.prepare("op-1", wrong)
        materialized = self.store.status("op-1")
        self.assertEqual(materialized["phase"], "MATERIALIZED")
        calls = []
        def right(state):
            calls.append(state["operation"])
            return Withdrawn(state["operation"], state["binding"],
                             tuple(state["directoryIdentity"]), "test-readback")
        ready = self.store.prepare("op-1", right)
        self.assertEqual(self.store.prepare("op-1", right), ready)
        self.assertEqual(calls, ["op-1"])
        self.assertEqual(self.store.status("op-1")["directoryIdentity"], materialized["directoryIdentity"])

    def test_failed_permission_readback_keeps_payload_and_can_retry(self):
        self.upload()
        self.store.finalize("op-1", self.manifest, self.index)
        def unavailable(_state):
            raise TimeoutError("test authority acknowledgement unavailable")
        with self.assertRaises(TimeoutError):
            self.store.prepare("op-1", unavailable)
        original = self.store.status("op-1")
        fresh = CandidateStore(self.root)
        after = fresh.prepare("op-1")
        self.assertEqual(after, original)
        self.assertEqual(after["phase"], "MATERIALIZED")

    def test_unknown_operations_and_nonprivate_root_do_not_write(self):
        with self.assertRaisesRegex(CandidateError, "^UNKNOWN_OPERATION$"):
            self.store.status("unknown")
        peer = self.root / "shared"
        peer.mkdir()
        peer.chmod(0o755)
        with self.assertRaisesRegex(CandidateError, "^ROOT_NOT_PRIVATE$"):
            CandidateStore(peer)
        self.assertEqual(list(peer.iterdir()), [])


    def test_interrupted_materialization_does_not_publish_and_resume_reuses_archive(self):
        self.upload()
        self.store.finalize("op-1", self.manifest, self.index)
        rename = os.rename
        def fail_payload(source, dest):
            if Path(source).name == "payload":
                raise OSError("test interrupted before publication")
            return rename(source, dest)
        with patch("ops.release.candidate.os.rename", side_effect=fail_payload):
            with self.assertRaises(OSError):
                self.store.prepare("op-1")
        self.assertEqual(self.store.status("op-1")["phase"], "ARCHIVE_VERIFIED")
        self.assertFalse(list(self.root.glob("build-*/payload-*")))
        self.assertEqual(CandidateStore(self.root).prepare("op-1")["phase"], "MATERIALIZED")

    def test_published_payload_is_verified_again_on_readback(self):
        self.upload()
        self.store.finalize("op-1", self.manifest, self.index)
        result = self.store.prepare("op-1")
        path = self.root / result["directory"] / "web/index.html"
        path.chmod(0o600)
        path.write_bytes(b"unintended edit")
        path.chmod(0o444)
        with self.assertRaisesRegex(CandidateError, "^PAYLOAD_CONTENT_CHANGED$"):
            CandidateStore(self.root).status("op-1")


if __name__ == "__main__":
    unittest.main()
