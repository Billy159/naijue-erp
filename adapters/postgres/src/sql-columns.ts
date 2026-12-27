/** Transpose fixed-width rows for typed PostgreSQL unnest parameters. */
export function sqlColumns(rows: readonly (readonly unknown[])[]): unknown[][] {
  const width = rows[0]?.length ?? 0;
  if (!width || rows.some(row => row.length !== width)) throw new TypeError("Invalid SQL batch shape");
  return Array.from({ length: width }, (_, i) => rows.map(row => row[i]));
}
