export function inventoryMatrixDimensions(settings: {
  readonly supplier: boolean; readonly fit: boolean; readonly sizeGroup: boolean;
  readonly season: boolean; readonly sizeDescription: boolean;
}) {
  const compact = !settings.supplier && !settings.fit && !settings.sizeGroup && !settings.season;
  const fixedColumns = [compact ? 168 : 208, 92, 138, 72, 64] as const;
  return { compact, fixedColumns, fixedWidth: fixedColumns.reduce((sum, width) => sum + width, 0), minimumSizeWidth: 68 };
}
