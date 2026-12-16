import { useMemo } from 'react';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import { transferMatrix } from '../../../transfers/matrix.ts';
import { UiAlertBar, UiSizeMatrix, type UiSizeMatrixCellHint, type UiSizeMatrixRow, type UiSizeMatrixSection } from '../../ui/index.ts';
import type {
  DocumentLabelLineInput as V2LabelLineInput,
  DocumentLabelModalRequest as LabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import type { ViewedProductTarget } from './TransferProductSidePanelV2.tsx';

export function TransferReadBodyV2(p: {
  data: TransferDetailDto;
  activeRowKey: string | null;
  canPrintLabels: boolean;
  cellHints?: Readonly<Record<string, Readonly<Record<string, UiSizeMatrixCellHint>>>>;
  onViewProduct: (target: ViewedProductTarget) => void;
  onOpenRowLabel: (req: LabelModalRequest) => void;
}) {
  const { readOnlySections, rowLabelMap } = useMemo(() => {
    const labelMap = new Map<string, { title: string; lines: V2LabelLineInput[] }>();
    const sections = transferMatrix(p.data);
    const mapped: UiSizeMatrixSection[] = sections.map(sec => {
      const sizes = sec.group.members.map(m => ({ id: m.sizeId, name: m.name }));
      const rows: UiSizeMatrixRow[] = sec.rows.map(row => {
        const code = [...new Set(row.lines.map(l => l.snapshot.productCode))].filter(Boolean).join(' / ') || '—';
        const name = [...new Set(row.lines.map(l => l.snapshot.productName))].filter(Boolean).join(' / ') || '—';
        const color = [...new Set(row.lines.map(l => l.snapshot.colorName))].filter(Boolean).join(' / ') || '—';
        const fit = [...new Set(row.lines.map(l => l.snapshot.fitName))].filter(Boolean).join(' / ') || '—';
        const qtyRecord: Record<string, string> = {};
        for (const member of sec.group.members) {
          const sku = row.skus.get(member.sizeId);
          const q = sku ? row.quantities.get(sku.skuId) ?? 0n : 0n;
          qtyRecord[member.sizeId] = q > 0n ? q.toString() : '';
        }
        if (p.data.document.header.status !== 'VOID') {
          labelMap.set(row.key, {
            title: `${code} ${color}/${fit}`,
            lines: row.lines.map(ln => ({
              skuId: ln.skuId,
              productCode: ln.snapshot.productCode ?? code,
              productName: ln.snapshot.productName ?? name,
              colorName: ln.snapshot.colorName ?? color,
              fitName: ln.snapshot.fitName ?? fit,
              sizeName: ln.snapshot.sizeName ?? '',
              quantity: ln.quantity,
            })),
          });
        }
        return {
          key: row.key,
          productId: row.current.productId,
          productCode: code,
          productName: name,
          color,
          fit,
          quantities: qtyRecord,
        };
      });
      return { sizeGroupId: sec.group.sizeGroupId, sizeGroupName: sec.group.name, sizes, rows };
    });
    return { readOnlySections: mapped, rowLabelMap: labelMap };
  }, [p.data]);

  const isVoid = p.data.document.header.status === 'VOID';

  return (
    <>
      <div className="td-doc-meta is-readonly">
        <div className="td-meta-grid-12">
          <div className="td-meta-field td-col-2">
            <span className="td-meta-label">单据日期</span>
            <div className="td-ro-val">{p.data.document.header.businessDate}</div>
          </div>
          <div className="td-meta-field td-col-2">
            <span className="td-meta-label">负责人</span>
            <div className="td-ro-val">{p.data.references.responsibleName ?? '—'}</div>
          </div>
          <div className="td-meta-field td-col-4">
            <span className="td-meta-label">出库仓</span>
            <div className="td-ro-val" title={p.data.references.fromWarehouseName}>{p.data.references.fromWarehouseName}</div>
          </div>
          <div className="td-meta-field td-col-4">
            <span className="td-meta-label">入库仓</span>
            <div className="td-ro-val" title={p.data.references.toWarehouseName}>{p.data.references.toWarehouseName}</div>
          </div>
          <div className="td-meta-field td-col-12">
            <span className="td-meta-label">备注</span>
            <div className={`td-ro-val${p.data.document.header.note?.trim() ? '' : ' is-muted'}`}>
              {p.data.document.header.note?.trim() || '无备注'}
            </div>
          </div>
        </div>
      </div>

      <div className="td-alerts">
        {isVoid ? (
          <UiAlertBar tone="warning" label="已作废">
            {p.canPrintLabels
              ? '此单已作废，仅可查看与打印，不支持修改、审核、导出银泰模版或打印吊牌。'
              : '此单已作废，仅可查看与打印，不支持修改、审核或导出银泰模版。'}
          </UiAlertBar>
        ) : null}
      </div>

      <div className="td-stage">
        <div className="td-matrix-pane">
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>调拨明细</strong>
              {readOnlySections.length > 0 ? <span className="td-section-sub">{readOnlySections.length} 个尺码组</span> : null}
            </div>
          </div>

          <UiSizeMatrix
            editable={false}
            sections={readOnlySections}
            {...(p.cellHints ? { cellHints: p.cellHints } : {})}
            {...(p.activeRowKey ? { activeRowKey: p.activeRowKey } : {})}
            printRowLabelText="吊牌"
            {...(!isVoid && p.canPrintLabels
              ? {
                  onPrintRowLabel: row => {
                    const meta = rowLabelMap.get(row.key);
                    if (meta) p.onOpenRowLabel({ kind: 'row', title: meta.title, sessionScope: row.key, lines: meta.lines });
                  },
                }
              : {})}
            onViewProduct={row => p.onViewProduct({ rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName })}
          />
        </div>
      </div>
    </>
  );
}

