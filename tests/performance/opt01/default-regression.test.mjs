/** Current repository, synthetic correctness only. Never loads formal evidence
 * entry points, accepts an external source root, or emits a performance result. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { phaseSourceContext, repository } from './phase-a-source.mjs';
import { registerChecks as protocol } from './phase-a-protocol.checks.mjs';
import { registerChecks as eligibility } from './phase-a-eligibility.checks.mjs';
import { registerChecks as capacity } from './phase-a-capacity.checks.mjs';

const currentRepository = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const binding = phaseSourceContext(currentRepository, 'OPT01_A_SYNTHETIC_DEFAULT_REGRESSION_NOT_FORMAL_EVIDENCE');
assert.equal(path.resolve(repository), currentRepository, 'Default regression entry must belong to this repository');
assert.equal(binding.phaseSourceRoot, currentRepository, 'Default regression entry must test this repository');

await protocol(binding);
await eligibility(binding);
await capacity(binding);
