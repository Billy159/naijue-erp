import { useEffect, useMemo } from 'react';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { computeSalesDetailStockCells, computeSalesMatrixStockCells, type SalesStockSnapshot } from './sales-drawer-helpers.ts';
import { type V2SalesSession } from './session.ts';
import type { SalesMatrixSnapshot } from './sales-matrix-operations.ts';

export function useSalesDrawerStock(
  visible: boolean, activeMatrix: boolean, session: V2SalesSession,
  matrixState: SalesMatrixSnapshot, data: SalesDetailDto | null | undefined,
  restrictSpecialApprove: boolean, stockSnap: SalesStockSnapshot | null,
  setStockSnap: (snapshot: SalesStockSnapshot | null) => void,
) {
  const { scope } = session;
  const stockLookupTarget = useMemo(() => {
    if (!visible) return null;
    if (activeMatrix) {
      const whId = matrixState.draft.warehouse?.id ?? null;
      if (!whId) return null;
      const skuSet = new Set<string>();
      for (const row of matrixState.draft.rows) {
        const sku = row.color && row.fit && row.size
          ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id) ?? null
          : null;
        const skuId = sku?.id ?? (row.size ? row.sourceLineBySize[row.size.id]?.skuId ?? null : null);
        if (skuId) skuSet.add(skuId);
      }
      const skuIds = [...skuSet].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    if (data && data.document.header.status === 'DRAFT' && data.document.header.warehouseId) {
      const whId = data.document.header.warehouseId;
      const skuIds = [...new Set(data.document.lines.map(l => l.skuId))].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    return null;
  }, [visible, activeMatrix, matrixState.draft.warehouse?.id, matrixState.draft.rows, data]);

  useEffect(() => {
    if (!stockLookupTarget || !scope.active) {
      setStockSnap(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const allBalances: Record<string, string> = {};
          let allowNeg = false;
          for (let i = 0; i < stockLookupTarget.skuIds.length; i += 200) {
            const chunk = stockLookupTarget.skuIds.slice(i, i + 200).map(id => entityId('sku', id));
            const res = await session.current.readWarehouseStock(
              { warehouseId: entityId('warehouse', stockLookupTarget.warehouseId), skuIds: chunk },
              AbortSignal.any([scope.signal, ctrl.signal]),
            );
            allowNeg = res.allowNegativeStock;
            Object.assign(allBalances, res.balances);
          }
          if (!ctrl.signal.aborted && scope.active) {
            setStockSnap({ warehouseId: stockLookupTarget.warehouseId, allowNegativeStock: allowNeg, balances: allBalances });
          }
        } catch {
          // Non-blocking hint; server approval remains authoritative
        }
      })();
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [stockLookupTarget?.key, scope, session.current]);

  const stockCellsByRowId = useMemo(() => {
    const activeWhId = matrixState.draft.warehouse?.id ?? null;
    if (!activeMatrix || !stockSnap || !activeWhId || stockSnap.warehouseId !== activeWhId) return undefined;
    return computeSalesMatrixStockCells(matrixState.draft.rows, stockSnap, restrictSpecialApprove);
  }, [activeMatrix, stockSnap, matrixState.draft.warehouse?.id, matrixState.draft.rows, restrictSpecialApprove]);

  const stockCellsByLineId = useMemo(() => {
    if (activeMatrix || !data || data.document.header.status !== 'DRAFT' || !stockSnap || stockSnap.warehouseId !== data.document.header.warehouseId) return undefined;
    return computeSalesDetailStockCells(data.document.lines, stockSnap, restrictSpecialApprove);
  }, [activeMatrix, data, stockSnap, restrictSpecialApprove]);

  return { stockCellsByRowId, stockCellsByLineId };
}
