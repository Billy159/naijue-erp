"""Capacity release guard/mount increment only. No server, Docker or PG."""
import copy, hashlib, json, pathlib, tempfile, time, types, unittest
from unittest.mock import patch
HERE = pathlib.Path(__file__).parent

def load(name):
    m = types.ModuleType(name); m.__file__ = str(HERE / (name + '.py'))
    exec(compile(pathlib.Path(m.__file__).read_bytes(), m.__file__, 'exec'), m.__dict__)
    return m
D = load('deploy-candidate')
B = load('boot-entry')
V = D.CAPACITY_VOLUMES

class CapacityWiring(unittest.TestCase):
    def fixture(self, root):
        now = int(time.time() * 1000)
        binding = dict(candidateFingerprint='a'*40, targetFingerprint='target', writerTopologyFingerprint='one', inventoryFingerprint='inventory',
                       processInstanceId='00000000-0000-0000-0000-000000000000:1:123', restartGeneration=0, writerCount=1, physicalVolumes={k:'volume' for k in V})
        target = dict(host='qa-db', port=5432, database='isolated', role='qa-role', databaseOid='123', postmasterStart='known-start')
        window = dict(approved=True, token='synthetic-window', inventoryObservedAt=now-100, startsAt=now-50, expiresAt=now+60000, binding=binding)
        mappings = {k:dict(path='/visible/'+k, physicalVolume='volume', namespace='linux:mnt:[123]') for k in V}
        profile = dict(schemaVersion=1, profile='OWNER_FIXED_STATFS_V1', reviewSha256='b'*64, target=target, binding=binding, windowToken=window['token'],
                       startsAt=window['startsAt'], expiresAt=window['expiresAt'], maxAgeMillis=1000, namespace='linux:mnt:[123]',
                       volumes={k:dict(**mappings[k], device='1', filesystemType='2') for k in V})
        source = root/'collector.mjs'; source.write_text('#!/usr/local/bin/node\n// fixed test-only artifact\n'); source.chmod(0o755)
        profile_path = root/'profile.json'; profile_path.write_text(json.dumps(profile)); profile_path.chmod(0o600)
        artifact = lambda p,dst: dict(hostFile=str(p), containerFile=dst, sha256=hashlib.sha256(p.read_bytes()).hexdigest())
        host = dict(collector=artifact(source,D.CAPACITY_COLLECTOR), profile=artifact(profile_path,D.CAPACITY_PROFILE),
                    interpreter=dict(containerFile='/usr/local/bin/node',sha256='c'*64,imageId='sha256:'+'d'*64), reviewSha256='b'*64)
        p = dict(sourceCommit='a'*40, capacityHost=host, images={'node':{'id':'sha256:'+'d'*64}}, limits={'app':{'user':f'{source.stat().st_uid}:10001'}})
        zero = {k:'0' for k in V}; demand={k:'1' for k in V}
        cap = dict(schemaVersion=1,profile='OWNER_REVIEWED_CAPACITY_EXEC_V1',target=target,window=window,
                   process=dict(pid=1,linuxStartTicks='123',linuxBootId='00000000-0000-0000-0000-000000000000'),
                   budgets={k:dict(maxAdmissions=2,maxInFlight=1,worstCaseBytes=demand) for k in ('session','upload')},
                   minimumFreeBytes=zero,safetyBytes=zero,probeTtlMillis=1000,probeTimeoutMillis=500,maxProbeWaiters=1,retryAfterSeconds=1,
                   producer=dict(executable=D.CAPACITY_COLLECTOR,sha256=host['collector']['sha256'],args=['--profile='+host['profile']['sha256']],timeoutMillis=200,maxOutputBytes=65536,reviewSha256='b'*64,volumes=mappings))
        runtime=dict(postgres={'target':dict(host='qa-db',port=5432,database='isolated',user='qa-role')},capacityLaunch=cap,unknownBusiness='must remain closed')
        return p,runtime

    def test_complete_validation_before_strip_and_preserve_business(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o755)
            with patch.object(D,'ROOT',root):
                p,r=self.fixture(root); original=copy.deepcopy(r)
                result=D.capacity_runtime_configuration(p,r)
                self.assertNotIn('capacityLaunch',result);self.assertEqual(result['unknownBusiness'],'must remain closed');self.assertEqual(r,original)
                # Successful capacity validation does not delete/relax unknown business fields.
                with patch.object(D,'exact26_full',return_value=False),patch.object(D,'reference',return_value={}):
                    p['runtime26']={'upgradeReceipt':{}}
                    with self.assertRaises(D.Refused):D.validate_runtime26(p,{}, {},r)
                with patch.object(D,'runtime_references',return_value={}):
                    with self.assertRaises(D.Refused):D.validate_full_metadata(p,r,{}, {},{})

    def test_invalid_closed_shapes_and_no_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o755)
            with patch.object(D,'ROOT',root):
                p,r=self.fixture(root)
                edits=[lambda c:c.update(extra=True),lambda c:c.update(probeTtlMillis=30001),lambda c:c['window'].update(approved=False),
                       lambda c:c['window'].update(expiresAt=1),lambda c:c['target'].update(role='wrong'),lambda c:c['process'].update(pid=2),
                       lambda c:c['budgets']['session'].update(maxAdmissions=True),lambda c:c['minimumFreeBytes'].update(postgres=-1),
                       lambda c:c['producer'].update(args=[]),lambda c:c['producer'].update(executable='/bin/sh'),
                       lambda c:c['producer']['volumes']['wal'].update(path='/other'),lambda c:c['window']['binding'].update(writerCount=2)]
                for edit in edits:
                    bad=copy.deepcopy(r);edit(bad['capacityLaunch'])
                    with self.subTest(edit=edit),self.assertRaises(D.Refused):D.capacity_runtime_configuration(p,bad)
                with self.assertRaises(D.Refused):D.capacity_runtime_configuration(p,{'postgres':r['postgres']})
                for full in (False,True):
                    with patch.object(D,'exact26_full',return_value=full),self.assertRaises(D.Refused):D.validate_runtime26(p,{}, {},{})

    def test_profile_is_separate_owner_artifact_and_mounts_readonly(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o755)
            with patch.object(D,'ROOT',root):
                p,r=self.fixture(root)
                with patch.object(D,'exact26_selected',return_value=False),patch.object(D,'exact26_full',return_value=False):
                    args=D.runtime_mount_arguments(p)
                self.assertEqual(len(args),4)
                self.assertTrue(all(a.endswith(',readonly') for a in args[1::2]))
                with self.assertRaises(D.Refused): D.runtime_entry_arguments(p)
                pathlib.Path(p['capacityHost']['profile']['hostFile']).write_text('{}')
                with self.assertRaises(D.Refused):D.capacity_runtime_configuration(p,r)
                with self.assertRaises(D.Refused):D.create_app(p,object())

    def test_no_direct_cli_bypass_until_original_f02_is_integrated(self):
        with patch.object(D,'capacity_host_binding',return_value={}):
            with self.assertRaisesRegex(D.Refused,'BOUNDED_CONTROLLER'):D.create_app({},object())

    def test_same_inode_runtime_fill_and_cas(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();file=root/'runtime.json';file.write_bytes(b'{}');file.chmod(0o600)
            before=D.file_identity(file);after=D.same_inode_runtime_write(str(file),before,b'{"synthetic":true}')
            self.assertEqual(before['inode'],after['inode']);self.assertEqual(file.read_bytes(),b'{"synthetic":true}')
            with self.assertRaises(D.Refused):D.same_inode_runtime_write(str(file),before,b'{}')

    def test_fixed_shell_argument_positions_and_no_init_or_child_shell(self):
        gate={'shell':{'containerFile':'/bin/sh'},'nonce':'a'*64}
        p={'images':{'node':{'id':'image'}}}
        with patch.object(D,'capacity_gate_binding',return_value=gate),patch.object(D,'runtime_entry_arguments',return_value=['--exact26-full','/run/naijue-rewrite/runtime.json']):
            args=D.capacity_gate_arguments(p)
        self.assertEqual(args[:4],['--entrypoint','/bin/sh','image','-c'])
        self.assertEqual(args[5:8],['naijue-capacity-gate','a'*64,'/usr/local/bin/node'])
        self.assertIn('shift; exec "$@"',args[4]);self.assertNotIn('--init',args)

    def test_fifo_release_real_nonblocking_channel_and_failure_stop(self):
        import os,threading
        class Docker:
            def __init__(self,p):self.p=p;self.running=True;self.stops=[]
            def inspect(self,cid,seconds=3):
                return {'Id':cid,'State':{'Running':self.running},'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0}},
                        'Config':{'Labels':{'naijue.rapid-launch.created-by':self.p['operationId']}}}
            def run(self,args,timeout):self.stops.append(args);self.running=False;return b''
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o700)
            with patch.object(D,'ROOT',root),patch.object(D,'assert_own'):
                p,r=self.fixture(root);p['operationId']='synthetic';p['limits']['app']['user']=f'{os.getuid()}:{os.getgid()}'
                file=root/'runtime.json';file.write_text(json.dumps(r));file.chmod(0o600);identity=D.file_identity(file);p['runtimeConfiguration']={'path':str(file),'identity':identity}
                private=root/'private';private.mkdir(mode=0o700);fifo=private/'gate';os.mkfifo(fifo,0o600)
                p['capacityGate']={'hostFifo':str(fifo),'identity':D.capacity_fifo_identity(fifo),'nonce':'d'*64,'deadlineAt':int(time.time()*1000)+1000,
                    'shell':{'containerFile':'/bin/sh','sha256':'e'*64,'imageId':p['images']['node']['id']}}
                received=[]
                def read():
                    with fifo.open('r') as f:received.append(f.readline())
                thread=threading.Thread(target=read,daemon=True);thread.start();docker=Docker(p)
                result=D.release_capacity_fifo(p,docker,'owned',r['capacityLaunch']['process'],identity,lambda *args:True)
                thread.join(1);self.assertFalse(thread.is_alive());self.assertEqual(received,['d'*64+'\n']);self.assertTrue(result['released']);self.assertEqual(docker.stops,[])
                # No reader: ENXIO is retried only to the absolute finite deadline, then only owned CID stops.
                p['capacityGate']['deadlineAt']=int(time.time()*1000)+40;docker=Docker(p)
                with self.assertRaises(D.Refused):D.release_capacity_fifo(p,docker,'owned',r['capacityLaunch']['process'],identity,lambda *args:True)
                self.assertEqual(docker.stops,[['stop','--time','5','owned']]);self.assertFalse(docker.running)
                p['capacityGate']['deadlineAt']=int(time.time()*1000)+1000;docker=Docker(p)
                with self.assertRaises(D.Refused):D.release_capacity_fifo(p,docker,'owned',r['capacityLaunch']['process'],identity,lambda *args:False)
                self.assertFalse(docker.running)

    def test_final_controller_missing_input_never_allocates_or_leaves_gate(self):
        with patch.object(D,'capacity_gate_binding',return_value={}),patch.object(D,'file_identity',return_value={}),patch.object(D,'create_capacity_gate_app') as create:
            with self.assertRaises(D.Refused):D.run_capacity_gate_controller({'runtimeConfiguration':{'path':'private','identity':{}}},object(),object())
            create.assert_not_called()

    def test_actual_local_fifo_shell_exec_keeps_pid_and_rejects_bad_nonce_eof(self):
        import os,subprocess,shutil
        # Local offline test executable only; the deployment image remains pinned.
        node=os.environ.get('RELEASE_TEST_NODE') or shutil.which('node')
        self.assertTrue(node and pathlib.Path(node).is_file() and os.access(node,os.X_OK),'RELEASE_TEST_NODE or Node on PATH is required; never use a developer-machine path')
        with tempfile.TemporaryDirectory() as tmp:
            fifo=pathlib.Path(tmp).resolve()/'gate';os.mkfifo(fifo,0o600)
            body=D.CAPACITY_GATE_BODY.replace(D.CAPACITY_GATE_PATH,str(fifo))
            for decision,expected in [('a'*64+'\n',0),('wrong\n',1),('',1)]:
                child=subprocess.Popen(['/bin/sh','-c',body,'naijue-capacity-gate','a'*64,node,'-e','process.stdout.write(String(process.pid))'],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
                fd=None;deadline=time.monotonic()+2
                try:
                    while fd is None:
                        try:fd=os.open(fifo,os.O_WRONLY|os.O_NONBLOCK)
                        except OSError:
                            self.assertLess(time.monotonic(),deadline);time.sleep(.005)
                    os.write(fd,decision.encode());os.close(fd);fd=None
                    out,err=child.communicate(timeout=2);self.assertEqual(child.returncode,expected);self.assertEqual(err,b'')
                    if expected==0:self.assertEqual(int(out),child.pid)
                    else:self.assertEqual(out,b'')
                finally:
                    if fd is not None:os.close(fd)
                    if child.poll() is None:child.kill();child.wait(timeout=2)

    def test_single_controller_keeps_final_plan_and_cleans_only_own_gate_on_failure(self):
        process={'pid':1,'linuxStartTicks':'10','linuxBootId':'a'*36}
        p={'runtimeConfiguration':{'path':'private','identity':{'inode':1}},'capacityFinalInput':{'path':'private-final','authority':{'path':'authority','sha256':'a'*64}},'limits':{'app':{'user':'10001:10001'}},'capacityHost':{'profile':{'hostFile':'profile'}}}
        gate={'hostFifo':'fifo','deadlineAt':int(time.time()*1000)+1000}
        spec={'Id':'own','Config':{'Entrypoint':['/bin/sh'],'Cmd':['-c','body'],'User':'10001:10001'},'HostConfig':{'Init':False},'Mounts':[{'Source':'fifo','Destination':D.CAPACITY_GATE_PATH,'RW':False}]}
        class Docker:
            def inspect(self,cid,seconds=3):return spec
            def run(self,args,timeout):return b''
        with patch.object(D,'capacity_gate_binding',return_value=gate),patch.object(D,'file_identity',return_value={'inode':1}),patch.object(D,'reference',return_value={}),patch.object(D,'create_capacity_gate_app',return_value='own'),patch.object(D,'capacity_gate_arguments',return_value=['entry','shell','image','-c','body']),patch.object(D,'capacity_process_tuple',return_value=process),patch.object(D,'wait_capacity_owner_final',side_effect=D.Refused('OWNER_DEADLINE')),patch.object(D,'capacity_gate_stop') as stop:
            # The controller does not return a detached provisional receipt on a missing/late approval.
            with self.assertRaises(D.Refused):D.run_capacity_gate_controller(p,Docker(),type('Journal',(),{'event':lambda *a,**k:None})())
            stop.assert_called_once_with(p,unittest.mock.ANY,'own')

    def test_actual_gate_container_builder_uses_only_fixed_bridge_and_readonly_inputs(self):
        p={'names':{'app':'app'},'networks':{'front':{'id':'front'},'data':{'id':'data'}},'limits':{'app':{'user':'10001:10001'}},
           'releaseDirectory':'/release','runtimeConfiguration':{'path':'/private/runtime'},'images':{'node':{'id':'image'}}}
        gate={'hostFifo':'/private/gate','shell':{'containerFile':'/bin/sh'},'nonce':'a'*64}
        class Docker:
            def __init__(self):self.calls=[]
            def run(self,args):self.calls.append(args);return ('f'*64).encode()
        docker=Docker()
        with patch.object(D,'capacity_host_binding'),patch.object(D,'capacity_gate_binding',return_value=gate),patch.object(D,'limits_args',return_value=[]),patch.object(D,'labels',return_value=[]),patch.object(D,'runtime_mount_arguments',return_value=['--mount','type=bind,src=/collector,dst=/collector,readonly']),patch.object(D,'runtime_entry_arguments',return_value=['--exact26-full','/run/naijue-rewrite/runtime.json']):
            cid=D.create_capacity_gate_app(p,docker)
        args=docker.calls[0];self.assertEqual(cid,'f'*64);self.assertNotIn('--init',args);self.assertEqual(args[args.index('--entrypoint')+1],'/bin/sh')
        for source in ('src=/release/payload','src=/private/runtime','src=/private/gate','src=/collector'):
            self.assertTrue(any(source in arg and arg.endswith(',readonly') for arg in args))
        self.assertEqual(docker.calls[1],['network','connect','data',cid]);self.assertNotIn(['start',cid],docker.calls)

    def test_selected_boot_hash_pins_exact_new_deploy(self):
        digest=hashlib.sha256((HERE/'deploy-candidate.py').read_bytes()).hexdigest()
        self.assertEqual(B.DEPLOYMENT_CAPACITY_SHA256,digest)


# Exact35 source seam only. These descriptors are synthetic data, never native
# installation records, OS authority, a PG lease, or deployment acceptance.
class Exact35ReleaseIncrement(unittest.TestCase):
    def native_hash(self, value):
        return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()

    def descriptors(self):
        source=dict(format='FRESH35_COMBINED_CURRENT_SOURCE_V1',baseArtifacts={},capturedSourcePins=[],
                    currentSourcePins=[dict(path='packages/application/src/example.ts',sha256='a'*64)],currentSourceDelta=[],patches=[])
        source['sourceSetSha256']=self.native_hash(source)
        source.update(capturedEvidenceAppliesToCurrentChanges=False,engineVerified=False,installationReady=False)
        proposal=dict(database='synthetic_fresh35_20261105_r9',owner='fresh35_owner_20261105_r9',controller='fresh35_controller_20261105_r9',
                      runtime='fresh35_runtime_20261105_r9',admin='fresh35_admin_20261105_r9',host='127.0.0.1',port=57639,
                      workspaceDirectory='/tmp/cloud-pg-fresh35-20261105-r9')
        target=dict(format='FRESH35_COMBINED_TARGET_BINDING_V1',proposal=proposal,
                    physical=dict(systemIdentifier='7703999999999999999',databaseOid='16384',serverVersionNum='170011',postmasterStart='2026-11-05 00:00:00+00'),
                    startsAt=1000,expiresAt=1201000,authority='BINDING_ONLY_NOT_CREATION_OR_EXECUTION_PERMISSION')
        program=dict(format='FRESH35_COMBINED_ATOMIC_PROGRAM_V1',sourceSetSha256=source['sourceSetSha256'],targetSha256=self.native_hash(target),
                     catalogSha256='b'*64,statements=[],observationSqlSha256='c'*64,applicationTransactions=1,createsCluster=False,
                     createsRoles=False,createsCredentials=False,oldTablesRemoved=False,hostEnabled=False)
        program['programSha256']=self.native_hash(program)
        record=dict(format='FRESH35_COMBINED_INSTALLATION_RECORD_V1',installedAt='2026-11-05T00:00:01Z',
                    binding=dict(sourceSetSha256=source['sourceSetSha256'],targetSha256=program['targetSha256']),target=target,
                    transactionReceipt=dict(nonce='d'*48,database=proposal['database'],actor=proposal['owner'],transactionId='123',backendPid=1234),
                    programSha256=program['programSha256'],catalogSpecSha256=program['catalogSha256'],catalogSha256='e'*64,
                    authorizationSha256='f'*64,state='COMMITTED_AND_CATALOG_CHECKED')
        return record,source,program

    def fixture(self, root):
        p,r=CapacityWiring().fixture(root)
        refs={key:dict(path=str(root/(key+'.json')),sha256='a'*64) for key in
              ('installationRecord','sourceSet','program','metadata','buildReceipt','sourceManifest','buildManifest','backupCoverage')}
        refs['installationRecord']['path']=D.RELEASE_CONTRACT['exact35']['installationRecord']
        (root/'media').mkdir();(root/'spool').mkdir()
        p.update(runtimeSelector='exact35',runtime35=dict(references=refs,media=dict(hostRoot=str(root/'media'),containerRoot='/run/naijue-rewrite/media/images',rootKey='images',writable=True),
                 inventorySpool=dict(hostRoot=str(root/'spool'),containerRoot='/private/inventory-exports')),
                 newDatabaseReceipt=refs['metadata'],runtimeConfiguration=dict(path=str(root/'runtime.json'),identity=dict(inode=1)),
                 buildId='synthetic',schemaVersions=list(range(1,28)),backupReceipt=dict(sha256='b'*64))
        return p,r

    def test_exact_dispatch_and_real_mounts_keep_old_selectors(self):
        import os
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o700)
            with patch.object(D,'ROOT',root):
                p,r=self.fixture(root)
                self.assertEqual(D.runtime_entry_arguments(p),['--exact35','/run/naijue-rewrite/runtime.json'])
                self.assertFalse(D.exact26_selected(p));self.assertEqual(D.runtime_references(p),p['runtime35']['references'])
                with patch.object(D,'runtime35_record',return_value=self.descriptors()[0]):args=D.runtime_mount_arguments(p)
                self.assertTrue(any('dst=/run/naijue-rewrite/media/images' in a and not a.endswith(',readonly') for a in args))
                self.assertTrue(any('dst=/private/inventory-exports' in a and not a.endswith(',readonly') for a in args))
                self.assertFalse(any('runtime26/' in a for a in args))
                key=root/'credential.key';key.write_bytes(b'Z'*32);key.chmod(0o600)
                p['runtime35']['credentialRequestKey']=dict(hostFile=str(key),containerFile='/run/naijue-rewrite/credential-request.key')
                with patch.object(D,'runtime35_record',return_value=self.descriptors()[0]),patch.object(pathlib.Path,'read_bytes',side_effect=AssertionError('private key must not be read')):
                    self.assertTrue(any('dst=/run/naijue-rewrite/credential-request.key,readonly' in a for a in D.runtime_mount_arguments(p)))
                for retired in ({}, {'runtimeSelector': 'schema19'}, {'runtimeSelector': 'exact26-r1'},
                                {'runtimeSelector': 'exact26-full'}, {'runtimeSelector': 'exact36'}):
                    with self.subTest(retired=retired), self.assertRaisesRegex(D.Refused, 'EXPLICIT_EXACT35_RUNTIME_REQUIRED'):
                        D.runtime_entry_arguments(retired)

    def test_retired_plans_refuse_before_touching_host_or_archive(self):
        base = dict.fromkeys(('archive', 'manifest', 'packReceipt', 'backupReceipt', 'backupMaxAgeSeconds',
                             'newDatabaseReceipt', 'schemaVersions', 'releaseDirectory', 'images', 'networks', 'names',
                             'limits', 'runtimeConfiguration', 'nginxConfiguration', 'beforeCAS'))
        base.update(format='naijue-candidate-deployment-v1', operationId='operation', buildId='build',
                    sourceCommit='a'*40, publicOrigin=D.ORIGIN)
        for selector in (None, 'schema19', 'exact26-r1', 'exact26-full', 'unknown'):
            plan = base if selector is None else {**base, 'runtimeSelector': selector}
            with self.subTest(selector=selector), patch.object(D,'json_file',return_value=plan), \
                 patch.object(D,'exact_host',side_effect=AssertionError('unexpected host access')), \
                 patch.object(D,'reference',side_effect=AssertionError('unexpected artifact access')):
                for call in (lambda:D.read_plan('synthetic'), lambda:D.execute(plan,'stage'),
                             lambda:D.execute(plan,'activate'), lambda:D.validate_references(plan)):
                    with self.assertRaisesRegex(D.Refused,'EXPLICIT_EXACT35_RUNTIME_REQUIRED'):
                        call()

    def test_exact35_package_requires_its_native_descriptor(self):
        with self.assertRaisesRegex(D.Refused, 'NATIVE35_DESCRIPTOR_REQUIRED'):
            D.native35_member_map({'members': []}, {'format': 'FRESH35_COMBINED_CURRENT_SOURCE_V1'})

    def test_closed_selection_never_borrows_old_review_or_copied_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve()
            with patch.object(D,'ROOT',root):
                p,_=self.fixture(root)
                changes=[lambda q:q.update(runtimeSelector='schema19'),lambda q:q.update(runtime26={}),
                         lambda q:q['runtime35'].update(approved=True),lambda q:q['runtime35']['references'].pop('sourceSet'),
                         lambda q:q['runtime35']['references']['installationRecord'].update(path=str(root/'copied-record.json')),
                         lambda q:q['runtime35']['references']['program'].update(sha256='bad'),
                         lambda q:q['runtime35']['media'].update(writable=False)]
                for change in changes:
                    q=copy.deepcopy(p);change(q)
                    with self.subTest(change=change),self.assertRaises(D.Refused):D.runtime_entry_arguments(q)
                # A valid-looking caller JSON in an owned directory is not the fixed protected record.
                p['runtime35']['references']['installationRecord']['path']=str(root/'record.json')
                with self.assertRaisesRegex(D.Refused,'FIXED_RECORD'):D.runtime35_record(p)

    def test_record_source_program_and_physical_identity_cannot_be_swapped(self):
        values=self.descriptors();self.assertEqual(D.validate_exact35_installation_data(*values),values[0]['target'])
        changes=[lambda a:a[0]['binding'].update(sourceSetSha256='0'*64),lambda a:a[0]['target']['physical'].update(databaseOid='999'),
                 lambda a:a[0]['target']['proposal'].update(runtime='owner'),lambda a:a[0]['transactionReceipt'].update(actor='postgres'),
                 lambda a:a[1]['currentSourcePins'][0].update(sha256='0'*64),lambda a:a[1].update(engineVerified=True),
                 lambda a:a[2].update(programSha256='0'*64),lambda a:a[0].update(programSha256='0'*64)]
        for change in changes:
            bad=copy.deepcopy(values);change(bad)
            with self.subTest(change=change),self.assertRaises(D.Refused):D.validate_exact35_installation_data(*bad)

    def test_exact35_binding_field_and_each_original_reference_are_distinct(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve()
            with patch.object(D,'ROOT',root):
                p,_=self.fixture(root);before=D.runtime_binding(p)
                self.assertEqual(D.runtime_binding_field(p),'runtime35BindingSha256')
                self.assertEqual(D.runtime_binding_field({}),'runtime26BindingSha256')
                for key in p['runtime35']['references']:
                    bad=copy.deepcopy(p);bad['runtime35']['references'][key]['sha256']='b'*64
                    if key=='metadata':bad['newDatabaseReceipt']=bad['runtime35']['references'][key]
                    self.assertNotEqual(before,D.runtime_binding(bad),key)

    def complete_runtime_fixture(self, root, values):
        p,r=self.fixture(root);record,source,program=values;refs=p['runtime35']['references']
        def write(name,value):
            data=json.dumps(value,separators=(',',':')).encode();file=root/(name+'.json');file.write_bytes(data)
            refs[name]=dict(path=str(file),sha256=hashlib.sha256(data).hexdigest());return refs[name]
        paths=[D.RELEASE_CONTRACT['entrypoints']['backend']['source'],'apps/api/src/production-provider-composition.ts',
               'apps/api/src/production-application-host.ts','apps/api/src/postgres-read-api.ts','adapters/postgres/src/bounded-pool.ts',
               'adapters/postgres/src/native-import-accounting-capability.ts','adapters/postgres/src/runtime27-command-issuer.ts',
               'apps/api/src/production-capacity-launch.ts','apps/api/src/capacity-runtime-probe.ts']
        inputs=[dict(path=name,bytes=1,sha256='a'*64) for name in paths]
        sql={**{'adapters/postgres/migrations/%04d_example.sql'%i:'migrations/%04d_example.sql'%i for i in range(1,28)},**D.APPROVED_SQL_PATCHES}
        sql_sources=[dict(path=name,bytes=1,sha256='a'*64) for name in sql]
        source['currentSourcePins']=[dict(path=row['path'],sha256=row['sha256']) for row in sql_sources]
        keys=('format','baseArtifacts','capturedSourcePins','currentSourcePins','currentSourceDelta','patches')
        source['sourceSetSha256']=self.native_hash({k:source[k] for k in keys});program['sourceSetSha256']=source['sourceSetSha256']
        program['programSha256']=self.native_hash({k:v for k,v in program.items() if k!='programSha256'})
        record['binding']['sourceSetSha256']=source['sourceSetSha256'];record['programSha256']=program['programSha256']
        proposal,physical=record['target']['proposal'],record['target']['physical']
        identity=dict(systemIdentifier=physical['systemIdentifier'],databaseOid=physical['databaseOid'],database=proposal['database'],
                      owner=proposal['owner'],actor=proposal['owner'],serverVersionNum=physical['serverVersionNum'],host=proposal['host'],port=proposal['port'])
        write('metadata',dict(format='FRESH35_COMBINED_ACTUAL_CATALOG_V1',sourceSetSha256=source['sourceSetSha256'],identity=identity,lineage=[dict(version=i) for i in range(1,28)]))
        record['catalogSha256']=refs['metadata']['sha256'];p['newDatabaseReceipt']=refs['metadata']
        write('sourceSet',source);write('program',program)
        common=dict(sourceCommit=p['sourceCommit'],buildId=p['buildId'])
        write('sourceManifest',dict(format='naijue-release-source-v1',files=inputs+sql_sources+[D.RELEASE_CONTRACT_SOURCE],**common))
        component=dict(entrySource=paths[0],entryOutput=D.RELEASE_CONTRACT['entrypoints']['backend']['member'],inputs=inputs)
        output=dict(member=component['entryOutput'],role='backend',bytes=1,sha256='a'*64)
        write('buildManifest',dict(format='naijue-release-build-v1',components=dict(backend=component),files=[output],**common))
        write('buildReceipt',dict(format='naijue-production-build-receipt-v1',status='REAL_BUILD_AND_PACK_CONTRACT_VALIDATED',
              sourceManifestSha256=refs['sourceManifest']['sha256'],buildManifestSha256=refs['buildManifest']['sha256'],node=D.RELEASE_CONTRACT['node'],**common))
        manifest=dict(sourceManifestSha256=refs['sourceManifest']['sha256'],buildManifestSha256=refs['buildManifest']['sha256'],
                      entrypoints=dict(backend=output['member']),graphs=dict(backend=dict(**component,outputs=[output['member']])),
                      members=[dict(path=output['member'],bytes=1,sha256='a'*64)]+[dict(path=member,sourcePath=name,role='migration',bytes=1,sha256='a'*64) for name,member in sql.items()])
        write('backupCoverage',dict(database=proposal['database'],target=record['target'],schemaVersions=p['schemaVersions'],catalogSha256=record['catalogSha256'],
              backupReceiptSha256=p['backupReceipt']['sha256'],runtimeIdentity=p['runtimeConfiguration']['identity'],media=p['runtime35']['media'],r1Protected=True,
              isolatedRestore=dict(currentAppLoginRepresentativeRead='PASS'),**common))
        target=dict(host=proposal['host'],port=proposal['port'],database=proposal['database'],user=proposal['runtime'],ssl=False)
        r=dict(schemaVersion=1,profile=D.RELEASE_CONTRACT['exact35']['profile'],documentCommands='NATIVE_RUNTIME',publicOrigin=D.ORIGIN,
               http=dict(host='0.0.0.0',port=3000,acceptedHosts=[D.HOST]),assets=dict(root='/app/web',entry='index.html'),build=common,
               postgres=dict(target=target),authentication={},productMedia=dict(root=p['runtime35']['media']['containerRoot'],rootKey='images'),
               inventoryOutputSpool=dict(directory='/private/inventory-exports',maxBytes=536870912,maxConcurrent=1,maxDurationMs=120000),
               capacityLaunch=dict(target=dict(host=target['host'],port=target['port'],database=target['database'],role=target['user'],databaseOid=physical['databaseOid'],postmasterStart=physical['postmasterStart'])))
        return p,r,record,manifest,write

    def test_closed_runtime_rejects_mismatch_and_even_consistent_synthetic_record_cannot_enter_bridge(self):
        # Only the OS-record read and previously accepted capacity validator are
        # doubled. Actual release/build/source/member validation runs below.
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o700)
            with patch.object(D,'ROOT',root):
                p,r,record,manifest,_=self.complete_runtime_fixture(root,self.descriptors())
                with patch.object(D,'runtime35_record',return_value=record),patch.object(D,'capacity_runtime_configuration',side_effect=lambda p,r,pending:{k:v for k,v in r.items() if k!='capacityLaunch'}):
                    with self.assertRaisesRegex(D.Refused,'LOOPBACK_INSTALL_RECORD_NOT_A_BRIDGE_PRODUCTION_TARGET'):D.validate_runtime35(p,manifest,r)
                    for change,code in [(lambda q:q.update(runtime26Review={}), 'CLOSED_EXACT35_RUNTIME'),
                                        (lambda q:q['postgres']['target'].update(user='postgres'),'ORDINARY_LOGIN_TARGET'),
                                        (lambda q:q['capacityLaunch']['target'].update(databaseOid='999'),'SAME_PHYSICAL_CAPACITY_TARGET'),
                                        (lambda q:q.update(staffMaintenance=True),'STAFF_PRIVATE_CREDENTIAL_SELECTION')]:
                        bad=copy.deepcopy(r);change(bad)
                        with self.subTest(code=code),self.assertRaisesRegex(D.Refused,code):D.validate_runtime35(p,manifest,bad)
                    bad=copy.deepcopy(manifest);bad['graphs']['backend']['inputs']=[]
                    with self.assertRaisesRegex(D.Refused,'BACKEND_GRAPH'):D.validate_runtime35(p,bad,r)

    def test_full_fence_and_stop_remain_required_for_exact35(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve()
            with patch.object(D,'ROOT',root):
                p,_=self.fixture(root);record,_,_=self.descriptors()
                boundary=dict(format='naijue-rewrite-write-boundary-v1',database=record['target']['proposal']['database'],buildId=p['buildId'],
                              sourceCommit=p['sourceCommit'],writeAdmission='CLOSED',newBusinessWrites=0,outcome='KNOWN',checkedBy='synthetic',
                              target=record['target'],firstBusinessWriteAtUtc=None,checkedAtUtc=D.now())
                p['writeBoundary']={}
                with patch.object(D,'runtime35_record',return_value=record),patch.object(D,'reference',return_value=boundary):
                    self.assertEqual(D.write_boundary(p),boundary)
                    with self.assertRaises(D.Refused):D.write_boundary(p,restore_old=True,docker=object())
                    for value in [1,None,False]:
                        boundary['newBusinessWrites']=value
                        with self.assertRaises(D.Refused):D.write_boundary(p,restore_old=True,docker=object())
                class Docker:
                    def inspect(self,cid):return dict(Id=cid,State=dict(Running=False))
                with patch.object(D,'reference',return_value=dict(containers=dict(app=dict(id='owned',specSha256='pin')))),patch.object(D,'assert_own'),patch.object(D,'own_container_fingerprint',return_value='pin'):
                    self.assertTrue(D.stop_full_app(p,Docker(),object())['stopped'])


# SOURCE943 transport/F01 increment only. Running this class does not replay the
# previously accepted FIFO or collector cases and never reads the real connection.
class CapacityTransportIncrement(unittest.TestCase):
    def setUp(self):
        import os
        self.temp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.temp.name).resolve();self.root.chmod(0o700)
        ref=self.root/'release-connection.json'
        source=HERE/'ssh-control.py';self.C=types.ModuleType('synthetic_capacity_client');self.C.__file__=str(source)
        with patch.dict(os.environ,{'ERP_RELEASE_CONNECTION_REF':str(ref)}):exec(compile(source.read_bytes(),str(source),'exec'),self.C.__dict__)
        self.job='t45-synthetic-capacity-client';self.cfg={'grantId':'1'*16,'private':'/fixed-original-private','control':'/fixed-original-control','installed':'INSTALLED'}
        self.scope={'jobId':self.job,'taskId':'T45','grantId':'1'*16,'containerId':'c'*64,'sourceCommit':'a'*40,'helperSha256':'d'*64,
          'authority':{'path':'/fixed-original-private/jobs/'+self.job+'/bundle/capacity-input-authority.json','sha256':'e'*64},
          'deadlineAt':int(time.time()*1000)+60000,'process':{'pid':1,'linuxStartTicks':'123','linuxBootId':'0'*8+'-'+'0'*4+'-'+'0'*4+'-'+'0'*4+'-'+'0'*12},
          'targetFingerprint':'f'*64,'producerReviewSha256':'b'*64}
        self.jobs=self.root/'jobs';self.dir=self.jobs/self.job;self.dir.mkdir(parents=True,mode=0o700)
        self.C.JOB_ROOT=self.jobs;self.C.CONTROL=self.root
        history=self.root/'history.json';history.write_text(json.dumps({self.job:{'grantId':'1'*16,'request':{'taskId':'T45'}}}));self.C.HISTORY=history
        self.binding=self.dir/'binding.json';self.private_write(self.binding,{'format':'CAPACITY_FINAL_CLIENT_BINDING_V1','scope':self.scope})
        self.args=type('Args',(),dict(task='T45',job_id=self.job,binding=str(self.binding),action='capacity-final-deliver',phase='CONTENT',input=str(self.dir/'input.json')))()
    def tearDown(self):self.temp.cleanup()
    def private_write(self,path,value):
        path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(self.C.cap_json(value));path.chmod(0o600)
    def payload(self):
        root=self.root/'fixture';root.mkdir(mode=0o700)
        with patch.object(D,'ROOT',root):p,r=CapacityWiring().fixture(root)
        c=r['capacityLaunch'];profile=json.loads((root/'profile.json').read_text())
        fingerprint=hashlib.sha256(self.C.cap_json(c['target'])).hexdigest();self.scope['targetFingerprint']=fingerprint
        c['window']['binding']['targetFingerprint']=fingerprint;profile['binding']['targetFingerprint']=fingerprint
        c['window']['expiresAt']=self.scope['deadlineAt'];profile['expiresAt']=self.scope['deadlineAt']
        c['producer']['args']=['--profile='+hashlib.sha256(self.C.cap_json(profile)).hexdigest()]
        self.private_write(self.binding,{'format':'CAPACITY_FINAL_CLIENT_BINDING_V1','scope':self.scope})
        return {'capacityLaunch':c,'ownerProfile':profile}
    def status(self,ready=None):
        receipts={'gate-ready.json':{'scope':self.scope}}
        value={'jobId':self.job,'jobState':'RUNNING','status':'ORIGINAL_CAPACITY_CHANNEL_STATUS','receipts':receipts,'receiptSha256':{}}
        if ready:
            receipts['content-ready.json']=ready;value['receiptSha256']['content-ready.json']='9'*64
        return value
    def test_content_client_constructs_only_fixed_nonsecret_files_no_dispatch(self):
        from contextlib import redirect_stdout
        import io
        self.private_write(pathlib.Path(self.args.input),self.payload());calls=[]
        def channel(cfg,scope,action,phase=None,packet=None,content_ready_sha=None):
            self.assertEqual(scope,self.scope);calls.append((action,phase,packet));return self.status() if action=='status' else {'jobId':self.job,'status':'STAGED_FOR_ORIGINAL_ROOT_CONTROLLER_NOT_AUTHORIZED_OR_RELEASED'}
        with patch.object(self.C,'capacity_channel',side_effect=channel),patch.object(self.C,'dispatch',side_effect=AssertionError('no dispatcher')),patch.object(self.C,'remote',side_effect=AssertionError('no network')),redirect_stdout(io.StringIO()):self.C.capacity_final(self.cfg,self.args)
        packet=calls[1][2];self.assertEqual(set(packet['files']),set(self.C.CAPACITY_PHASE_FILES['CONTENT']));self.assertEqual(calls[0][0],'status')
        self.assertNotIn('postgres',json.loads(packet['files']['capacity-launch.json']['text']))
    def test_no_approval_without_actual_content_ready_or_external_c_reference(self):
        from contextlib import redirect_stdout
        import io
        self.args.phase='APPROVAL';self.private_write(pathlib.Path(self.args.input),{'approved':True})
        with patch.object(self.C,'capacity_channel',return_value=self.status()) as channel,redirect_stdout(io.StringIO()):
            with self.assertRaises(ValueError):self.C.capacity_final(self.cfg,self.args)
            self.assertEqual(channel.call_count,1)
    def test_existing_c_decision_must_bind_exact_ready_plan_and_identities(self):
        from contextlib import redirect_stdout
        import io
        self.args.phase='APPROVAL';identity={'device':1,'inode':1,'uid':1,'gid':1,'mode':0o600,'bytes':1,'mtimeNs':1,'ctimeNs':1}
        ready={'scope':self.scope,'finalPlanSha256':'8'*64,'finalRuntimeIdentity':identity,'finalProfileIdentity':identity}
        decision={'format':'C_APPROVED_CAPACITY_FINAL_PLAN_V1','scope':self.scope,'contentReadySha256':'9'*64,'finalPlanSha256':'8'*64,
                  'finalRuntimeIdentity':identity,'finalProfileIdentity':identity,'authority':self.scope['authority']}
        file=self.root/'reports/controller/rapid-launch-20261022/synthetic/C-CAPACITY-FINAL-APPROVAL.json';self.private_write(file,decision)
        self.private_write(pathlib.Path(self.args.input),{'decisionReference':{'sourcePath':str(file),'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}})
        result=self.status(ready);calls=[]
        def channel(cfg,scope,action,phase=None,packet=None,content_ready_sha=None):
            calls.append((action,packet));return result if action=='status' else {'jobId':self.job,'status':'STAGED_ONLY'}
        with patch.object(self.C,'capacity_channel',side_effect=channel),redirect_stdout(io.StringIO()):self.C.capacity_final(self.cfg,self.args)
        self.assertEqual(set(calls[1][1]['files']),set(self.C.CAPACITY_PHASE_FILES['APPROVAL']))
        decision['finalPlanSha256']='7'*64;self.private_write(file,decision)
        self.private_write(pathlib.Path(self.args.input),{'decisionReference':{'sourcePath':str(file),'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}})
        with patch.object(self.C,'capacity_channel',return_value=result) as channel,redirect_stdout(io.StringIO()):
            with self.assertRaises(ValueError):self.C.capacity_final(self.cfg,self.args)
            self.assertEqual(channel.call_count,1)
    def test_foreign_scope_expiry_paths_link_secret_and_unknown_result_refuse(self):
        import os,io
        from contextlib import redirect_stdout
        for change in [lambda x:x.update(jobId='foreign'),lambda x:x.update(containerId='bad'),lambda x:x.update(deadlineAt=1),lambda x:x['authority'].update(path='/arbitrary')]:
            v=copy.deepcopy(self.scope);change(v)
            with self.assertRaises(ValueError):self.C.cap_scope(v,self.cfg,self.job)
        payload=self.payload();payload['capacityLaunch']['target']['password']='do-not-upload'
        with self.assertRaises(ValueError):self.C.cap_content(payload,self.scope)
        with self.assertRaises(ValueError):self.C.cap_json_read(b'{"x":1,"x":2}')
        with self.assertRaises(ValueError):self.C.cap_json_read(b'{"x":NaN}')
        with self.assertRaises(ValueError):self.C.capacity_packet('CONTENT',self.scope,{'arbitrary-path':b'{}'})
        linked=self.dir/'link';linked.symlink_to(self.binding)
        with self.assertRaises(ValueError):self.C.cap_local_file(linked,self.job)
        hard=self.dir/'hard';os.link(self.binding,hard)
        with self.assertRaises(ValueError):self.C.cap_local_file(hard,self.job)
        hard.unlink()
        with patch.object(self.C,'capacity_channel',return_value={'jobId':self.job,'jobState':'UNKNOWN','status':'READ_ORIGINAL_RECEIPT_NO_DELIVERY'}) as channel,redirect_stdout(io.StringIO()):
            self.C.capacity_final(self.cfg,self.args);self.assertEqual(channel.call_count,1)
    def test_boot_consumes_three_final_stage_fields_and_exact_relocation(self):
        ref={'path':'/original/final-plan.json','sha256':'a'*64};dp={'runtimeConfiguration':{'identity':{'inode':1}},'capacityHost':{'profile':'owner'}}
        stage={'capacityFinalPlan':ref,'capacityFinalRuntimeIdentity':{'inode':1},'capacityProducer':{'profile':'owner'}};p={'deploymentPlan':ref}
        self.assertTrue(B.capacity_stage_binding(p,dp,stage))
        for key in stage:
            bad=copy.deepcopy(stage);bad[key]={}
            with self.assertRaises(B.Refused):B.capacity_stage_binding(p,dp,bad)
            bad=copy.deepcopy(stage);del bad[key]
            with self.assertRaises(B.Refused):B.capacity_stage_binding(p,dp,bad)
        installed={'deploymentPlan':{'path':'/owner/deployment-plan.json','sha256':'a'*64},'originalReferences':{'deploymentPlan':ref}}
        with patch.object(B,'owner_root',return_value=pathlib.Path('/owner')):
            self.assertTrue(B.capacity_stage_binding(installed,dp,stage))
            installed['deploymentPlan']['path']='/wrong/copy'
            with self.assertRaises(B.Refused):B.capacity_stage_binding(installed,dp,stage)
    def test_submitted_document_is_not_a_trusted_final_approval(self):
        scope=self.scope;identity={'inode':1};ready={'finalPlanSha256':'a'*64,'finalRuntimeIdentity':identity,'finalProfileIdentity':identity}
        decision={'format':'C_APPROVED_CAPACITY_FINAL_PLAN_V1','scope':scope,'contentReadySha256':'b'*64,'finalPlanSha256':'a'*64,
                  'finalRuntimeIdentity':identity,'finalProfileIdentity':identity,'authority':scope['authority']}
        reference={'sourcePath':'/local/C-CAPACITY-FINAL-APPROVAL.json','sha256':D.digest(D.encoded(decision))}
        approval={'format':'CAPACITY_APPROVED_DELIVERY_V1','scope':scope,'decisionReference':reference,'decision':decision,'contentReadySha256':'b'*64,'finalPlanSha256':'a'*64}
        with self.assertRaisesRegex(D.Refused,'ORIGINAL_FINAL_INPUT_AUTHORITY'):D.capacity_verify_final_decision({},scope,ready,'b'*64,approval)
        self.assertTrue(D.capacity_verify_final_decision({},scope,ready,'b'*64,approval,D._CAPACITY_ORIGINAL_OWNER_PROOF))
        approval['decision']['finalPlanSha256']='c'*64
        with self.assertRaises(D.Refused):D.capacity_verify_final_decision({},scope,ready,'b'*64,approval,D._CAPACITY_ORIGINAL_OWNER_PROOF)

    def test_actual_client_packet_consumed_once_by_original_bounded_reader(self):
        payload=self.payload();files=self.C.cap_content(payload,self.scope)
        files['content-manifest.json']=self.C.cap_json({'format':'CAPACITY_CONTENT_MANIFEST_V1','scope':self.scope,
            'files':{n:{'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()} for n,raw in files.items()}})
        packet=self.C.capacity_packet('CONTENT',self.scope,files);directory=self.root/'control';directory.mkdir(mode=0o700)
        for name,raw in files.items():self.private_write(directory/name,self.C.cap_json_read(raw))
        marker=directory/'content.complete';marker.write_bytes(packet['requestSha256'].encode());marker.chmod(0o600)
        class Docker:
            def inspect(self,cid,seconds=3):return {'Id':cid,'State':{'Running':True}}
        import os
        observed,sha=D.capacity_wait_control_packet({},Docker(),self.scope['containerId'],directory,os.getuid(),'CONTENT',self.scope,time.monotonic()+1)
        self.assertEqual(observed,files);self.assertEqual(sha,packet['requestSha256'])
        marker.write_bytes(b'0'*64)
        with self.assertRaises(D.Refused):D.capacity_wait_control_packet({},Docker(),self.scope['containerId'],directory,os.getuid(),'CONTENT',self.scope,time.monotonic()+1)
        compile(self.C.CAPACITY_REMOTE.replace('CONTEXT_LITERAL',repr({'scope':self.scope,'control':'/fixed','action':'status'}),1),'fixed-remote-program','exec')

    def test_content_root_copy_preserves_private_runtime_and_inodes_without_exporting_credentials(self):
        root=self.root/'rootphase';root.mkdir(mode=0o700)
        with patch.object(D,'ROOT',root):
            p,r=CapacityWiring().fixture(root);c=r['capacityLaunch'];profile=json.loads((root/'profile.json').read_text())
            fingerprint=D.digest(D.encoded(c['target']));c['window']['binding']['targetFingerprint']=fingerprint;profile['binding']['targetFingerprint']=fingerprint
            c['producer']['args']=['--profile='+D.digest(D.encoded(profile))]
            path=root/'runtime.json';original={'postgres':r['postgres'],'authentication':{'password':'synthetic-private-only'}}
            path.write_bytes(D.encoded(original));path.chmod(0o600);before=D.file_identity(path);profile_before=D.file_identity(root/'profile.json')
            p['runtimeConfiguration']={'path':str(path),'identity':before};private=root/'inputs-private';private.mkdir(mode=0o700)
            scope={'process':c['process'],'targetFingerprint':fingerprint,'sourceCommit':p['sourceCommit'],'deadlineAt':c['window']['expiresAt']}
            final,ref=D.capacity_install_content(p,scope,{'capacity-launch.json':D.encoded(c),'owner-profile.json':D.encoded(profile)},before,profile_before,private)
            after=D.json_file(path,private=True);self.assertEqual(after['authentication'],original['authentication']);self.assertEqual(before['inode'],D.file_identity(path)['inode'])
            self.assertEqual(profile_before['inode'],D.file_identity(root/'profile.json')['inode']);self.assertEqual(final['runtimeConfiguration']['identity'],D.file_identity(path))
            self.assertNotIn(b'synthetic-private-only',pathlib.Path(ref['path']).read_bytes())
            self.assertNotIn('authentication',final)

    def test_existing_root_grant_frozen_manifest_and_control_owner_are_actual_authority(self):
        import os
        base=self.root/'existing-authority';grant_id=self.cfg['grantId'];job_id=self.job
        private=base/'private'/('grant-'+grant_id)/'jobs'/job_id;control=base/'control'/('grant-'+grant_id)/'jobs'/job_id
        for f in [private,private/'bundle',control,control/'capacity-final']:f.mkdir(parents=True,exist_ok=True,mode=0o700);f.chmod(0o700)
        target={'host':'isolated','port':5432,'database':'isolated','role':'runtime','databaseOid':'1','postmasterStart':'actual-synthetic'}
        authority={'format':'OWNER_CAPACITY_FINAL_INPUT_AUTHORITY_V1','jobId':job_id,'operationId':'one','buildId':'fixed','sourceCommit':'a'*40,
                   'archiveSha256':'2'*64,'target':target,'deadlineAt':self.scope['deadlineAt'],'controlOwnerUid':0,'action':'ONE_FINAL_CAPACITY_PLAN_ONLY'}
        authority_file=private/'bundle/capacity-input-authority.json';self.private_write(authority_file,authority)
        ref={'path':str(authority_file),'sha256':D.digest(authority_file.read_bytes())}
        scope=copy.deepcopy(self.scope);scope.update(authority=ref,targetFingerprint=D.digest(D.encoded(target)),helperSha256=D.file_hash(pathlib.Path(D.__file__)))
        helper=private/'bundle/deploy-candidate.py';helper.write_bytes(pathlib.Path(D.__file__).read_bytes());helper.chmod(0o600)
        manifest={'jobId':job_id,'taskId':'T45','files':[{'name':'capacity-input-authority.json','sha256':ref['sha256']},{'name':'deploy-candidate.py','sha256':scope['helperSha256']}]}
        self.private_write(private/'bundle/bundle-manifest.json',manifest)
        self.private_write(private/'request.json',{'jobId':job_id,'taskId':'T45','grantId':grant_id,'scope':'ERP_EXISTING_TASKS_THROUGH_T51','manifestSha256':D.digest((private/'bundle/bundle-manifest.json').read_bytes())})
        self.private_write(control.parent.parent/'results'/(job_id+'.json'),{'status':'RUNNING','jobId':job_id,'taskId':'T45','grantId':grant_id})
        grant_file=base/'grant.json';grant={'grantId':grant_id,'scope':'ERP_EXISTING_TASKS_THROUGH_T51','revoked':False,'expiresAtEpoch':time.time()+120,
            'private':str(private.parent.parent),'control':str(control.parent.parent),'user':'synthetic-original-owner','humanAuthorization':{'sourceChat':'01a0f6f9-0e2f-7be0-b410-2001c6f81356'}}
        self.private_write(grant_file,grant);original_canonical=D.canonical;original_stat=pathlib.Path.stat
        def canonical(value,*args,**kwargs):
            if str(value).startswith('/usr/local/lib/naijue-erp-night/'):return grant_file
            return original_canonical(value,*args,**kwargs)
        def metadata(path,*args,**kwargs):
            value=original_stat(path,*args,**kwargs)
            if path==grant_file or path==private or path.is_relative_to(private):
                fields=list(value);fields[4]=0;return os.stat_result(fields)
            return value
        account=type('Account',(),{'pw_uid':os.getuid(),'pw_gid':os.getgid()})()
        plan={'operationId':'one','buildId':'fixed'}
        with patch.dict(os.environ,{'ERP_SHARED_TASK_ID':'T45','ERP_SHARED_JOB_DIR':str(private),'ERP_SHARED_CONTROL_DIR':str(control)}),patch.object(D.os,'geteuid',return_value=0),patch.object(D,'canonical',side_effect=canonical),patch.object(pathlib.Path,'stat',metadata),patch.object(D.pwd,'getpwnam',return_value=account):
            proof=D.capacity_original_owner_authority(plan,scope,control/'capacity-final',authority,ref)
            self.assertIs(proof,D._CAPACITY_ORIGINAL_OWNER_PROOF)
            grant['revoked']=True;self.private_write(grant_file,grant)
            with self.assertRaisesRegex(D.Refused,'ACTIVE_HUMAN_GRANT'):D.capacity_original_owner_authority(plan,scope,control/'capacity-final',authority,ref)
            grant['revoked']=False;self.private_write(grant_file,grant)
            bad=copy.deepcopy(scope);bad['helperSha256']='0'*64
            with self.assertRaises(D.Refused):D.capacity_original_owner_authority(plan,bad,control/'capacity-final',authority,ref)


# Dedicated increment: actual local FIFO transport, synthetic metadata adapters,
# no remote Docker/PG calls and no ordinary full-schema replay.
class CapacityQaObserverIncrement(unittest.TestCase):
    def plan(self):
        at=int(time.time()*1000)
        return {'runtimeSelector':'exact26-r1','limits':{'app':{'user':'10001:10001','memoryMiB':128,'cpus':0.5}},
            'images':{'node':{'id':'sha256:20eea9b7258e90078cb24ed89abde93e9e4253416d7304073ae8cb18c35cb77f','nodeVersion':'24.21.0','platform':'linux/amd64'}},
            'names':{'app':'naijue-rewrite-qa897-capacity-e2e-266-ok-app'},'capacityGate':{'deadlineAt':at+3000},
            'capacityQaObserver':{'format':'QA21551_BOUNDED_JOB_STATFS_V1','case':'ok','deadlineAt':at+3000,
                'pg':{'id':D.CAPACITY_QA_PG,'imageId':D.CAPACITY_QA_IMAGE,'pid':2419003,
                      'startedAt':'2026-10-28T08:36:11.455335721Z','restartCount':0},'timeoutSha256':'a'*64}}

    def test_exact_qa_data_and_formal_scope_remain_distinct(self):
        p=self.plan();self.assertEqual(D.capacity_qa_binding(p,files=False),D.CAPACITY_QA_ROOT/'ok/live')
        for mutate in [lambda p:p['capacityQaObserver']['pg'].update(id='f'*64),
                       lambda p:p['limits']['app'].update(user='0:0'),lambda p:p.update(runtimeSelector='exact26-full'),
                       lambda p:p['capacityQaObserver'].update(case='arbitrary'),
                       lambda p:p['capacityQaObserver'].update(deadlineAt=int(time.time()*1000)+240001),
                       lambda p:p['capacityQaObserver'].update(callback='forbidden')]:
            q=copy.deepcopy(p);mutate(q)
            with self.assertRaises(D.Refused):D.capacity_qa_binding(q,files=False)
        self.assertEqual(D.capacity_artifact_root({}),D.ROOT)
        self.assertEqual(D.capacity_artifact_root(p),D.CAPACITY_QA_ROOT/'ok')
        with self.assertRaisesRegex(B.Refused,'EPHEMERAL_QA'):
            B.capacity_stage_binding({},p,{})

    def test_qa_network_cas_has_no_mutating_fallback(self):
        p=self.plan()
        info={'Id':D.CAPACITY_QA_PG,'Image':D.CAPACITY_QA_IMAGE,'State':{'Running':True,'Pid':2419003,'StartedAt':'2026-10-28T08:36:11.455335721Z'},
              'RestartCount':0,'Mounts':[],'HostConfig':{'NetworkMode':'none','PortBindings':{},'Tmpfs':{'/var/lib/postgresql/data':'rw,size=512m'}}}
        docker=unittest.mock.Mock();docker.inspect.return_value=info
        with patch.object(D,'capacity_qa_binding'):
            self.assertEqual(D.capacity_qa_pg_cas(p,docker),['--network','container:'+D.CAPACITY_QA_PG])
            info['HostConfig']['NetworkMode']='bridge'
            with self.assertRaises(D.Refused):D.capacity_qa_pg_cas(p,docker)
        docker.run.assert_not_called()

    def test_native_statfs_waits_for_real_command_exit_and_parses_separate_namespace(self):
        p=self.plan();calls=[]
        def run(args,**kwargs):
            calls.append(args)
            if args[0]=='/usr/bin/docker':
                return types.SimpleNamespace(returncode=0,stderr=b'',stdout=b'mnt:[55]\ndirectory|8|9\n1021994|12|4096\ndirectory|8|9\ndirectory|8|10\n1021994|12|4096\ndirectory|8|10\n')
            return types.SimpleNamespace(returncode=0,stderr=b'',stdout=b'ef53\n')
        directory=types.SimpleNamespace(st_mode=0o40700,st_dev=66,st_ino=99)
        fs=types.SimpleNamespace(f_bavail=100,f_frsize=4096)
        with patch.object(D.subprocess,'run',side_effect=run),patch.object(D.os,'readlink',return_value='mnt:[77]'),patch.object(pathlib.Path,'resolve',lambda p,**kwargs:p),patch.object(pathlib.Path,'lstat',return_value=directory),patch.object(D.os,'statvfs',return_value=fs):
            result=D.capacity_qa_native_observation(p)
            self.assertEqual(result['postgres'],dict(namespace='linux:mnt:[55]',device='8',filesystemType=str(int('1021994',16)),availableBytes=str(12*4096)))
            self.assertEqual(result['backup']['namespace'],'linux:mnt:[77]')
            self.assertEqual(calls[0][:6],['/usr/bin/docker','exec','--user','999:999',D.CAPACITY_QA_PG,'/bin/sh'])
            self.assertIn('--kill-after=0.1s',calls[0][7]);self.assertEqual(calls[0][-1],'a'*64)
        # A timeout never becomes stale/cached capacity; caller must close its own QA.
        with patch.object(D.subprocess,'run',side_effect=D.subprocess.TimeoutExpired('docker',1.5)):
            with self.assertRaises(D.subprocess.TimeoutExpired):D.capacity_qa_native_observation(p)

    def test_real_local_fifo_fragmentation_single_flight_and_joined_close(self):
        import os,threading
        with tempfile.TemporaryDirectory() as tmp:
            live=pathlib.Path(tmp)
            for name,mode in [('request.fifo',0o620),('response.fifo',0o640)]:os.mkfifo(live/name,mode);os.chmod(live/name,mode)
            p=self.plan();observer=D.CapacityQaObserver(p,None,'synthetic')
            seen=[]
            def observe(request):seen.append(request);observer.count+=1;return {'challenge':request['challenge']}
            with patch.object(D,'capacity_qa_binding',return_value=live),patch.object(observer,'check',side_effect=lambda:None),patch.object(observer,'observe',side_effect=observe):
                with observer:
                    response=os.open(live/'response.fifo',os.O_RDONLY|os.O_NONBLOCK)
                    request=os.open(live/'request.fifo',os.O_WRONLY)
                    os.write(request,b'{"challenge":');time.sleep(.01);self.assertEqual(seen,[])
                    os.write(request,b'"fresh"}\n');os.close(request)
                    deadline=time.monotonic()+1;raw=b''
                    while not raw.endswith(b'\n') and time.monotonic()<deadline:
                        try:raw+=os.read(response,4096)
                        except BlockingIOError:pass
                        time.sleep(.002)
                    os.close(response)
                    self.assertEqual(json.loads(raw),{'challenge':'fresh'});self.assertEqual(len(seen),1)
                self.assertFalse(observer.thread.is_alive());self.assertIsNone(observer.fd);self.assertIsNone(observer.failure)

    def test_real_local_fifo_multiple_frames_or_bad_json_refuse_and_join(self):
        import os
        for raw in (b'{}\n{}\n',b'{bad}\n',b'x'*65537):
            with tempfile.TemporaryDirectory() as tmp:
                live=pathlib.Path(tmp)
                for name,mode in [('request.fifo',0o620),('response.fifo',0o640)]:os.mkfifo(live/name,mode);os.chmod(live/name,mode)
                observer=D.CapacityQaObserver(self.plan(),None,'synthetic')
                with patch.object(D,'capacity_qa_binding',return_value=live),patch.object(observer,'check',side_effect=lambda:None),patch.object(observer,'observe') as observe:
                    with self.assertRaisesRegex(D.Refused,'QA_OBSERVER_FAILED'):
                        with observer:
                            fd=os.open(live/'request.fifo',os.O_WRONLY|os.O_NONBLOCK)
                            try:
                                sent=0;deadline=time.monotonic()+1
                                while sent<len(raw) and not observer.stop.is_set() and time.monotonic()<deadline:
                                    try:sent+=os.write(fd,raw[sent:])
                                    except BlockingIOError:time.sleep(.002)
                            finally:os.close(fd)
                            self.assertTrue(observer.stop.wait(1))
                    self.assertFalse(observer.thread.is_alive());self.assertIsNone(observer.fd);observe.assert_not_called()

    def test_profile_branch_is_explicit_and_default_local_profile_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o755)
            with patch.object(D,'ROOT',root):
                p,r=CapacityWiring().fixture(root)
                self.assertIn('unknownBusiness',D.capacity_runtime_configuration(p,r))
                file=pathlib.Path(p['capacityHost']['profile']['hostFile']);profile=json.loads(file.read_text())
                profile['profile']='OWNER_QA_FIFO_STATFS_V1';profile.pop('namespace');profile['ipc']={'request':D.CAPACITY_LIVE+'/request.fifo','response':D.CAPACITY_LIVE+'/response.fifo'}
                file.write_text(json.dumps(profile));p['capacityHost']['profile']['sha256']=hashlib.sha256(file.read_bytes()).hexdigest();r['capacityLaunch']['producer']['args']=['--profile='+p['capacityHost']['profile']['sha256']]
                # Merely selecting FIFO in a profile cannot opt a formal plan into QA.
                with self.assertRaises(D.Refused):D.capacity_runtime_configuration(p,r)


    def test_live_observe_binds_original_request_rejects_replay_and_returns_exact_fresh_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o755)
            with patch.object(D,'ROOT',root),patch.object(D,'capacity_artifact_root',return_value=root),patch.object(D,'capacity_qa_binding',return_value=root/'live'):
                p,r=CapacityWiring().fixture(root);p['capacityQaObserver']=self.plan()['capacityQaObserver'];p['runtimeConfiguration']={'path':str(root/'runtime.json')}
                cap=r['capacityLaunch'];cap['target']=copy.deepcopy(D.CAPACITY_QA_TARGET)
                r['postgres']['target']={'host':'127.0.0.1','port':5432,'database':D.CAPACITY_QA_TARGET['database'],'user':D.CAPACITY_QA_TARGET['role']}
                profile=json.loads(pathlib.Path(p['capacityHost']['profile']['hostFile']).read_text())
                profile.update(profile='OWNER_QA_FIFO_STATFS_V1',target=cap['target'],ipc={'request':D.CAPACITY_LIVE+'/request.fifo','response':D.CAPACITY_LIVE+'/response.fifo'})
                del profile['namespace'];profile['expiresAt']=p['capacityQaObserver']['deadlineAt'];cap['window']['expiresAt']=profile['expiresAt']
                for k in V:
                    namespace='linux:mnt:[55]' if k in ('postgres','wal') else 'linux:mnt:[77]'
                    physical='pg-tmpfs' if k in ('postgres','wal') else 'host-disk'
                    cap['window']['binding']['physicalVolumes'][k]=physical
                    cap['producer']['volumes'][k]={'path':D.CAPACITY_QA_PATHS[k],'physicalVolume':physical,'namespace':namespace}
                    profile['volumes'][k]=dict(cap['producer']['volumes'][k],device='1',filesystemType='2')
                profile['binding']=cap['window']['binding']
                file=pathlib.Path(p['capacityHost']['profile']['hostFile']);file.write_text(json.dumps(profile))
                p['capacityHost']['profile']['sha256']=hashlib.sha256(file.read_bytes()).hexdigest();cap['producer']['args']=['--profile='+p['capacityHost']['profile']['sha256']]
                request={'format':'CAPACITY_LIVE_REQUEST_V1','challenge':'one-live-request','target':cap['target'],'windowToken':cap['window']['token'],
                    'binding':cap['window']['binding'],'volumes':cap['producer']['volumes'],'producerReviewSha256':cap['producer']['reviewSha256'],'requestedAt':int(time.time()*1000)}
                observed={k:{n:profile['volumes'][k][n] for n in ('namespace','device','filesystemType')}|{'availableBytes':'12345'} for k in V}
                observer=D.CapacityQaObserver(p,None,'own')
                with patch.object(observer,'check'),patch.object(D,'json_file',return_value=r),patch.object(D,'capacity_process_tuple',return_value=cap['process']),patch.object(D,'capacity_qa_native_observation',return_value=observed) as native:
                    result=observer.observe(request)
                    self.assertEqual(result['challenge'],request['challenge']);self.assertEqual(result['target'],request['target'])
                    self.assertGreaterEqual(result['collectionStartedAt'],request['requestedAt']);self.assertGreaterEqual(result['collectionFinishedAt'],result['collectionStartedAt'])
                    self.assertEqual(result['volumes'],{k:dict(request['volumes'][k],availableBytes='12345') for k in V})
                    native.assert_called_once_with(p)
                    with self.assertRaises(D.Refused):observer.observe(request)
                    wrong=copy.deepcopy(request);wrong['challenge']='two';wrong['target']['database']='formal'
                    with self.assertRaises(D.Refused):observer.observe(wrong)
                    wrong=copy.deepcopy(request);wrong.update(challenge='three',requestedAt=1)
                    with self.assertRaises(D.Refused):observer.observe(wrong)
                    native.assert_called_once_with(p)
                    observer.count=32;wrong=copy.deepcopy(request);wrong['challenge']='over-limit'
                    with self.assertRaises(D.Refused):observer.observe(wrong)

    def test_missing_original_authority_refuses_before_candidate_creation(self):
        docker=unittest.mock.Mock()
        with patch.object(D,'capacity_qa_original_proof',side_effect=D.Refused('ORIGINAL_AUTHORITY_MISSING')):
            with self.assertRaisesRegex(D.Refused,'ORIGINAL_AUTHORITY'):
                D.create_capacity_qa_gate_app(self.plan(),docker)
        docker.run.assert_not_called()

    def test_qa_builder_only_attaches_existing_pg_namespace_and_exact_ipc(self):
        p=self.plan();p.update(releaseDirectory='/synthetic/ok',runtimeConfiguration={'path':'/synthetic/ok/runtime.json'})
        gate={'hostFifo':'/synthetic/ok/gate.fifo'};docker=unittest.mock.Mock();docker.run.return_value=('f'*64).encode()
        with patch.object(D,'capacity_qa_original_proof'),patch.object(D,'capacity_host_binding'),patch.object(D,'capacity_gate_binding',return_value=gate),patch.object(D,'capacity_artifact_root',return_value=pathlib.Path('/synthetic/ok')),patch.object(D,'canonical'),patch.object(D,'capacity_qa_pg_cas',return_value=['--network','container:'+D.CAPACITY_QA_PG]),patch.object(D,'limits_args',return_value=[]),patch.object(D,'labels',return_value=[]),patch.object(D,'runtime_mount_arguments',return_value=[]),patch.object(D,'capacity_qa_mount_arguments',return_value=D.mount('/synthetic/live',D.CAPACITY_LIVE,False)),patch.object(D,'capacity_gate_arguments',return_value=['--entrypoint','/bin/sh','image']):
            self.assertEqual(D.create_capacity_qa_gate_app(p,docker),'f'*64)
        self.assertEqual(docker.run.call_count,1)
        args=docker.run.call_args.args[0];self.assertEqual(args[args.index('--network')+1],'container:'+D.CAPACITY_QA_PG)
        self.assertEqual(args[args.index('--user')+1],'10001:10001');self.assertNotIn('--init',args);self.assertNotIn('--publish',args)
        self.assertIn('type=bind,src=/synthetic/live,dst='+D.CAPACITY_LIVE,args)
        self.assertTrue(all(v.endswith(',readonly') for v in args if v.startswith('type=bind,') and 'dst='+D.CAPACITY_LIVE not in v))


    def test_ephemeral_controller_keeps_observer_through_ready_and_always_stops_own_candidate(self):
        for fails in (False,True):
            p=self.plan();p.update(releaseDirectory='/synthetic/ok',runtimeConfiguration={'path':'private','identity':{'inode':1}},
                capacityHost={'collector':{'hostFile':'collector'},'profile':{'hostFile':'profile'}},
                runtime26={'review':{'path':'review'},'independentReview':{'path':'independent'}})
            p['capacityGate'].update(hostFifo='fifo')
            order=[];process={'pid':1,'linuxStartTicks':'1','linuxBootId':'a'*36}
            spec={'Config':{'Entrypoint':['/bin/sh'],'Cmd':['-c','body'],'User':'10001:10001'},'HostConfig':{'Init':False,'NetworkMode':'container:'+D.CAPACITY_QA_PG},
                  'Mounts':[dict(Source=a,Destination=b,RW=c) for a,b,c in [('/synthetic/ok/payload','/app',False),('private','/run/naijue-rewrite/runtime.json',False),
                    ('collector',D.CAPACITY_COLLECTOR,False),('profile',D.CAPACITY_PROFILE,False),('review',D.RUNTIME26_REVIEW,False),('independent',D.RUNTIME26_INDEPENDENT,False),
                    ('/synthetic/live',D.CAPACITY_LIVE,True),('fifo',D.CAPACITY_GATE_PATH,False)]]}
            class Observer:
                def __init__(self,*args):pass
                def __enter__(self):order.append('observer-enter');return self
                def __exit__(self,*args):order.append('observer-exit')
            def release(*args):self.assertEqual(order[-1],'observer-enter');order.append('release')
            def ready(*args):
                self.assertEqual(order[-1],'release');order.append('ready')
                if fails:raise D.Refused('PREFLIGHT_UNKNOWN')
                return {'readyz':True}
            def stop(*args):order.append('stopped')
            docker=unittest.mock.Mock();docker.inspect.return_value=spec
            with patch.object(D,'capacity_qa_binding',return_value=pathlib.Path('/synthetic/live')),patch.object(D,'capacity_qa_references'),patch.object(D,'file_identity',return_value={'inode':1}),patch.object(D,'create_capacity_qa_gate_app',return_value='own'),patch.object(D,'assert_own'),patch.object(D,'capacity_gate_arguments',return_value=['--entrypoint','/bin/sh','image','-c','body']),patch.object(D,'capacity_artifact_root',return_value=pathlib.Path('/synthetic/ok')),patch.object(D,'capacity_process_tuple',return_value=process),patch.object(D,'wait_capacity_owner_final',return_value=(p,{'path':'final','sha256':'a'*64})),patch.object(D,'capacity_frozen_identity',return_value={'inode':2}),patch.object(D,'CapacityQaObserver',Observer),patch.object(D,'release_capacity_fifo',side_effect=release),patch.object(D,'capacity_qa_wait_ready',side_effect=ready),patch.object(D,'capacity_gate_stop',side_effect=stop) as stopped,patch.object(D,'capacity_qa_pg_cas') as pg:
                if fails:
                    with self.assertRaisesRegex(D.Refused,'PREFLIGHT_UNKNOWN'):D.run_capacity_qa_gate_controller(p,docker,unittest.mock.Mock())
                else:
                    result=D.run_capacity_qa_gate_controller(p,docker,unittest.mock.Mock());self.assertTrue(result['qaStoppedReadback']);self.assertTrue(result['observerJoined']);self.assertTrue(result['originalPgCasUnchanged'])
                self.assertEqual(order,['observer-enter','release','ready','observer-exit','stopped'])
                stopped.assert_called_once_with(p,docker,'own');pg.assert_called_with(p,docker,closing=True)

    def test_helper_boot_pin_matches_exact_successor(self):
        self.assertEqual(hashlib.sha256((HERE/'deploy-candidate.py').read_bytes()).hexdigest(),B.DEPLOYMENT_CAPACITY_SHA256)

class Exact35ProductionV2Increment(Exact35ReleaseIncrement):
    def production_descriptors(self):
        record,source,program=self.descriptors();t=record['target'];t.update(format='FRESH35_COMBINED_TARGET_BINDING_V2',purpose='PRODUCTION_NEW_EMPTY_EXACT35',startsAt=1793836800000,expiresAt=1793838000000)
        t['proposal'].update(database='production_new35',owner='new35_owner',controller='new35_controller',runtime='new35_runtime',admin='new35_admin',host='127.0.0.1',port=18651,workspaceDirectory='/srv/naijue-erp/new35-install')
        t['ordinary']=dict(connectHost='new35-db',connectPort=5432,serverAddress='172.30.0.4',serverPort=5432,runtimeLoginValidUntil=None,referenceDirectory='/srv/naijue-erp/new35-references')
        record.update(format='FRESH35_COMBINED_INSTALLATION_RECORD_V2');record['transactionReceipt'].update(database=t['proposal']['database'],actor=t['proposal']['owner']);self.rebind(record,program)
        return record,source,program
    def rebind(self,record,program):
        target_sha=self.native_hash(record['target']);record['binding']['targetSha256']=program['targetSha256']=target_sha;program['programSha256']=self.native_hash({k:v for k,v in program.items() if k!='programSha256'});record['programSha256']=program['programSha256']
    def test_v2_exact_native_production_record_and_historical_window_are_accepted(self):
        values=self.production_descriptors();self.assertEqual(D.validate_exact35_installation_data(*values),values[0]['target'])
    def test_v2_no_format_only_or_semantic_target_substitution(self):
        mutations=[lambda t:t.update(purpose='SYNTHETIC'),lambda t:t['proposal'].update(database='synthetic_disguised'),lambda t:t['proposal'].update(runtime=t['proposal']['owner']),lambda t:t['ordinary'].update(connectHost='host bad'),lambda t:t['ordinary'].update(referenceDirectory='/'),lambda t:t['ordinary'].update(runtimeLoginValidUntil='bad'),lambda t:t['physical'].update(databaseOid='0'),lambda t:t['physical'].update(systemIdentifier='7701337335828107278'),lambda t:t['physical'].update(systemIdentifier='18446744073709551616'),lambda t:t['physical'].update(postmasterStart='invalid'),lambda t:t.update(expiresAt=t['startsAt']+1200001)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                record,source,program=self.production_descriptors();mutate(record['target']);self.rebind(record,program)
                with self.assertRaises(D.Refused):D.validate_exact35_installation_data(record,source,program)
    def test_v2_full_runtime_keeps_source_catalog_capacity_and_restore_bindings(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o700)
            with patch.object(D,'ROOT',root):
                p,r,record,manifest,write=self.complete_runtime_fixture(root,self.production_descriptors())
                ordinary=record['target']['ordinary'];target=r['postgres']['target']
                target.update(host=ordinary['connectHost'],port=ordinary['connectPort'])
                r['profile']=D.RELEASE_CONTRACT['exact35']['productionProfile']
                # Reuse the real finite capacity validator, with an exact ordinary
                # endpoint rather than the temporary install endpoint.
                (root/'capacity').mkdir()
                cp,cap=CapacityWiring().fixture(root/'capacity')
                r['capacityLaunch']=cap['capacityLaunch']
                c=r['capacityLaunch'];c['target']=dict(host=target['host'],port=target['port'],database=target['database'],role=target['user'],databaseOid=record['target']['physical']['databaseOid'],postmasterStart=record['target']['physical']['postmasterStart'])
                # Bind the existing finite capacity fixture files.
                p['capacityHost']=cp['capacityHost']
                profile_path=pathlib.Path(p['capacityHost']['profile']['hostFile'])
                profile=json.loads(profile_path.read_text());profile.update(target=c['target'],binding=c['window']['binding'],startsAt=c['window']['startsAt'],expiresAt=c['window']['expiresAt'])
                c['producer']['volumes']['media']['path']=r['productMedia']['root'];profile['volumes']['media']['path']=r['productMedia']['root']
                profile_path.write_text(json.dumps(profile));p['capacityHost']['profile']['sha256']=hashlib.sha256(profile_path.read_bytes()).hexdigest()
                c['producer']['args']=['--profile='+p['capacityHost']['profile']['sha256']]
                with patch.object(D,'runtime35_record',return_value=record):
                    D.validate_runtime35(p,manifest,r)
                    p.update(packReceipt={'path':'pack'},archive={},manifest={},beforeCAS={'services':{}},backupMaxAgeSeconds=60)
                    original_reference=D.reference
                    def entry_reference(ref,*args):
                        if ref is p['packReceipt']:
                            return dict(status='PACKED_AND_EXTRACTED_READBACK_MATCH',archiveExtractions=1,buildId=p['buildId'],sourceCommit=p['sourceCommit'],archive={'sha256':'pack'},manifestSha256='manifest',members=1)
                        if ref is p['backupReceipt']:
                            return dict(status='PASS_FRESH_CURRENT_APP_DB_WAL_MEDIA_CONFIG_PRESERVED',physicalVerifiedOnce=True,mediaAndConfigurationShapesStable=True,databaseFiles=1,walRanges=['synthetic'],finishedAtUtc=D.now())
                        return original_reference(ref,*args)
                    p['archive']['sha256']='pack';p['manifest']['sha256']='manifest'
                    with patch.object(D,'verified_archive',return_value=(manifest,[{}])),patch.object(D,'reference',side_effect=entry_reference),patch.object(D,'file_identity',return_value=p['runtimeConfiguration']['identity']),patch.object(D,'json_file',return_value=r),patch.object(D,'validate_runtime35',side_effect=RuntimeError('EXACT_RECORD_VALIDATOR_REACHED')) as validator:
                        with self.assertRaisesRegex(RuntimeError,'EXACT_RECORD_VALIDATOR_REACHED'):D.validate_references(p)
                        validator.assert_called_once_with(p,manifest,r,False)
                    for change,code in [
                        (lambda q:q.update(profile=D.RELEASE_CONTRACT['exact35']['profile']),'CLOSED_EXACT35_RUNTIME'),
                        (lambda q:q['postgres']['target'].update(host=record['target']['proposal']['host']),'CAPACITY_RUNTIME_TARGET_MISMATCH'),
                        (lambda q:q['capacityLaunch']['target'].update(databaseOid='999'),'SAME_PHYSICAL_CAPACITY_TARGET'),
                        (lambda q:q['capacityLaunch']['window'].update(approved=False),'FRESH_APPROVED_CAPACITY_WINDOW'),
                        (lambda q:q['productMedia'].update(root='/other'),'CAPACITY_MEDIA_ROOT_MISMATCH')]:
                        bad=copy.deepcopy(r);change(bad)
                        with self.subTest(code=code),self.assertRaisesRegex(D.Refused,code):D.validate_runtime35(p,manifest,bad)
                    bad=copy.deepcopy(manifest);bad['graphs']['backend']['inputs']=[]
                    with self.assertRaisesRegex(D.Refused,'BACKEND_GRAPH'):D.validate_runtime35(p,bad,r)
                    coverage=D.reference(p['runtime35']['references']['backupCoverage']);coverage['isolatedRestore']={};write('backupCoverage',coverage)
                    with self.assertRaisesRegex(D.Refused,'RESTORE_COVERAGE'):D.validate_runtime35(p,manifest,r)

    def test_v2_source_program_and_committed_catalog_cannot_be_substituted(self):
        changes=[lambda a:a[0]['binding'].update(sourceSetSha256='0'*64),
                 lambda a:a[1]['currentSourcePins'][0].update(sha256='0'*64),
                 lambda a:a[2]['statements'].append('changed'),
                 lambda a:a[0].update(catalogSpecSha256='0'*64),
                 lambda a:a[0]['transactionReceipt'].update(actor='postgres')]
        for change in changes:
            values=self.production_descriptors();change(values)
            with self.subTest(change=change),self.assertRaises(D.Refused):D.validate_exact35_installation_data(*values)

    def test_v2_mounts_only_exact_record_and_ten_pinned_reference_files_readonly(self):
        import os
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp).resolve();root.chmod(0o700)
            with patch.object(D,'ROOT',root):
                p,_=self.fixture(root);record,source,program=self.production_descriptors()
                reference_root = pathlib.Path(os.environ.get('FRESH35_TEST_REFERENCE_DIRECTORY', HERE.parents[2]/'reference-inputs'))
                # Files are copied only into this synthetic test directory so
                # mutation negatives never alter immutable shared references.
                destination=root/'references';destination.mkdir()
                for name in ['INDEX.json',*D.EXACT35_REFERENCE_INPUTS]:
                    file=destination/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes((reference_root/name).read_bytes())
                record['target']['ordinary']['referenceDirectory']=str(destination);self.rebind(record,program)
                refs=p['runtime35']['references']
                def save(ref,value):
                    data=json.dumps(value).encode();pathlib.Path(ref['path']).write_bytes(data);ref['sha256']=hashlib.sha256(data).hexdigest()
                save(refs['sourceSet'],source);save(refs['program'],program)
                manifest=dict(native35=dict(sourceSetSha256=source['sourceSetSha256'],referenceIndexSha256=hashlib.sha256((destination/'INDEX.json').read_bytes()).hexdigest()))
                p['manifest']=dict(path=str(root/'manifest.json'),sha256='a'*64);save(p['manifest'],manifest)
                original_stat=pathlib.Path.stat
                def root_stat(path,*args,**kwargs):
                    st=original_stat(path,*args,**kwargs)
                    if str(path) in [p['capacityHost']['collector']['hostFile'],p['capacityHost']['profile']['hostFile']]:return st
                    items=list(st);items[4]=0;return os.stat_result(items)
                with patch.object(D,'runtime35_record',return_value=record),patch.object(pathlib.Path,'stat',root_stat):
                    args=D.runtime_mount_arguments(p)
                    values=[args[i+1] for i,x in enumerate(args) if x=='--mount']
                    expected=[D.RELEASE_CONTRACT['exact35']['installationRecord'],*[str(destination/n) for n in ['INDEX.json',*sorted(D.EXACT35_REFERENCE_INPUTS)]]]
                    for name in expected:self.assertEqual(values.count('type=bind,src='+name+',dst='+name+',readonly'),1)
                    self.assertEqual(len([v for v in values if 'dst='+str(destination) in v]),10)
                    self.assertNotIn('type=bind,src='+str(destination)+',dst='+str(destination)+',readonly',values)
                    # Exercise the actual container argv builder, no Docker call.
                    p.update(names={'app':'app'},networks={'front':{'id':'front'},'data':{'id':'data'}},releaseDirectory=str(root/'release'))
                    class Docker:
                        def __init__(self):self.calls=[]
                        def run(self,args):self.calls.append(args);return ('f'*64).encode()
                    docker=Docker()
                    with patch.object(D,'check_production_shared_namespace',return_value=None),patch.object(D,'capacity_gate_binding',return_value={'hostFifo':'/private/fifo'}),patch.object(D,'limits_args',return_value=[]),patch.object(D,'labels',return_value=[]),patch.object(D,'capacity_gate_arguments',return_value=['image','fixed']):D.create_capacity_gate_app(p,docker)
                    for name in expected:self.assertIn('type=bind,src='+name+',dst='+name+',readonly',docker.calls[0])
                    bad=copy.deepcopy(manifest);bad['native35']['sourceSetSha256']='0'*64;save(p['manifest'],bad)
                    with self.assertRaisesRegex(D.Refused,'REFERENCE_BUILD_BINDING'):D.runtime_mount_arguments(p)
                    save(p['manifest'],manifest)
                    file=destination/next(iter(D.EXACT35_REFERENCE_INPUTS));old=file.read_bytes();file.write_bytes(old+b'changed')
                    with self.assertRaisesRegex(D.Refused,'REFERENCE_INPUT_CHANGED'):D.runtime_mount_arguments(p)
                    file.write_bytes(old)
                    index=destination/'INDEX.json';old=index.read_bytes();index.write_bytes(old+b' ')
                    with self.assertRaisesRegex(D.Refused,'REFERENCE_INDEX_CHANGED'):D.runtime_mount_arguments(p)
                    index.write_bytes(old)
                    bad_index=json.loads(old);bad_index[0]['package_path']='delivery/reference-inputs/credentials/secret.json'
                    index.write_text(json.dumps(bad_index));bad=copy.deepcopy(manifest);bad['native35']['referenceIndexSha256']=hashlib.sha256(index.read_bytes()).hexdigest();save(p['manifest'],bad)
                    with self.assertRaisesRegex(D.Refused,'REFERENCE_INDEX_REQUIRED'):D.runtime_mount_arguments(p)
                    index.write_bytes(old);save(p['manifest'],manifest)
                    bad_record=copy.deepcopy(record);bad_record['target']['ordinary']['referenceDirectory']='/arbitrary'
                    with patch.object(D,'runtime35_record',return_value=bad_record),self.assertRaisesRegex(D.Refused,'INSTALLED_TARGET_CHANGED'):D.runtime_mount_arguments(p)
                    file.chmod(0o666)
                    with self.assertRaises(D.Refused):D.runtime_mount_arguments(p)

    def test_v2_does_not_pair_v1_record_with_v2_target(self):
        values=self.production_descriptors();values[0]['format']='FRESH35_COMBINED_INSTALLATION_RECORD_V1'
        with self.assertRaises(D.Refused):D.validate_exact35_installation_data(*values)

if __name__=='__main__':unittest.main()
