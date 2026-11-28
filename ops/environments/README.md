# Stage isolation configuration

The pinned JSON is the redacted T15 stage Compose template from the handoff,
not a copy of the current server mount. The renderer expands a dedicated
stage cluster and persistent paths from reviewed **observations**. Run locally
to print JSON, not to change a host:

    python3 -B -m ops.environments.stage \
      --template ops/environments/t15-stage.template.json --observations observed.json

For an exact input example see the synthetic observation in
`tests/release-handoff/test_stage_configuration.py`. Supply current trusted
device/inode, actual mount paths, distinct environment/cluster/identity,
networks, effective quota and remaining host resources. Hard limits in the
output are not proof of enforcement; observed quota covers persistent stage
files and the Compose local driver caps container logs separately. Preserve
the old probe instance. The result includes mounts for existing private
secrets only, never their contents. The distinct account and session settings
are a contract for the later runtime/route owner, not auto-generated secrets.

**No auto-start:** `compose` retains the maintenance template wiring. T45
must bind the verified stage-ready app and TLS/NGINX config and confirm
effective disk/cgroup limits, private TLS, no public route, no prod DB or
cookie access, test-account query and durable re-entry on stage restart.
Verify official queries are still available throughout. The renderer itself
does not verify observations, provision tenants, or restore containers.
