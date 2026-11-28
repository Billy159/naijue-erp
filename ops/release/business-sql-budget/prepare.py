#!/usr/bin/env python3
"""Offline transform of the exact release-bound application runtime JSON."""
import argparse
import hashlib
import json
import os
from pathlib import Path

PAIRS = {'apply': ((2000, 2500), (5000, 5500)), 'rollback': ((5000, 5500), (2000, 2500))}
KEYS = ('statementTimeoutMillis', 'queryTimeoutMillis')


def strict_object(items):
    out = {}
    for k, v in items:
        if k in out:
            raise ValueError('Duplicate JSON member')
        out[k] = v
    return out


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def render(raw, expected_digest, operation):
    if sha(raw) != expected_digest:
        raise ValueError('Input does not match controller-approved digest')
    runtime = json.loads(raw, object_pairs_hook=strict_object)
    pg = runtime.get('postgres') if isinstance(runtime, dict) else None
    if not isinstance(pg, dict):
        raise ValueError('Missing application postgres settings')
    old, new = PAIRS[operation]
    current = tuple(pg.get(key) for key in KEYS)
    if any(type(n) is not int for n in current) or current != old:
        raise ValueError('Unexpected application database deadline pair')
    pg.update(zip(KEYS, new))
    return (json.dumps(runtime, ensure_ascii=False, sort_keys=True,
                       separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('operation', choices=PAIRS)
    p.add_argument('--input', type=Path, required=True)
    p.add_argument('--approved-input-sha256', required=True)
    p.add_argument('--output', type=Path, required=True)
    cfg = p.parse_args()
    try:
        raw = cfg.input.read_bytes()
        output = render(raw, cfg.approved_input_sha256, cfg.operation)
        with os.fdopen(os.open(cfg.output, os.O_WRONLY | os.O_EXCL | os.O_CREAT, 0o600), 'wb') as fd:
            fd.write(output)
        print(json.dumps({'outputSha256': sha(output), **dict(zip(KEYS, PAIRS[cfg.operation][1]))}))
    except (ValueError, OSError) as exc:
        p.exit(1, 'Rejected runtime budget input or output: ' + type(exc).__name__ + '\n')


if __name__ == '__main__':
    main()
