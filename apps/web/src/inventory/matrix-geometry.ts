export function inventoryMatrixDimensions(settings: {
  readonly supplier: boolean; readonly fit: boolean; readonly sizeGroup: boolean;
  readonly season: boolean; readonly sizeDescription: boolean;
}) {
  const compact = !settings.supplier && !settings.fit && !settings.sizeGroup && !settings.season && !settings.sizeDescription;
  const fixedColumns = [compact ? 148 : 300, 116, 152, 76, 70] as const;
  return { compact, fixedColumns, fixedWidth: fixedColumns.reduce((sum, width) => sum + width, 0), minimumSizeWidth: compact ? 68 : 76 };
}
