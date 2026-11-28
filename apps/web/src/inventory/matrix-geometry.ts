/** The normal workbench includes category by default. Only additional product
 * metadata and the optional size guide need the original wider identity. */
export function inventoryMatrixDimensions(settings: {
  readonly supplier: boolean; readonly fit: boolean; readonly sizeGroup: boolean;
  readonly season: boolean; readonly sizeDescription: boolean;
}) {
  const compact = !settings.supplier && !settings.fit && !settings.sizeGroup && !settings.season && !settings.sizeDescription;
  // Keep the 11 usual size tracks (including 无尺码) within a 1134px compact matrix.
  const fixedColumns = compact ? [126, 74, 150, 76, 70] as const : [300, 116, 152, 76, 70] as const;
  return { compact, fixedColumns, fixedWidth: fixedColumns.reduce((sum, width) => sum + width, 0), minimumSizeWidth: compact ? 58 : 76 };
}
