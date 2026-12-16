import { useMemo } from 'react';
import { transferDocumentOutput } from '../../../components/document-output-contracts.ts';
import type { SlipRenderedPage } from '../../../components/slip-print.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import {
  UiFilterInput,
  UiSlipPrintModalShell,
  UiSlipPrintPreview,
  type UiSlipPrintRow,
  type UiSlipPrintSection,
} from '../../ui/index.ts';

function buildTransferSlipSections(pages: readonly SlipRenderedPage[]) {
  return pages.map(pg => {
    const sections: UiSlipPrintSection[] = [];
    let current: { sizeGroupId: string; sizeGroupName: string; sizes: readonly string[]; rows: UiSlipPrintRow[] } | null = null;
    pg.entries.forEach((entry, idx) => {
      if (entry.kind === 'group') {
        current = {
          sizeGroupId: `p${pg.pageIndex}-g${idx}`,
          sizeGroupName: entry.label,
          sizes: entry.sizes,
          rows: [],
        };
        sections.push(current);
        return;
      }
      if (!current) {
        current = {
          sizeGroupId: `p${pg.pageIndex}-head`,
          sizeGroupName: entry.row.groupLabel,
          sizes: pg.headerSizes,
          rows: [],
        };
        sections.push(current);
      }
      current.rows.push({
        key: `p${pg.pageIndex}-r${idx}`,
        seq: entry.seq,
        productCode: entry.row.productCode,
        productName: entry.row.productName,
        spec: entry.row.colorLabel,
        quantities: entry.row.quantities,
        rowTotal: Number(entry.row.rowQuantity) || 0,
      });
    });
    return { page: pg, sections };
  });
}

export function TransferSlipPrintModalV2(p: {
  visible: boolean;
  detail: TransferDetailDto | null;
  onClose: () => void;
}) {
  const output = useMemo(() => (p.visible && p.detail ? transferDocumentOutput(p.detail) : null), [p.visible, p.detail]);
  const resetKey = `${p.detail?.document.header.id ?? ''}:${p.detail?.document.header.version ?? 0}`;

  return (
    <UiSlipPrintModalShell
      visible={p.visible}
      modalTitle="调拨单打印预览"
      iframeTitle="调拨单打印内容"
      output={output}
      resetKey={resetKey}
      rowsPerPageField="transferRowsPerPage"
      maxRowsPerPage={20}
      customSettingsHeading="4. 单据抬头"
      renderCustomSettings={(config, patchConfig) => (
        <UiFilterInput
          value={config.transferTitle}
          onChange={transferTitle => patchConfig({ transferTitle })}
          allowClear
          aria-label="调拨单抬头"
        />
      )}
      renderPages={({ slip, pages, config, title, voidBanner, metaItems }) => {
        const renderedPages = buildTransferSlipSections(pages);
        return renderedPages.length === 0 ? (
          <UiSlipPrintPreview
            title={title}
            meta={metaItems}
            sections={[]}
            totalQuantity={Number(slip.totalQuantity) || 0}
            {...(slip.transfer?.summaryText ? { summaryText: slip.transfer.summaryText } : {})}
            {...(voidBanner ? { voidNotice: voidBanner } : {})}
            rowsPerPage={config.transferRowsPerPage}
            offsetXMm={config.offsetXMm}
            offsetYMm={config.offsetYMm}
          />
        ) : (
          renderedPages.map(({ page: pg, sections }) => (
            <UiSlipPrintPreview
              key={pg.pageIndex}
              title={title}
              meta={metaItems}
              sections={sections}
              pageNumber={pg.pageIndex + 1}
              totalPages={pg.totalPages}
              pageTotalQuantity={Number(pg.pageQuantity) || 0}
              totalQuantity={Number(slip.totalQuantity) || 0}
              showDocumentFooter={pg.isLastPage}
              {...(pg.isLastPage && slip.transfer?.summaryText ? { summaryText: slip.transfer.summaryText } : {})}
              {...(voidBanner ? { voidNotice: voidBanner } : {})}
              rowsPerPage={Math.max(config.transferRowsPerPage, pg.entries.length)}
              offsetXMm={config.offsetXMm}
              offsetYMm={config.offsetYMm}
            />
          ))
        );
      }}
      onClose={p.onClose}
    />
  );
}
