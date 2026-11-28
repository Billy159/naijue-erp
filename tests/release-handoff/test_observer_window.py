"""Exercise the actual window actions on local files with a systemd stand-in."""

from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import select
import tempfile
import unittest
from unittest.mock import patch

from ops.release import observer_public_carrier as carrier, observer_start_link as start_link, observer_window as work


class LocalSystemd:
    def __init__(self, root, before, now, monotonic):
        self.unit_root = root / 'systemd'
        self.unit_root.mkdir()
        self.state_path = root / 'systemd-state.json'
        self.before = before
        self.now, self.monotonic = now, monotonic
        self.write(dict(scheduled=None, loaded={}, events=[], runs={}))

    def read(self):
        return json.loads(self.state_path.read_bytes())

    def write(self, value):
        self.state_path.write_bytes(work.encoded(value))

    def schedule(self, unit, expires, command):
        state = self.read()
        state['scheduled'] = dict(unit=unit, expires=expires, command=command)
        state['events'].append('scheduled')
        self.write(state)

    def reload(self):
        state = self.read()
        for timer in work.TIMERS:
            state['loaded'][timer] = sorted(str(p) for p in (self.unit_root / (timer + '.d')).glob('*.conf'))
        state['events'].append('reload')
        self.write(state)

    def jobs(self):
        return ''

    def show(self, unit, fields):
        state = self.read()
        scheduled = state['scheduled']
        if scheduled and unit == scheduled['unit'] + '.timer':
            values = dict(ActiveState='active', SubState='waiting', Unit=scheduled['unit'] + '.service',
                          Transient='yes', NextElapseUSecRealtime=work.utc(scheduled['expires'], '%a %Y-%m-%d %H:%M:%S UTC'))
        elif scheduled and unit == scheduled['unit'] + '.service':
            values = dict(ExecStart='{ argv[]=' + ' '.join(scheduled['command']) + ' ; }',
                          Type='oneshot', LoadState='loaded', User='root', Transient='yes',
                          Restart='on-failure', StartLimitIntervalUSec='0')
        elif unit in work.TIMERS:
            views = state['loaded'].get(unit, [])
            values = dict(FragmentPath=self.before[unit]['fragmentPath'], UnitFileState='enabled',
                          DropInPaths=' '.join(views), ActiveState='active', SubState='waiting',
                          Unit=unit.removesuffix('.timer') + '.service', NextElapseUSecMonotonic='0',
                          NextElapseUSecRealtime='Sun 2026-11-29 00:06:00 UTC')
            if views:
                new_time = Path(views[0]).read_text().split('OnCalendar=')[-1].splitlines()[0]
                values['NextElapseUSecRealtime'] = work.datetime.strptime(new_time, '%Y-%m-%d %H:%M:%S UTC').strftime(
                    '%a %Y-%m-%d %H:%M:%S UTC')
        else:
            values = dict(ActiveState='inactive', SubState='dead', MainPID='0',
                          InvocationID=state['runs'].get(unit, {}).get('invocation', 'existing'),
                          Result='success', ExecMainStatus='0')
        return {field: values[field] for field in fields}

    def monotonic_property(self, unit, interface, name):
        state = self.read()
        scheduled = state['scheduled']
        if unit == scheduled['unit'] + '.timer':
            return self.monotonic[0] + (scheduled['expires'] - self.now[0]) * 1000
        service = unit.removesuffix('.timer') + '.service' if interface == 'Timer' else unit
        return state['runs'].get(service, {}).get(name, 0)

    def finish_cycle(self, timer):
        state = self.read()
        service = timer.removesuffix('.timer') + '.service'
        state['runs'][service] = dict(invocation='new-run-' + service,
                                     LastTriggerUSecMonotonic=self.monotonic[0] + 1,
                                     ExecMainStartTimestampMonotonic=self.monotonic[0] + 2,
                                     ExecMainExitTimestampMonotonic=self.monotonic[0] + 3)
        self.write(state)


@contextmanager
def same_lock(_check_head):
    yield


class ObserverWindowTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='dot-observer-window-test-')
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name).resolve()
        self.now = [1795910700000]
        self.monotonic = [1_000_000]
        self.addCleanup(patch.stopall)
        patch.object(work, 'wall_ms', side_effect=lambda: self.now[0]).start()
        patch.object(work.time, 'monotonic_ns', side_effect=lambda: self.monotonic[0] * 1000).start()
        original = {}
        for timer in work.TIMERS:
            fragment = directory / timer
            fragment.write_bytes(b'[Timer]\nOnCalendar=*-*-* *:*:00\n')
            original[timer] = dict(fragmentPath=str(fragment), fragmentSha256=work.digest(fragment.read_bytes()),
                                   unitFileState='enabled', dropInPaths={})
        implementation = Path(work.__file__).resolve()
        implementation_pin = work.digest(implementation.read_bytes())
        self.plan_path = directory / 'window.json'
        self.plan = dict(format='T45_DOT_OBSERVER_WINDOW_V1', implementationSha256=implementation_pin,
                         operationKey='t45-r3-app21-dot-query-public-20261128-02', bootId='fixture',
                         dispatcherSha256='a'*64, requestSha256='b'*64, originalTimers=original,
                         startsAtEpochMs=self.now[0], expiresAtEpochMs=self.now[0] + 78000,
                         deferredTriggerEpochMs=self.now[0] + 118000, criticalQuietMs=55000,
                         phaseExpiresAtEpochMs=self.now[0] + 1_200_000)
        self.plan_path.write_bytes(work.encoded(self.plan))
        self.pin = work.digest(self.plan_path.read_bytes())
        self.manager = LocalSystemd(directory, original, self.now, self.monotonic)
        self.window = work.Window(self.plan_path, self.pin, implementation, implementation_pin, self.manager)

    def test_early_restore_and_successful_monitor_cycles(self):
        window = self.window
        normal = self.manager.show
        pending = [True]

        def first_monitor_running(unit, fields):
            values = normal(unit, fields)
            if unit == 'naijue-t16-monitor.timer' and pending[0]:
                values.update(SubState='running', NextElapseUSecRealtime='')
            if unit == 'naijue-t16-monitor.service' and pending[0]:
                values.update(ActiveState='activating', SubState='start', MainPID='123')
                pending[0] = False
            return values

        with patch.object(self.manager, 'show', side_effect=first_monitor_running), patch.object(work.time, 'sleep') as wait:
            window.open(same_lock)
            wait.assert_called_once()
        self.assertEqual(self.manager.read()['events'], ['scheduled', 'reload'])
        with patch.object(work, 'original_lock', side_effect=lambda _plan, head: same_lock(head)):
            def start(request, expires):
                work.checked_start(window, self.plan['operationKey'], self.plan['dispatcherSha256'], request,
                                   self.plan['startsAtEpochMs'], expires)
            start(self.plan['requestSha256'], self.plan['phaseExpiresAtEpochMs'])
            with self.assertRaisesRegex(ValueError, 'DOT_WINDOW_START_BINDING_CHANGED'):
                start('c'*64, self.plan['phaseExpiresAtEpochMs'])
            with self.assertRaisesRegex(ValueError, 'DOT_WINDOW_START_PHASE_TIMING_CHANGED'):
                start(self.plan['requestSha256'], self.plan['phaseExpiresAtEpochMs'] + 1000)
        restored = window.restore()
        self.assertEqual(restored, window.restore())
        self.assertTrue(restored['baselineRestored'])
        with self.assertRaisesRegex(ValueError, 'DOT_WINDOW_NOT_ACTIVE'):
            window.check_active()
        with self.assertRaisesRegex(ValueError, 'DOT_WINDOW_NEW_SUCCESSFUL_TIMER_RUN_NOT_VERIFIED'):
            window.verify_recovered()
        for timer in work.TIMERS:
            self.manager.finish_cycle(timer)
        self.assertEqual(set(window.verify_recovered()['runs']), set(work.TIMERS))

    def test_caller_exit_leaves_independent_expiry_restore(self):
        pid = os.fork()
        if pid == 0:
            try:
                self.window.open(same_lock)
            except BaseException:
                os._exit(1)
            os._exit(0)
        self.assertEqual(os.waitpid(pid, 0)[1], 0)
        self.assertTrue(all(self.window.dropin_path(timer).exists() for timer in work.TIMERS))
        armed = self.manager.read()['scheduled']
        self.assertLess(self.now[0], armed['expires'])
        self.now[0] = armed['expires']
        pid = os.fork()
        if pid == 0:
            try:
                with same_lock(False):
                    self.window.restore()
            except BaseException:
                os._exit(1)
            os._exit(0)
        self.assertEqual(os.waitpid(pid, 0)[1], 0)
        self.assertTrue(self.window.report_file(self.window.restored_path)['baselineRestored'])
        self.assertFalse(any(self.window.dropin_path(timer).exists() for timer in work.TIMERS))

    def test_second_overlay_failure_reverts_first(self):
        real_create = work.create
        remaining = self.window.dropin_path(work.TIMERS[1])

        def fail_second(path, raw):
            if path == remaining:
                self.assertTrue(self.window.dropin_path(work.TIMERS[0]).exists())
                raise OSError('second write failed')
            real_create(path, raw)

        with patch.object(work, 'create', side_effect=fail_second):
            with self.assertRaisesRegex(OSError, 'second write failed'):
                self.window.open(same_lock)
        self.assertTrue(self.window.report_file(self.window.restored_path)['baselineRestored'])
        self.assertFalse(any(self.window.dropin_path(timer).exists() for timer in work.TIMERS))

    def test_no_change_before_verified_recovery(self):
        with patch.object(self.window, 'verify_recovery_timer', side_effect=ValueError('missing watchdog')):
            with self.assertRaisesRegex(ValueError, 'missing watchdog'):
                self.window.open(same_lock)
        self.assertFalse(self.window.baseline_path.exists())
        self.assertFalse(any(self.window.dropin_path(timer).exists() for timer in work.TIMERS))

    def test_foreign_overlay_preserved(self):
        self.window.open(same_lock)
        other = self.window.dropin_path(work.TIMERS[1])
        foreign = b'[Timer]\nOnCalendar=foreign-change\n'
        other.write_bytes(foreign)
        with self.assertRaisesRegex(ValueError, 'DOT_WINDOW_FOREIGN_OVERLAY_PRESERVED'):
            self.window.restore()
        self.assertEqual(other.read_bytes(), foreign)
        self.assertFalse(self.window.dropin_path(work.TIMERS[0]).exists())
        self.assertFalse(self.window.restored_path.exists())

    def test_recovery_waits_for_real_contended_file_lock(self):
        lock_path = self.plan_path.with_name('original.lock')
        lock_path.touch()
        metadata = lock_path.stat()
        registrar = self.plan_path.with_name('local_registrar.py')
        registrar.write_text(f"LOCK={str(lock_path)!r}\nLOCK_ID={(metadata.st_dev, metadata.st_ino)!r}\n"
                             "def identity(st): return st.st_dev,st.st_ino\n")
        plan = dict(self.plan, registrarPath=str(registrar), registrarSha256=work.digest(registrar.read_bytes()))
        rfd, wfd = os.pipe()
        boot = Path('/proc/sys/kernel/random/boot_id')
        original_read = Path.read_text
        with patch.object(work.os, 'geteuid', return_value=0), patch.object(work.socket, 'gethostname', return_value='naijue-server'), \
                patch.object(Path, 'read_text', lambda self, *a, **k: 'fixture' if self == boot else original_read(self, *a, **k)):
            with lock_path.open('rb') as occupied:
                fcntl.flock(occupied, fcntl.LOCK_EX)
                with self.assertRaises(BlockingIOError):
                    with work.original_lock(plan, False):
                        self.fail('unrelated work received lock')
                child = os.fork()
                if child == 0:
                    os.close(rfd)
                    occupied.close()
                    try:
                        os.write(wfd, b'S')
                        with work.original_lock(plan, False, wait=True):
                            os.write(wfd, b'R')
                    except BaseException:
                        os._exit(1)
                    os._exit(0)
                os.close(wfd)
                self.assertTrue(select.select([rfd], [], [], 2)[0])
                self.assertEqual(os.read(rfd, 1), b'S')
                self.assertFalse(select.select([rfd], [], [], .03)[0])
                fcntl.flock(occupied, fcntl.LOCK_UN)
                self.assertTrue(select.select([rfd], [], [], 2)[0])
                self.assertEqual(os.read(rfd, 1), b'R')
                os.close(rfd)
                self.assertEqual(os.waitpid(child, 0)[1], 0)

    def test_systemd_schedule_does_not_exhaust_default_start_limit(self):
        host = work.Systemd()
        with patch.object(host, 'run') as run:
            host.schedule('local-recover', self.plan['expiresAtEpochMs'], ['/usr/bin/python3', 'test-only'])
        argv = run.call_args.args
        self.assertIn('--property=StartLimitIntervalSec=0', argv)
        self.assertIn('--property=RestartPreventExitStatus=78', argv)
        self.assertIn('--on-active=78000ms', argv)

    def test_start_renderer_keeps_original_guards_and_calls_window_before_start(self):
        from types import SimpleNamespace
        old = "\n".join(("sample,gap=gap_before_start(observe,gap_at,monotonic,wall,sleep,expires,phaseTimeout)",
                         "assert time.time_ns()//1_000_000<PROOF['workDeadline']",
                         "runpy.run_path(str(path),run_name='__main__')"))
        new = start_link.render(SimpleNamespace(render=lambda *_: old), '/root/dot.py', '1'*64, '/root/window.json',
                                self.pin, {'jobs': {'verify': self.plan['operationKey']}},
                                {'dispatcherSha256': self.plan['dispatcherSha256']}, '/root/work',
                                {'requestSha256': self.plan['requestSha256'], 'startsAt': self.plan['startsAtEpochMs'],
                                 'expiresAt': self.plan['phaseExpiresAtEpochMs']}, self.plan['expiresAtEpochMs'])
        self.assertIn(old.splitlines()[0], new)
        self.assertIn('\n'.join(old.splitlines()[1:]), new)
        self.assertLess(new.index('dot.checked_start'), new.index('runpy.run_path'))


    def test_release_workflow_carrier_binds_issued_worker_and_restores_same_window(self):
        from types import SimpleNamespace
        plan = self.plan
        operation = 't45-r3-app21-release-workflow-public-20261129-01'
        index = {'jobs': {'verify': operation},
                 'rootFiles': {'register_cas.py': {'sha256': 'c'*64}}}
        start = plan['startsAtEpochMs']
        issue = {'dispatcherSha256': plan['dispatcherSha256']}
        control = {'startsAt': start, 'expiresAt': plan['phaseExpiresAtEpochMs'],
                   'requestSha256': plan['requestSha256']}
        observer = {k: plan[k] for k in ('bootId', 'originalTimers', 'startsAtEpochMs',
                                          'implementationSha256')}
        observer.update(expiresAtEpochMs=start+300000, deferredTriggerEpochMs=start+360000,
                        criticalQuietMs=150000)
        phase = {**control, 'observerWindow': observer}
        stage = '/root/stage'
        program, window, raw, pin = carrier.binding(index, issue, stage, control, phase)
        self.assertEqual(work.digest(raw), pin)
        self.assertEqual(json.loads(raw)['operationKey'], operation)
        self.assertTrue(work.OPERATION_KEY.fullmatch(operation))
        source = "assert time.time_ns()//1_000_000<PROOF['workDeadline']"
        renderer = SimpleNamespace(render=lambda *_: source)
        command = carrier.render(renderer, index, issue, stage, control, control['expiresAt'], phase)
        self.assertLess(command.index('window.open('), command.index('dot.checked_start'))
        close = carrier.close_command(program, window, pin, observer['implementationSha256'], 'restore')
        self.assertIn(pin, close)
        self.assertIn(observer['implementationSha256'], close)
        wrong = {**phase, 'observerWindow': {**observer, 'implementationSha256': '0'*64}}
        with self.assertRaises(AssertionError):
            carrier.render(renderer, index, issue, stage, control, control['expiresAt'], wrong)
        with self.assertRaises(AssertionError):
            carrier.binding({**index, 'jobs': {'verify': 't45-r3-app21-assets-20261129-01'}},
                            issue, stage, control, phase)


if __name__ == '__main__':
    unittest.main()
