// Runs on an exclusive importer connection. Each committed phase is recoverable
// by replaying the same reviewed sequence and original operation keys.
export async function publishHistoricalDraftBatch(client, steps, sessionToken) {
  if (!Array.isArray(steps) || steps.length < 3) {
    throw new TypeError('Expected a reviewed stage, one or more receives, and publish');
  }

  const reviewed = JSON.stringify(steps);
  const snapshot = JSON.parse(reviewed);
  const receipts = [];
  for (const [index, [, step]] of snapshot.entries()) {
    await client.query('BEGIN');
    let receipt;
    try {
      await client.query('SET LOCAL ROLE erp_unified27_importer_2393dbc6db9581c2');
      const response = await client.query(
        'SELECT naijue_erp.receive_reviewed_historical_draft($1::jsonb, $2::integer, $3::text) AS receipt',
        [reviewed, index, sessionToken],
      );
      receipt = response.rows[0]?.receipt;
      if (response.rows.length !== 1 || receipt?.state !== 'COMMITTED' ||
          receipt.operation_id !== step.operation_id || receipt.batch_id !== step.batch_id) {
        throw new Error('Historical draft publication receipt differs');
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
    // A failed COMMIT acknowledgement leaves the result uncertain. Release
    // this connection in the caller and retry with the original keys.
    await client.query('COMMIT');
    receipts.push(receipt);
  }
  return receipts;
}
