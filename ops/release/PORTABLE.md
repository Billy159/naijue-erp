# Portable release mode

Opt in via `"http":{"originMode":"same-origin","basePath":"/api"}`
and `"assets":{"basePath":"/assets/<buildId>/"}`. The packer retains the
legacy fixed-origin format for previous releases; only portable output omits
`publicOrigin` and adds `originMode` and `assetBasePath`. The tracked archive
reader accepts both exact encodings. Use that change in the independently
reviewed deployment helper before passing the portable bundle to the protected
production consumer. The environment's private runtime origin remains fixed
by the deployment plan.

The portable HTML and resources don't choose a deployment host. The browser
requires its actual HTTPS origin (validated using the platform URL parser);
the API accepts only the configured known environment origin and hosts, not
forwarded headers. The private stage option is limited to the declared
loopback HTTPS host, stage database role and database name, with writes
disabled. Current cookie names/flags/session schema are unchanged. The
snapshot remains `no-store`; exact versioned JS/CSS already use immutable
caching, and the application adds its build identity to accepted responses.

T45 integration must bind the environment-protected runtime config and
manifest mode; compute actual-file pins on the sealed final build side;
feed the authenticated original stage receipt into `qualification.py`;
and independently validate only those pins at startup. The verifier checks
identity and complete sequence, not authenticity (existing independent
issuer/owner must do that). Do not produce expected digests from live files
being judged. Test the upcoming build with the same bundle promoted later,
not a fresh production rebuild. Retain the prior version's assets in the
gateway so a delayed load in a warm page still works.

**End-to-end acceptance not covered by local tests:** keep a single old,
already-authenticated Chrome tab at the stable origin and normal cache.
While stage switches only its isolated route, reload once in that same
tab; compare HTML asset prefix, backend version response, late-loaded page
and actual rows, and confirm the old valid session remains. Then test new
login separately. Do not clear cache, force reload or substitute a new
browser context. The production URL is tested the same way by T45.
Read-only verification/real DB, gateway switch, cache and session continuity
are distinct from the local static build.
