"""Attach the reviewed two-timer window to the exact original public START."""

from hashlib import sha256
from pathlib import Path, PurePosixPath
import re

from . import observer_start_link
from .observer_window import OPERATION_KEY, TIMERS, encoded


IMPLEMENTATION = Path(__file__).with_name('observer_window.py')


def binding(index, issue, stage, control, phase):
    assert (control['startsAt'], control['expiresAt']) == (phase['startsAt'], phase['expiresAt'])
    signed = phase['observerWindow']
    assert set(signed) == {'implementationSha256', 'bootId', 'originalTimers', 'startsAtEpochMs',
                           'expiresAtEpochMs', 'deferredTriggerEpochMs', 'criticalQuietMs'}
    assert re.fullmatch(r'[0-9a-f]{64}', signed['implementationSha256'])
    assert OPERATION_KEY.fullmatch(index['jobs']['verify'])
    assert set(signed['originalTimers']) == set(TIMERS)
    assert signed['startsAtEpochMs'] >= phase['startsAt'] and signed['criticalQuietMs'] >= 150000
    assert signed['expiresAtEpochMs'] > signed['startsAtEpochMs'] + signed['criticalQuietMs']
    assert signed['deferredTriggerEpochMs'] <= phase['expiresAt']
    path = PurePosixPath(stage)
    assert path.is_absolute() and str(path) == stage and '..' not in path.parts
    home = path.with_name(path.name + '-observer-window')
    program = home / 'observer_window.py'
    plan = home / 'window.json'
    value = dict(signed, format='T45_DOT_OBSERVER_WINDOW_V1', operationKey=index['jobs']['verify'],
                 dispatcherSha256=issue['dispatcherSha256'], requestSha256=control['requestSha256'],
                 phaseExpiresAtEpochMs=phase['expiresAt'], registrarPath=str(path / 'register_cas.py'),
                 registrarSha256=index['rootFiles']['register_cas.py']['sha256'])
    payload = encoded(value)
    return program, plan, payload, sha256(payload).hexdigest()


def render(original, index, issue, stage, control, deadline, phase):
    program, plan, payload, pin = binding(index, issue, stage, control, phase)
    implementation = IMPLEMENTATION.read_bytes()
    implementation_pin = phase['observerWindow']['implementationSha256']
    assert sha256(implementation).hexdigest() == implementation_pin
    start = observer_start_link.render(original, str(program), implementation_pin, str(plan), pin,
                                       index, issue, stage, control, deadline)
    constants = dict(implementation=str(program), plan=str(plan), implementationBytes=implementation,
                     implementationSha256=implementation_pin, planBytes=payload, planSha256=pin,
                     until=deadline, stage=stage)
    command = 'DOT=' + repr(constants) + '\n' + r'''
import hashlib,sys,time
from pathlib import Path
from types import ModuleType

path=Path(DOT['implementation'])
plan=Path(DOT['plan'])
stage=Path(DOT['stage'])
assert stage.resolve(strict=True)==stage and stage.is_dir() and path.parent.parent==stage.parent
assert hashlib.sha256(DOT['implementationBytes']).hexdigest()==DOT['implementationSha256']
assert hashlib.sha256(DOT['planBytes']).hexdigest()==DOT['planSha256']
assert time.time_ns()//1_000_000<DOT['until']
module=ModuleType('dot_observer_window')
exec(compile(DOT['implementationBytes'],str(path),'exec'),module.__dict__)
import json
locked_plan=json.loads(DOT['planBytes'])
with module.original_lock(locked_plan,True):
    path.parent.mkdir(mode=0o700)
    module.create(path,DOT['implementationBytes'])
    module.create(plan,DOT['planBytes'])
    module.sync_dir(path.parent.parent)
window=module.Window(plan,DOT['planSha256'],path,DOT['implementationSha256'],module.Systemd())
opened=window.open(lambda check_head:module.original_lock(window.plan,check_head))
assert opened['windowSha256']==DOT['planSha256']
sys.stderr.write('ORIGINAL_DOT_WINDOW_ARMED '+DOT['planSha256']+'\n')
sys.stderr.flush()
'''
    command += start
    compile(command, 'original_dot_start_with_independent_restoration', 'exec')
    return command


def close_command(program, plan, pin, implementation_pin, mode):
    assert mode in ('restore', 'verify-recovered')
    assert all(re.fullmatch(r'[0-9a-f]{64}', value) for value in (pin, implementation_pin))
    args = ['/usr/bin/python3', '-I', '-S', str(program), mode, str(plan), pin, implementation_pin]
    return 'import subprocess\n' + 'subprocess.run(' + repr(args) + ', check=True, timeout=70)\n'
