/** Formal AFTER source selection: retain the exact evidence runtime pin. */
import assert from 'node:assert/strict';
import { phaseSourceContext, repository } from './phase-a-source.mjs';
export { repository, phaseSourcePaths, uid, signal, wireSku, skus, response } from './phase-a-source.mjs';

assert.equal(process.version, 'v24.21.0');
export const { phaseSourceRoot, phaseLoad, phaseSourceBinding } = phaseSourceContext(
  process.env.OPT01_PHASE_A_SOURCE_ROOT ?? repository,
  'OPT01_A_AFTER_R2_FINAL_STRING_V2_NOT_C03_BASELINE',
);
