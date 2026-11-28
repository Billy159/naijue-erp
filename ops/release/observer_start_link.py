"""Extend the existing START program with the signed observer window check."""

from pathlib import PurePosixPath
import re


def render(original, implementation, implementation_pin, plan, plan_pin, index, issued, stage, control, deadline):
    for name in (implementation, plan):
        if (not PurePosixPath(name).is_absolute() or str(PurePosixPath(name)) != name
                or '..' in PurePosixPath(name).parts or not re.fullmatch(r'[/A-Za-z0-9_.-]+', name)):
            raise ValueError('DOT_WINDOW_CANONICAL_HOST_PATH_REQUIRED')
    if not all(re.fullmatch('[a-f0-9]{64}', value) for value in (implementation_pin, plan_pin)):
        raise ValueError('DOT_WINDOW_SHA_REQUIRED')
    original_source = original.render(index, issued, stage, control, deadline)
    anchor = "assert time.time_ns()//1_000_000<PROOF['workDeadline']"
    if original_source.count(anchor) != 1:
        raise ValueError('DOT_WINDOW_ORIGINAL_START_ANCHOR_CHANGED')
    operation = index['jobs']['verify']
    dispatcher = issued['dispatcherSha256']
    request = control['requestSha256']
    link = f"""
from types import ModuleType
dot_impl=Path({implementation!r})
assert dot_impl.resolve(strict=True)==dot_impl
dot_raw=dot_impl.read_bytes()
assert hashlib.sha256(dot_raw).hexdigest()=={implementation_pin!r}
dot=ModuleType('dot_observer_window')
exec(compile(dot_raw,str(dot_impl),'exec'),dot.__dict__)
dot_window=dot.Window(Path({plan!r}),{plan_pin!r},dot_impl,{implementation_pin!r},dot.Systemd())
dot.checked_start(dot_window,{operation!r},{dispatcher!r},{request!r},{control['startsAt']!r},{control['expiresAt']!r})
"""
    source = original_source.replace(anchor, link + anchor, 1)
    compile(source, 'original_start_with_bound_dot_window', 'exec')
    return source
