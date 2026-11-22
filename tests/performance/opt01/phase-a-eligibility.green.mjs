// Direct AFTER evidence entry remains guarded by the exact formal runtime.
import * as binding from './phase-a-binding.mjs';
import { registerChecks } from './phase-a-eligibility.checks.mjs';
await registerChecks(binding);
