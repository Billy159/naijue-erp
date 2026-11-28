"""Local candidate receipt and materialization. Never starts or switches services.

Server integration must supply trusted digests, a dedicated private candidate
root and an independent policy readback adapter. The local CLI has no such
adapter and cannot publish CANDIDATE_READY.
"""
import argparse
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import tarfile
import tempfile

CHUNK = 1024 * 1024
MAX_ARCHIVE = 128 * CHUNK
MAX_EXPANDED = 512 * CHUNK
MAX_METADATA = 4 * CHUNK
MAX_MEMBERS = 16000
MANIFEST = "release-manifest.json"
EMPTY_SHA = hashlib.sha256(b"").hexdigest()
TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
SHA = re.compile(r"[0-9a-f]{64}")


class CandidateError(ValueError):
    """The request could not advance the candidate."""


def need(condition, code):
    if not condition:
        raise CandidateError(code)


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(stream, size=None):
    result = hashlib.sha256()
    remaining = size
    while remaining is None or remaining:
        data = stream.read(CHUNK if remaining is None else min(CHUNK, remaining))
        if not data:
            break
        result.update(data)
        if remaining is not None:
            remaining -= len(data)
    need(remaining in (None, 0), "SHORT_FILE")
    return result.hexdigest()


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        temp = Path(temporary.name)
        try:
            temporary.write(data)
            temporary.flush()
            os.fsync(temporary.fileno())
            os.replace(temp, path)
            sync_directory(path.parent)
        finally:
            temp.unlink(missing_ok=True)


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def canonical(name):
    path = PurePosixPath(name)
    need(bool(path.parts) and not path.is_absolute() and ".." not in path.parts
         and path.as_posix() == name and "\\" not in name
         and not any(ord(char) < 32 or ord(char) == 127 for char in name)
         and len(name.encode()) <= 512 and len(path.parts) <= 24, "INVALID_MEMBER_PATH")
    return path


def read_json(data):
    def pairs(values):
        obj = {}
        for key, value in values:
            need(key not in obj, "DUPLICATE_JSON_KEY")
            obj[key] = value
        return obj

    try:
        return json.loads(data, object_pairs_hook=pairs)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise CandidateError("INVALID_JSON") from error


@dataclass(frozen=True)
class Binding:
    build_id: str
    archive_bytes: int
    archive_sha256: str
    manifest_sha256: str
    index_sha256: str

    def __post_init__(self):
        need(isinstance(self.build_id, str) and TOKEN.fullmatch(self.build_id), "INVALID_BUILD_ID")
        need(type(self.archive_bytes) is int and 0 < self.archive_bytes <= MAX_ARCHIVE,
             "INVALID_ARCHIVE_LENGTH")
        for value in (self.archive_sha256, self.manifest_sha256, self.index_sha256):
            need(isinstance(value, str) and SHA.fullmatch(value), "INVALID_SHA256")


@dataclass(frozen=True)
class Withdrawn:
    operation: str
    binding: dict
    directory_identity: tuple
    proof: str


def member_plan(raw, binding):
    manifest = read_json(raw)
    need(isinstance(manifest, dict) and manifest.get("format") == "naijue-release-v1"
         and manifest.get("buildId") == binding["build_id"], "MANIFEST_BUILD_MISMATCH")
    rows = manifest.get("members")
    need(isinstance(rows, list) and 0 < len(rows) < MAX_MEMBERS, "INVALID_MEMBER_COUNT")
    files = {MANIFEST: (len(raw), sha(raw))}
    total = len(raw)
    for row in rows:
        need(isinstance(row, dict) and isinstance(row.get("path"), str), "INVALID_MEMBER_ROW")
        name = row["path"]
        canonical(name)
        size, checksum = row.get("bytes"), row.get("sha256")
        need(name not in files and type(size) is int and 0 <= size <= MAX_EXPANDED
             and isinstance(checksum, str) and SHA.fullmatch(checksum), "INVALID_MEMBER_ROW")
        files[name] = (size, checksum)
        total += size
        need(total <= MAX_EXPANDED, "EXPANSION_LIMIT")
    dirs = {p.as_posix() for name in files for p in PurePosixPath(name).parents
            if p != PurePosixPath(".")}
    need(not dirs.intersection(files), "FILE_DIRECTORY_COLLISION")
    return files, dirs


def verify_directory(directory, files, dirs):
    need(directory.is_dir() and not directory.is_symlink(), "INVALID_PAYLOAD_DIRECTORY")
    found = set()
    for path in directory.rglob("*"):
        name = path.relative_to(directory).as_posix()
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
            need(name in dirs, "UNEXPECTED_PAYLOAD_DIRECTORY")
            continue
        need(name in files and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
             and stat.S_IMODE(info.st_mode) == 0o444, "INVALID_PAYLOAD_MEMBER")
        size, checksum = files[name]
        with path.open("rb") as stream:
            need(info.st_size == size and digest(stream) == checksum, "PAYLOAD_CONTENT_CHANGED")
        found.add(name)
    need(found == files.keys(), "INCOMPLETE_PAYLOAD")
    info = directory.stat()
    return [info.st_dev, info.st_ino]


def unpack(archive, target, files, dirs):
    found = set()
    try:
        with tarfile.open(archive, mode="r|gz") as tar:
            for member in tar:
                name = member.name[2:] if member.name.startswith("./") else member.name
                if name == ".":
                    need(member.isdir() and member.size == 0 and name not in found,
                         "INVALID_ARCHIVE_ROOT")
                    found.add(name)
                    continue
                path = canonical(name)
                need(name not in found and len(found) < MAX_MEMBERS, "DUPLICATE_OR_EXCESS_MEMBER")
                found.add(name)
                if member.isdir():
                    need(name in dirs and member.size == 0, "UNEXPECTED_ARCHIVE_DIRECTORY")
                    continue
                need(member.isreg() and not member.issparse() and name in files, "UNEXPECTED_ARCHIVE_FILE")
                size, checksum = files[name]
                need(member.size == size, "ARCHIVE_MEMBER_LENGTH")
                target_file = target / path
                target_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                with tar.extractfile(member) as stream, target_file.open("xb") as output:
                    result = hashlib.sha256()
                    remaining = size
                    while remaining:
                        block = stream.read(min(CHUNK, remaining))
                        need(block, "SHORT_ARCHIVE_MEMBER")
                        output.write(block)
                        result.update(block)
                        remaining -= len(block)
                    need(result.hexdigest() == checksum, "ARCHIVE_MEMBER_SHA256")
                    output.flush()
                    os.fchmod(output.fileno(), 0o444)
                    os.fsync(output.fileno())
    except (tarfile.TarError, EOFError) as error:
        raise CandidateError("INVALID_ARCHIVE") from error
    need(files.keys() <= found, "MISSING_ARCHIVE_MEMBER")
    for directory in sorted(dirs, key=lambda name: name.count("/"), reverse=True):
        sync_directory(target / directory)
    sync_directory(target)


class CandidateStore:
    """Serialized candidate writer for one dedicated local filesystem.

    This module is not an authorization server. The caller owns the trust
    boundary and must exclude untrusted/alternate writers from the root.
    """

    def __init__(self, root):
        root = Path(root)
        resolved = root.resolve(strict=True)
        info = root.lstat()
        need(root.absolute() == resolved and stat.S_ISDIR(info.st_mode)
             and info.st_uid == os.geteuid() and not info.st_mode & 0o077, "ROOT_NOT_PRIVATE")
        self.root = resolved

    @contextmanager
    def locked(self):
        fd = os.open(self.root / "candidate.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "rb") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            yield

    def _operation(self, operation):
        need(isinstance(operation, str) and TOKEN.fullmatch(operation), "INVALID_OPERATION")
        return self.root / ("op-" + operation + ".json")

    def _load(self, operation):
        op = self._operation(operation)
        need(op.is_file(), "UNKNOWN_OPERATION")
        build = self.root / ("build-" + op.read_text())
        state = read_json((build / "state.json").read_bytes())
        need(state["operation"] == operation, "OPERATION_STATE_CHANGED")
        return build, state

    @staticmethod
    def _save(build, state):
        write_atomic(build / "state.json", encode(state))
        return state

    def begin(self, operation, binding):
        with self.locked():
            op = self._operation(operation)
            pinned = asdict(binding)
            if op.exists():
                build, state = self._load(operation)
                need(state["binding"] == pinned, "OPERATION_ALREADY_BOUND")
                return self._readback(build, state)
            build = self.root / ("build-" + binding.build_id)
            if build.exists() and (build / "state.json").exists():
                state = read_json((build / "state.json").read_bytes())
                need(state["binding"] == pinned, "BUILD_ALREADY_BOUND")
                # Parallel requests recover the one canonical operation.
                need(state["operation"] == operation
                     or self._operation(state["operation"]).is_file(), "ORIGINAL_OPERATION_REQUIRED")
                if state["operation"] == operation:
                    write_atomic(op, binding.build_id.encode())
                return self._readback(build, state)
            build.mkdir(mode=0o700, exist_ok=True)
            sync_directory(self.root)
            state = self._save(build, {"operation": operation, "binding": pinned,
                                       "phase": "RECEIVING", "offset": 0, "prefixSha256": EMPTY_SHA})
            write_atomic(op, binding.build_id.encode())
            return state

    def status(self, operation):
        with self.locked():
            build, state = self._load(operation)
            return self._readback(build, state)

    def append(self, operation, offset, data, prefix):
        need(type(offset) is int and offset >= 0 and 0 < len(data) <= CHUNK
             and isinstance(prefix, str) and SHA.fullmatch(prefix),
             "INVALID_SEGMENT")
        with self.locked():
            build, state = self._load(operation)
            confirmed = state["offset"]
            need(state["phase"] != "REJECTED", "CANDIDATE_REJECTED")
            need(offset <= confirmed and offset + len(data) <= state["binding"]["archive_bytes"],
                 "INVALID_SEGMENT_RANGE")
            need(offset == confirmed or offset + len(data) <= confirmed, "INVALID_SEGMENT_RANGE")
            archive = build / "archive.bin"
            fd = os.open(archive, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "r+b") as stream:
                need(digest(stream, confirmed) == state["prefixSha256"], "STORED_PREFIX_CHANGED")
                stream.seek(0)
                need(digest(stream, offset) == prefix, "PREFIX_MISMATCH")
                if offset < confirmed:
                    need(stream.read(len(data)) == data, "RETRY_CONTENT_CHANGED")
                    return self._readback(build, state)
                need(state["phase"] == "RECEIVING", "UPLOAD_CLOSED")
                stream.truncate(confirmed)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
                stream.seek(0)
                state.update(offset=offset + len(data), prefixSha256=digest(stream))
            return self._save(build, state)

    def finalize(self, operation, manifest, index):
        need(0 < len(manifest) <= MAX_METADATA and 0 < len(index) <= MAX_METADATA,
             "METADATA_LIMIT")
        with self.locked():
            build, state = self._load(operation)
            binding = state["binding"]
            need(state["phase"] != "REJECTED", "CANDIDATE_REJECTED")
            need(state["offset"] == binding["archive_bytes"], "INCOMPLETE_ARCHIVE")
            need(sha(manifest) == binding["manifest_sha256"] and sha(index) == binding["index_sha256"],
                 "METADATA_DIGEST_MISMATCH")
            if state["phase"] != "RECEIVING":
                return self._readback(build, state)
            member_plan(manifest, binding)
            archive = build / "archive.bin"
            with archive.open("rb") as stream:
                archive_ok = (archive.stat().st_size == binding["archive_bytes"]
                              and digest(stream) == binding["archive_sha256"])
            if not archive_ok:
                self._save(build, dict(state, phase="REJECTED", reason="ARCHIVE_DIGEST_MISMATCH"))
                raise CandidateError("ARCHIVE_DIGEST_MISMATCH")
            write_atomic(build / MANIFEST, manifest)
            write_atomic(build / "deployment-index.json", index)
            return self._save(build, dict(state, phase="ARCHIVE_VERIFIED"))

    def _saved_plan(self, build, binding):
        raw = (build / MANIFEST).read_bytes()
        index = (build / "deployment-index.json").read_bytes()
        need(sha(raw) == binding["manifest_sha256"] and sha(index) == binding["index_sha256"],
             "STORED_METADATA_CHANGED")
        return member_plan(raw, binding)

    def _readback(self, build, state):
        if state["phase"] in ("MATERIALIZED", "CANDIDATE_READY"):
            self._check_published(build, state)
        return state

    def _check_published(self, build, state):
        files, dirs = self._saved_plan(build, state["binding"])
        target = build / ("payload-" + state["binding"]["archive_sha256"])
        need(state.get("directory") == target.relative_to(self.root).as_posix()
             and verify_directory(target, files, dirs) == state.get("directoryIdentity"),
             "PUBLISHED_IDENTITY_CHANGED")

    def prepare(self, operation, authority=None):
        """Stage payload; only trusted, independently read back revocation advances it."""
        with self.locked():
            build, state = self._load(operation)
            binding = state["binding"]
            need(state["phase"] in ("ARCHIVE_VERIFIED", "MATERIALIZED", "CANDIDATE_READY"),
                 "ARCHIVE_NOT_VERIFIED")
            if state["phase"] == "ARCHIVE_VERIFIED":
                files, dirs = self._saved_plan(build, binding)
                target = build / ("payload-" + binding["archive_sha256"])
                if not target.exists():
                    archive = build / "archive.bin"
                    with archive.open("rb") as stream:
                        need(archive.stat().st_size == binding["archive_bytes"]
                             and digest(stream) == binding["archive_sha256"], "STORED_ARCHIVE_CHANGED")
                    try:
                        with tempfile.TemporaryDirectory(prefix="stage-", dir=build) as scratch:
                            draft = Path(scratch) / "payload"
                            draft.mkdir(mode=0o700)
                            unpack(archive, draft, files, dirs)
                            verify_directory(draft, files, dirs)
                            os.rename(draft, target)
                            sync_directory(build)
                    except CandidateError as error:
                        self._save(build, dict(state, phase="REJECTED", reason=str(error)))
                        raise
                identity = verify_directory(target, files, dirs)
                state = self._save(build, dict(state, phase="MATERIALIZED",
                                               directory=target.relative_to(self.root).as_posix(),
                                               directoryIdentity=identity, materializedAt=timestamp()))
            self._check_published(build, state)
            if state["phase"] == "CANDIDATE_READY" or authority is None:
                return state
            proof = authority(read_json(encode(state)))
            need(isinstance(proof, Withdrawn) and proof.operation == operation
                 and proof.binding == binding
                 and proof.directory_identity == tuple(state["directoryIdentity"])
                 and isinstance(proof.proof, str)
                 and 0 < len(proof.proof) <= 256, "WITHDRAWAL_NOT_VERIFIED")
            self._check_published(build, state)
            return self._save(build, dict(state, phase="CANDIDATE_READY",
                                           withdrawalProof=proof.proof, readyAt=timestamp()))


def main():
    parser = argparse.ArgumentParser(description="Offline local candidate inspection (no authority or activation).")
    parser.add_argument("action", choices=("init-local", "prepare", "status"))
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--operation")
    for name in ("archive", "manifest", "index"):
        parser.add_argument("--" + name, type=Path)
    args = parser.parse_args()
    try:
        store = CandidateStore(args.root)
        marker = store.root / "local-rehearsal.json"
        if args.action == "init-local":
            need(not any(store.root.iterdir()), "LOCAL_ROOT_NOT_EMPTY")
            write_atomic(marker, b'{"localRehearsal":true}\n')
            return
        need(marker.is_file() and not marker.is_symlink()
             and marker.read_bytes() == b'{"localRehearsal":true}\n', "LOCAL_ROOT_NOT_INITIALIZED")
        need(args.operation, "OPERATION_REQUIRED")
        if args.action == "status":
            state = store.status(args.operation)
        else:
            need(all((args.archive, args.manifest, args.index)), "ARCHIVE_MANIFEST_INDEX_REQUIRED")
            manifest, index = args.manifest.read_bytes(), args.index.read_bytes()
            with args.archive.open("rb") as archive:
                pinned = Binding(read_json(manifest)["buildId"], args.archive.stat().st_size,
                                 digest(archive), sha(manifest), sha(index))
                state = store.begin(args.operation, pinned)
                operation = state["operation"]
                if state["phase"] == "RECEIVING":
                    archive.seek(state["offset"])
                    while data := archive.read(CHUNK):
                        state = store.append(operation, state["offset"], data, state["prefixSha256"])
                    store.finalize(operation, manifest, index)
            state = store.prepare(operation)
        print(json.dumps(state, sort_keys=True))
    except (CandidateError, OSError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
