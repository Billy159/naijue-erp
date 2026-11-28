"""T16/T48 window actions for the original protected host entry."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import runpy
import socket
import stat
import subprocess
import time


TIMERS = ('naijue-t16-monitor.timer', 'naijue-t48-entry-monitor.timer')
OPERATION_KEY = re.compile(r't45-r3-app21-(?:dot-query-public|release-workflow-public)-[0-9]{8}-[0-9]{2}')
RECOVERY_TIMEOUT_SECONDS = 35
TIMER_FIELDS = ('FragmentPath', 'DropInPaths', 'UnitFileState', 'ActiveState', 'SubState',
                'Unit', 'NextElapseUSecRealtime', 'NextElapseUSecMonotonic')
SERVICE_FIELDS = ('ActiveState', 'SubState', 'MainPID', 'InvocationID', 'Result', 'ExecMainStatus')


def require(condition, code):
    if not condition:
        raise ValueError(code)


def digest(raw):
    return sha256(raw).hexdigest()


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def read_owned(path):
    require(path.is_absolute() and path.resolve(strict=True) == path, 'DOT_WINDOW_FILE_PATH_CHANGED')
    def identity(row):
        return (row.st_dev, row.st_ino, row.st_size, row.st_ctime_ns, row.st_mtime_ns, row.st_mode, row.st_uid, row.st_nlink)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream:
        before = os.fstat(stream.fileno())
        raw = stream.read()
        after = os.fstat(stream.fileno())
    require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and not before.st_mode & 0o022
            and before.st_nlink == 1 and identity(before) == identity(after) == identity(path.lstat()),
            'DOT_WINDOW_FILE_CHANGED')
    return raw


def check_file(path, expected):
    raw = read_owned(path)
    require(digest(raw) == expected, 'DOT_WINDOW_FILE_CHANGED')
    return raw


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def create(path, raw):
    """Publish a complete file without replacing an existing path."""
    from tempfile import NamedTemporaryFile
    with NamedTemporaryFile(dir=path.parent) as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
        os.link(stream.name, path, follow_symlinks=False)
        sync_dir(path.parent)


def wall_ms():
    return time.time_ns() // 1_000_000


def utc(epoch_ms, fmt):
    return datetime.fromtimestamp(epoch_ms / 1000, timezone.utc).strftime(fmt)


class Systemd:
    def __init__(self, unit_root=Path('/run/systemd/system')):
        self.unit_root = unit_root

    def run(self, *args):
        return subprocess.check_output(args, stdin=subprocess.DEVNULL, timeout=12, text=True,
                                       env=dict(os.environ, TZ='UTC', LC_ALL='C'))

    def show(self, unit, fields):
        rows = self.run('/usr/bin/systemctl', 'show', unit, *('--property=' + k for k in fields))
        values = dict(line.split('=', 1) for line in rows.splitlines())
        require(set(values) == set(fields), 'DOT_WINDOW_SYSTEMD_PROPERTIES_MISSING')
        return values

    def jobs(self):
        return self.run('/usr/bin/systemctl', 'list-jobs', '--no-legend', '--plain', '--no-pager')

    def reload(self):
        self.run('/usr/bin/systemctl', 'daemon-reload')

    def monotonic_property(self, unit, interface, name):
        escaped = unit.replace('-', '_2d').replace('.', '_2e')
        out = self.run('/usr/bin/busctl', 'get-property', 'org.freedesktop.systemd1',
                       '/org/freedesktop/systemd1/unit/' + escaped, 'org.freedesktop.systemd1.' + interface, name)
        kind, number = out.split()
        require(kind == 't', 'DOT_WINDOW_WRONG_SYSTEMD_PROPERTY_TYPE')
        return int(number)

    def schedule(self, unit, expires, command):
        remaining = expires - wall_ms()
        require(remaining > 0, 'DOT_WINDOW_EXPIRED')
        when = utc(expires, '%Y-%m-%d %H:%M:%S UTC')
        self.run('/usr/bin/systemd-run', '--unit=' + unit, '--on-calendar=' + when,
                 '--on-active=' + str(remaining) + 'ms', '--timer-property=AccuracySec=1s',
                 '--timer-property=RandomizedDelaySec=0', '--property=User=root',
                 '--property=Type=oneshot', f'--property=TimeoutStartSec={RECOVERY_TIMEOUT_SECONDS}s',
                 '--property=Restart=on-failure', '--property=RestartSec=1s',
                 '--property=RestartPreventExitStatus=78', '--property=StartLimitIntervalSec=0', *command)


class Window:
    def __init__(self, plan_path, plan_pin, implementation_path, implementation_pin, systemd):
        self.path, self.pin, self.systemd = plan_path, plan_pin, systemd
        self.plan = json.loads(check_file(plan_path, plan_pin))
        plan = self.plan
        require(plan['format'] == 'T45_DOT_OBSERVER_WINDOW_V1' and set(plan['originalTimers']) == set(TIMERS)
                and OPERATION_KEY.fullmatch(plan['operationKey']),
                'DOT_WINDOW_OPERATION_DIFFERS')
        require(plan['implementationSha256'] == implementation_pin, 'DOT_WINDOW_IMPLEMENTATION_DIFFERS')
        check_file(implementation_path, implementation_pin)
        self.expires = plan['expiresAtEpochMs']
        deferred = plan['deferredTriggerEpochMs']
        require(type(self.expires) is int and self.expires % 1000 == 0 and
                type(deferred) is int and deferred % 1000 == 0
                and deferred - self.expires > (RECOVERY_TIMEOUT_SECONDS + 1) * 1000
                and type(plan['criticalQuietMs']) is int and plan['criticalQuietMs'] >= 50000
                and plan['startsAtEpochMs'] + plan['criticalQuietMs'] < self.expires < deferred <= plan['phaseExpiresAtEpochMs'],
                'DOT_WINDOW_SCOPE_TIMING_DIFFERS')
        self.systemd_time = utc(deferred, '%a %Y-%m-%d %H:%M:%S UTC')
        self.unit = 'naijue-dot-observers-restore-' + plan_pin[:16]
        self.dropin = 'zz-t45-dot-' + plan_pin[:16] + '.conf'
        self.bytes = ('[Timer]\nOnCalendar=\nOnCalendar=' + utc(deferred, '%Y-%m-%d %H:%M:%S UTC')
                      + '\nPersistent=no\n').encode()
        self.restore_command = ['/usr/bin/python3', '-I', '-S', str(implementation_path), 'restore',
                                str(plan_path), plan_pin, implementation_pin]
        # Production inputs are published by the original protected entry, in one root-owned directory.
        self.baseline_path = plan_path.with_name(plan_path.name + '.armed')
        self.restored_path = plan_path.with_name(plan_path.name + '.restored')

    def dropin_path(self, timer):
        return self.systemd.unit_root / (timer + '.d') / self.dropin

    def report_file(self, path):
        return json.loads(read_owned(path))

    def rows(self, deferred, *, recovering=False):
        rows = {}
        for timer in TIMERS:
            service = timer.removesuffix('.timer') + '.service'
            baseline = self.plan['originalTimers'][timer]
            status = self.systemd.show(timer, TIMER_FIELDS)
            origin = baseline['fragmentPath']
            require(status['FragmentPath'] == origin and status['Unit'] == service
                    and status['UnitFileState'] == baseline['unitFileState'] == 'enabled',
                    'DOT_WINDOW_ORIGINAL_TIMER_CHANGED')
            check_file(Path(origin), baseline['fragmentSha256'])
            expected = list(baseline['dropInPaths'])
            if deferred:
                override = self.dropin_path(timer)
                check_file(override, digest(self.bytes))
                expected.append(str(override))
                require(status['NextElapseUSecRealtime'] == self.systemd_time
                        and status['NextElapseUSecMonotonic'] in ('0', ''), 'DOT_WINDOW_NOT_EFFECTIVE')
            elif not (recovering and status['SubState'] == 'running'):
                require(status['NextElapseUSecRealtime'] not in ('', '0', 'n/a')
                        or status['NextElapseUSecMonotonic'] not in ('', '0', 'n/a'), 'DOT_WINDOW_TIMER_UNSCHEDULED')
            require(status['DropInPaths'].split() == expected, 'DOT_WINDOW_TIMER_DROPINS_CHANGED')
            allowed = ('waiting', 'running') if recovering else ('waiting',)
            require(status['ActiveState'] == 'active' and status['SubState'] in allowed,
                    'DOT_WINDOW_TIMER_STATE_CHANGED')
            for path, pin in baseline['dropInPaths'].items():
                check_file(Path(path), pin)
            rows[timer] = self.systemd.show(service, SERVICE_FIELDS)
        return rows

    def verify_recovery_timer(self):
        unit = self.unit + '.timer'
        timer = self.systemd.show(unit, ('ActiveState', 'SubState', 'Unit', 'NextElapseUSecRealtime', 'Transient'))
        require(timer == {'ActiveState': 'active', 'SubState': 'waiting', 'Unit': self.unit + '.service',
                          'NextElapseUSecRealtime': utc(self.expires, '%a %Y-%m-%d %H:%M:%S UTC'),
                          'Transient': 'yes'}, 'DOT_WINDOW_RECOVERY_NOT_SCHEDULED')
        entry = self.systemd.show(self.unit + '.service', ('ExecStart', 'Type', 'LoadState', 'User', 'Transient',
                                                            'Restart', 'StartLimitIntervalUSec'))
        command = 'argv[]=' + ' '.join(self.restore_command) + ' ;'
        require(entry['Type'] == 'oneshot' and entry['LoadState'] == 'loaded' and entry['User'] in ('root', '0')
                and entry['Transient'] == 'yes'
                and entry['Restart'] == 'on-failure' and entry['StartLimitIntervalUSec'] in ('0', '0us')
                and entry['ExecStart'].count(command) == 1, 'DOT_WINDOW_RECOVERY_COMMAND_CHANGED')
        trigger = self.systemd.monotonic_property(unit, 'Timer', 'NextElapseUSecMonotonic')
        require(trigger - time.monotonic_ns() // 1000 > self.plan['criticalQuietMs'] * 1000,
                'DOT_WINDOW_MONOTONIC_RECOVERY_TOO_CLOSE')
        return trigger

    def active(self, rows):
        return any((row['ActiveState'], row['SubState'], row['MainPID']) != ('inactive', 'dead', '0')
                   for row in rows.values()) or any('naijue-' in row for row in self.systemd.jobs().splitlines())

    def remaining(self):
        require(self.plan['startsAtEpochMs'] <= wall_ms() and
                self.expires - wall_ms() > self.plan['criticalQuietMs'], 'DOT_WINDOW_INSUFFICIENT_REMAINING_TIME')

    def open(self, lock):
        # Wait outside the original execution lock so the current monitor run can finish.
        while True:
            self.remaining()
            if not self.active(self.rows(False, recovering=True)):
                break
            time.sleep(.25)
        with lock(True):
            self.remaining()
            require(not any(os.path.lexists(path) for path in (self.baseline_path, self.restored_path))
                    and not any(os.path.lexists(self.dropin_path(timer)) for timer in TIMERS),
                    'DOT_WINDOW_ALREADY_USED')
            previous = self.rows(False)
            require(not self.active(previous), 'DOT_WINDOW_MONITOR_OR_OTHER_JOB_RUNNING')
            self.systemd.schedule(self.unit, self.expires, self.restore_command)
            self.verify_recovery_timer()
            self.remaining()
            require(not self.active(self.rows(False)), 'DOT_WINDOW_MONITOR_STARTED_BEFORE_APPLY')
            create(self.baseline_path, encoded(dict(windowSha256=self.pin, expiresAtEpochMs=self.expires,
                                                  before={timer: row['InvocationID'] for timer, row in previous.items()})))
            try:
                for timer in TIMERS:
                    path = self.dropin_path(timer)
                    path.parent.mkdir(mode=0o755, exist_ok=True)
                    require(path.parent.resolve(strict=True) == path.parent
                            and path.parent.stat().st_uid == os.getuid()
                            and not path.parent.stat().st_mode & 0o022, 'DOT_WINDOW_DROPIN_PARENT_CHANGED')
                    create(path, self.bytes)
                self.systemd.reload()
                self.check_active()
            except Exception:
                self.restore()
                raise
        return dict(windowSha256=self.pin, recoveryTimer=self.unit + '.timer', expiresAtEpochMs=self.expires)

    def check_active(self):
        self.remaining()
        require(self.report_file(self.baseline_path)['windowSha256'] == self.pin
                and not os.path.lexists(self.restored_path), 'DOT_WINDOW_NOT_ACTIVE')
        trigger = self.verify_recovery_timer()
        require(not self.active(self.rows(True)), 'DOT_WINDOW_MONITOR_OR_OTHER_JOB_RUNNING')
        self.remaining()
        require(trigger - time.monotonic_ns() // 1000 > self.plan['criticalQuietMs'] * 1000,
                'DOT_WINDOW_MONOTONIC_RECOVERY_TOO_CLOSE')

    def restore(self):
        if not os.path.lexists(self.baseline_path):
            require(not any(os.path.lexists(self.dropin_path(timer)) for timer in TIMERS),
                    'DOT_WINDOW_OVERLAY_WITHOUT_OWN_RECEIPT')
            return dict(windowSha256=self.pin, applied=False)
        require(self.report_file(self.baseline_path)['windowSha256'] == self.pin, 'DOT_WINDOW_RECEIPT_DIFFERS')
        if os.path.lexists(self.restored_path):
            return self.report_file(self.restored_path)
        conflict = False
        for timer in TIMERS:
            path = self.dropin_path(timer)
            if not os.path.lexists(path):
                continue
            try:
                check_file(path, digest(self.bytes))
            except (OSError, ValueError):
                conflict = True
                continue
            path.unlink()
            sync_dir(path.parent)
        self.systemd.reload()
        require(not conflict, 'DOT_WINDOW_FOREIGN_OVERLAY_PRESERVED')
        self.rows(False, recovering=True)
        restored = dict(windowSha256=self.pin, applied=True, baselineRestored=True,
                        restoredAtMonotonicUs=time.monotonic_ns() // 1000)
        create(self.restored_path, encoded(restored))
        return restored

    def verify_recovered(self):
        original = self.report_file(self.baseline_path)
        restored = self.report_file(self.restored_path)
        require(original['windowSha256'] == restored['windowSha256'] == self.pin, 'DOT_WINDOW_RECEIPT_DIFFERS')
        rows = self.rows(False)
        checked = {}
        for timer, row in rows.items():
            service = timer.removesuffix('.timer') + '.service'
            triggered = self.systemd.monotonic_property(timer, 'Timer', 'LastTriggerUSecMonotonic')
            started = self.systemd.monotonic_property(service, 'Service', 'ExecMainStartTimestampMonotonic')
            completed = self.systemd.monotonic_property(service, 'Service', 'ExecMainExitTimestampMonotonic')
            require(restored['restoredAtMonotonicUs'] < triggered <= started <= completed
                    and (row['InvocationID'] in ('', '0'*32) or row['InvocationID'] != original['before'][timer])
                    and (row['ActiveState'], row['SubState'], row['MainPID'], row['Result'], row['ExecMainStatus'])
                    == ('inactive', 'dead', '0', 'success', '0')
                    and self.systemd.show(service, SERVICE_FIELDS) == row,
                    'DOT_WINDOW_NEW_SUCCESSFUL_TIMER_RUN_NOT_VERIFIED')
            checked[timer] = dict(invocationId=row['InvocationID'], triggeredAtMonotonicUs=triggered,
                                  completedAtMonotonicUs=completed)
        return dict(windowSha256=self.pin, baselineRestored=True, runs=checked)


@contextmanager
def original_lock(plan, check_head, wait=False):
    require(os.geteuid() == 0 and socket.gethostname() == 'naijue-server'
            and Path('/proc/sys/kernel/random/boot_id').read_text().strip() == plan['bootId'],
            'DOT_WINDOW_SERVER_BOOT_CHANGED')
    registrar = Path(plan['registrarPath'])
    check_file(registrar, plan['registrarSha256'])
    original = runpy.run_path(str(registrar))
    with os.fdopen(os.open(original['LOCK'], os.O_RDONLY | os.O_NOFOLLOW), 'rb') as lock:
        require(original['identity'](os.fstat(lock.fileno())) == original['LOCK_ID'], 'DOT_WINDOW_ORIGINAL_LOCK_CHANGED')
        # systemd bounds the independent restore service while it waits for the original lock.
        fcntl.flock(lock, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        if check_head:
            head = original['read'](original['P'] / 'admin_exec.py')[0]
            require(digest(head) == plan['dispatcherSha256']
                    and original['exact_registry_names'](head)[-1] == plan['operationKey'], 'DOT_WINDOW_ORIGINAL_HEAD_CHANGED')
        yield


def checked_start(window, operation, dispatcher, request, phase_starts, phase_expires):
    plan = window.plan
    require((operation, dispatcher, request) == (plan['operationKey'], plan['dispatcherSha256'], plan['requestSha256']),
            'DOT_WINDOW_START_BINDING_CHANGED')
    require(phase_starts <= plan['startsAtEpochMs'] and phase_expires == plan['phaseExpiresAtEpochMs'],
            'DOT_WINDOW_START_PHASE_TIMING_CHANGED')
    with original_lock(plan, True):
        window.check_active()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('action', choices=('open', 'restore', 'verify-recovered'))
    cli.add_argument('plan', type=Path)
    cli.add_argument('plan_sha256')
    cli.add_argument('implementation_sha256')
    args = cli.parse_args()
    try:
        window = Window(args.plan, args.plan_sha256, Path(__file__).resolve(), args.implementation_sha256, Systemd())
        if args.action == 'open':
            value = window.open(lambda head: original_lock(window.plan, head))
        else:
            with original_lock(window.plan, False, wait=args.action == 'restore'):
                value = window.restore() if args.action == 'restore' else window.verify_recovered()
    except (KeyError, TypeError, ValueError) as error:
        if args.action != 'restore':
            raise
        code = str(error)
        cli.exit(78, (code if re.fullmatch(r'DOT_WINDOW_[A-Z_]+', code) else type(error).__name__) + '\n')
    print(json.dumps(value, sort_keys=True))


if __name__ == '__main__':
    main()
