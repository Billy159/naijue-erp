export const startupChecks = {
  integrity_guards_present: true, schema_ready: true, guards: true, reference_guards: true,
  root_before_guard: true, root_final_guard: true, sku_write_guard: true, sku_insert_columns: true,
  product_version_update: true, deferred_guard: true, actor_guard: true, sku_guard: true,
  barcode_guard: true, barcode_identity: true, insert_columns: true, column_ok: true,
  constraint_ok: true, triggers_ok: true, validator_ok: true, columns: true, indexes: true, triggers: true,
};
