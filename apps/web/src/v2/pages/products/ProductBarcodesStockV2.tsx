import { useCallback, useEffect, useMemo, useState } from 'react';
import { BARCODE_SCHEMES } from '../../../../../../packages/application/src/barcode-generation.ts';
import type {
  ProductBarcodeDetails,
  ProductBarcodeSkuPage,
} from '../../../../../../packages/application/src/product-details-query-ports.ts';
import { PRODUCT_MAINTENANCE_MAX_SKUS } from '../../../../../../packages/application/src/product-maintenance-validation.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createDictionaryHttpReader } from '../../../product-settings/size-groups/http-reader.ts';
import type { DictionaryBarcodeScheme } from '../../../product-settings/size-groups/contracts.ts';
import { compareBarcodeSpec, compareZhText, fitDisplayRank } from '../../../products/barcode-spec-order.ts';
import type { ProductBarcodeInput, ProductSkuInput } from '../../../products/product-editor-contracts.ts';
import type { ProductFullPageReadOnlyReader } from '../../../products/product-page-contracts.ts';
import type { HttpQueryError, HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiActionMenu,
  UiCellLink,
  UiCheckbox,
  UiFilterSelect,
  UiButton,
  UiDataTable,
  UiEmpty,
  UiFilterInput,
  UiModal,
  UiPagination,
  UiStatusTag,
  type UiDataColumn,
} from '../../ui/index.ts';
import { isAccessDeniedError, readProductsErrorMessage } from './adapters.ts';
import { previewSkuBarcode, resolveColorSwatchHex, matchesBarcodeFilters, type BarcodeFilters } from './routes-core.ts';

const emptyFilters = (): BarcodeFilters => ({ colors: [], fits: [], sizes: [], search: '' });
function BarcodeCopyIcon({ code, onCopied }: { code: string; onCopied?: (code: string) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" className={`nj-prod-copy-icon${copied ? ' is-copied' : ''}`} aria-label={copied ? '已复制主条码' : '复制主条码'} title={copied ? '已复制主条码' : '复制主条码'} onClick={e => {
      e.stopPropagation();
      void copyProductCode(code, (_msg, ok) => { if (!ok) return; setCopied(true); onCopied?.(code); window.setTimeout(() => setCopied(false), 1600); });
    }}>
      {copied
        ? <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
        : <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" /></svg>}
    </button>
  );
}
function BarcodeFilterBar(p: { filter: BarcodeFilters; onChange: (filter: BarcodeFilters) => void; rows: readonly { colorId: string; fitId: string; sizeId: string }[]; names: ReadonlyMap<string, string> }) {
  return <div className="nj-prod-barcode-filters">{([['colors', 'colorId', '颜色'], ['fits', 'fitId', '版型'], ['sizes', 'sizeId', '尺码']] as const).map(([key, axis, label]) => <UiFilterSelect key={key} label={label} placeholder={`全部${label}`} searchPlaceholder={`搜索${label}…`} allLabel={`全部${label}`} value={p.filter[key]} choices={[...new Set(p.rows.map(r => r[axis]))].map(id => ({ value: id, label: p.names.get(id) ?? id }))} onChange={value => p.onChange({ ...p.filter, [key]: value })} />)}
    <UiFilterInput aria-label="搜索条码" placeholder="搜索主条码或历史旧码…" value={p.filter.search} onChange={search => p.onChange({ ...p.filter, search })} /><UiButton onClick={() => p.onChange(emptyFilters())}>重置</UiButton>
  </div>;
}
function BarcodeHeading(p: { total: number; filtered: number; scheme: string; children?: React.ReactNode }) {
  return <div className="td-section-bar"><div className="nj-prod-inline-row"><strong>规格与主条码</strong><span className="td-section-sub">{p.filtered === p.total ? `共 ${p.total} 条` : `筛选 ${p.filtered} / 共 ${p.total} 条`}</span></div><div className="nj-prod-scheme-inline"><span>条码规则：{p.scheme}</span>{p.children}</div></div>;
}
const sameSpec = (a: ProductBarcodeInput, b: ProductSkuInput) =>
  a.colorId === b.colorId && a.fitId === b.fitId && a.sizeId === b.sizeId;

interface DraftBarcodeAxes {
  readonly colorIds: readonly string[];
  readonly fitIds: readonly string[];
  readonly sizeIds: readonly string[];
}

interface DraftBarcodePreviewConfig {
  readonly schemeId: string | null;
  readonly systemItemCode: string | null;
  readonly colorCodes: ReadonlyMap<string, string | null>;
  readonly fitCodes: ReadonlyMap<string, string | null>;
  readonly sizeCodes: ReadonlyMap<string, string | null>;
}

interface PreviewRow {
  readonly key: string;
  readonly colorId: string;
  readonly fitId: string;
  readonly sizeId: string;
}

export function ProductEditorBarcodesPanelV2(p: {
  canSupplement: boolean;
  canAddMain: boolean;
  onAddMain?: (skuId: string, barcode: string) => void;
  skus: readonly ProductSkuInput[];
  barcodes: readonly ProductBarcodeInput[];
  draft: readonly ProductBarcodeInput[];
  names: ReadonlyMap<string, string>;
  sizeOrder?: readonly string[] | undefined;
  schemeLabel: string;
  onChangeScheme: () => void;
  missingSystemItemCode?: boolean;
  missingDefaultScheme?: boolean;
  onChangeDraft: (rows: ProductBarcodeInput[]) => void;
  generateSkuIds?: readonly string[];
  onChangeGenerateSkuIds?: (ids: string[]) => void;
  preview?: DraftBarcodeAxes;
  previewConfig?: DraftBarcodePreviewConfig;
}) {
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<BarcodeFilters>(emptyFilters);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [selectedSku, setSelectedSku] = useState<ProductSkuInput | null>(null);
  const [modalMode, setModalMode] = useState<'view' | 'old' | 'main'>('view');
  const [inputCode, setInputCode] = useState('');
  const [inputError, setInputError] = useState('');
  const [copiedNotice, setCopiedNotice] = useState('');

  const sizeRank = useMemo(() => new Map((p.sizeOrder ?? []).map((id, idx) => [id, idx])), [p.sizeOrder]);
  const allBarcodes = useMemo(() => [...p.barcodes, ...p.draft], [p.barcodes, p.draft]);

  const axes = useMemo(() => {
    if (!p.preview) return null;
    return {
      colors: [...new Set(p.preview.colorIds)].sort((a, b) => compareZhText(p.names.get(a) ?? a, p.names.get(b) ?? b)),
      fits: [...new Set(p.preview.fitIds)].sort((a, b) => {
        const fa = p.names.get(a) ?? a;
        const fb = p.names.get(b) ?? b;
        const d = fitDisplayRank(fa) - fitDisplayRank(fb);
        return d !== 0 ? d : compareZhText(fa, fb);
      }),
      sizes: [...new Set(p.preview.sizeIds)],
    };
  }, [p.preview, p.names]);

  const sortedAllSkus = useMemo(
    () => (axes ? [] : [...p.skus].sort((a, b) => compareBarcodeSpec(a, b, p.names, sizeRank))),
    [axes, p.skus, p.names, sizeRank],
  );

  const visibleSkus = useMemo(() => sortedAllSkus.filter(row => matchesBarcodeFilters(row, allBarcodes.filter(b => sameSpec(b, row)), filter)), [sortedAllSkus, allBarcodes, filter]);
  const fullRawCount = p.preview
    ? new Set(p.preview.colorIds).size * new Set(p.preview.fitIds).size * new Set(p.preview.sizeIds).size
    : sortedAllSkus.length;
  const tooLarge = fullRawCount > PRODUCT_MAINTENANCE_MAX_SKUS;
  const allPreviewRows = useMemo<readonly PreviewRow[]>(() => !axes || tooLarge ? [] : axes.colors.flatMap(colorId => axes.fits.flatMap(fitId => axes.sizes.map(sizeId => ({ key: `${colorId}:${fitId}:${sizeId}`, colorId, fitId, sizeId })))), [axes, tooLarge]);
  const filteredPreview = useMemo(() => allPreviewRows.filter(row => {
    const cfg = p.previewConfig;
    const barcode = cfg ? previewSkuBarcode({ schemeId: cfg.schemeId, systemItemCode: cfg.systemItemCode, colorCode: cfg.colorCodes.get(row.colorId) ?? null, fitCode: cfg.fitCodes.get(row.fitId) ?? null, sizeCode: cfg.sizeCodes.get(row.sizeId) ?? null }) : null;
    return matchesBarcodeFilters(row, barcode ? [{ barcode }] : [], filter);
  }), [allPreviewRows, p.previewConfig, filter]);
  const total = tooLarge ? 0 : axes ? filteredPreview.length : visibleSkus.length;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const previewRows = filteredPreview.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const pageSkus = useMemo(
    () => visibleSkus.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [visibleSkus, currentPage, pageSize],
  );

  const eligibleIds = useMemo(
    () => (p.onChangeGenerateSkuIds && p.canSupplement
      ? sortedAllSkus
        .filter(sku => sku.id && sku.enabled && !allBarcodes.some(x => sameSpec(x, sku) && x.kind === 'MAIN'))
        .map(sku => sku.id!)
      : []),
    [p.onChangeGenerateSkuIds, p.canSupplement, sortedAllSkus, allBarcodes],
  );

  const selectedGenSet = useMemo(() => new Set(p.generateSkuIds ?? []), [p.generateSkuIds]);
  const allEligibleChecked = eligibleIds.length > 0 && eligibleIds.every(id => selectedGenSet.has(id));
  const missingPrereqs = [p.missingSystemItemCode && '系统货号', p.missingDefaultScheme && '条码规则'].filter(Boolean) as string[];
  const selectedRecords = selectedSku ? allBarcodes.filter(x => sameSpec(x, selectedSku)) : [];

  const handleCopyBarcode = useCallback((code: string) => {
    void copyProductCode(code, () => {
      setCopiedNotice(`已复制条码 ${code}`);
      window.setTimeout(() => setCopiedNotice(prev => (prev === `已复制条码 ${code}` ? '' : prev)), 2000);
    });
  }, []);

  const handleConfirmAdd = () => {
    if (!selectedSku?.id) return;
    const trimmed = inputCode.trim();
    if (!trimmed) {
      setInputError('请填写条码。');
      return;
    }
    if (allBarcodes.some(x => x.barcode === trimmed)) {
      setInputError('此条码已在当前商品资料中，请核对原绑定。');
      return;
    }
    if (modalMode === 'main') {
      if (!p.canAddMain || !selectedSku.enabled || allBarcodes.some(x => sameSpec(x, selectedSku) && x.kind === 'MAIN' && x.enabled)) return;
      p.onAddMain?.(selectedSku.id, trimmed);
      setSelectedSku(null);
      return;
    }
    if (!p.canSupplement) return;
    p.onChangeDraft([
      ...p.draft,
      {
        id: null,
        barcode: trimmed,
        colorId: selectedSku.colorId,
        fitId: selectedSku.fitId,
        sizeId: selectedSku.sizeId,
        kind: 'CONFIRMED_OLD',
        schemeId: null,
        enabled: true,
      },
    ]);
    setSelectedSku(null);
  };

  const previewColumns = useMemo<readonly UiDataColumn<PreviewRow>[]>(() => [
    { key: 'color', header: '颜色', headerClassName: 'nj-col-sku-color', className: 'nj-col-sku-color', render: r => { const label = p.names.get(r.colorId) ?? r.colorId; return <span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(label) }} aria-hidden="true" /><span>{label}</span></span>; } },
    { key: 'fit', header: '版型', headerClassName: 'nj-col-sku-fit', className: 'nj-col-sku-fit', render: r => p.names.get(r.fitId) ?? r.fitId },
    { key: 'size', header: '尺码', headerClassName: 'nj-col-sku-size', className: 'nj-col-sku-size', render: r => p.names.get(r.sizeId) ?? r.sizeId },
    {
      key: 'main', header: '预计生成主条码（保存即定稿）', headerClassName: 'nj-col-sku-main', className: 'nj-col-sku-main',
      render: r => {
        const cfg = p.previewConfig;
        const sizeLabel = p.names.get(r.sizeId) ?? '';
        const sizeCode = cfg?.sizeCodes.get(r.sizeId) ?? null;
        if (cfg?.schemeId && cfg.schemeId !== BARCODE_SCHEMES.y2026 && (sizeCode === '900' || sizeLabel === '无尺码')) return <span className="nj-prod-hint">无尺码不生码</span>;
        const predicted = cfg ? previewSkuBarcode({ schemeId: cfg.schemeId, systemItemCode: cfg.systemItemCode, colorCode: cfg.colorCodes.get(r.colorId) ?? null, fitCode: cfg.fitCodes.get(r.fitId) ?? null, sizeCode }) : null;
        if (predicted) return <span className="nj-prod-barcode-cell"><span className="nj-prod-mono" style={{ color: 'var(--nj-color-primary)' }}>{predicted}</span><span className="nj-prod-preview-badge">预览</span></span>;
        if (cfg?.schemeId && cfg.systemItemCode?.trim()) {
          const colorCode = cfg.colorCodes.get(r.colorId)?.trim() ?? '';
          const fitCode = cfg.fitCodes.get(r.fitId)?.trim() ?? '';
          const prefix = cfg.schemeId === BARCODE_SCHEMES.y2026 ? '5' : cfg.schemeId === BARCODE_SCHEMES.y2023 ? '9' : '';
          if (prefix && colorCode && (cfg.schemeId !== BARCODE_SCHEMES.y2026 || /^[0-9]+$/.test(fitCode))) {
            return <span className="nj-prod-barcode-cell"><span className="nj-prod-mono" style={{ color: 'var(--nj-color-primary)' }}>{`${prefix}${cfg.schemeId === BARCODE_SCHEMES.y2026 ? fitCode : ''}${cfg.systemItemCode.trim()}${colorCode}`}<span className="nj-prod-hint"> + 尺码码</span></span><span className="nj-prod-preview-badge">预览</span></span>;
          }
        }
        return <UiStatusTag tone="neutral" label="保存后生成" />;
      },
    },
    { key: 'old', header: '历史兼容条码', render: () => '—' },
    { key: 'ops', header: '操作', headerClassName: 'nj-sticky-action-th nj-col-sku-ops', className: 'nj-sticky-action-td nj-col-sku-ops', render: () => '—' },
  ], [p.names, p.previewConfig]);

  const skuColumns = useMemo<readonly UiDataColumn<ProductSkuInput>[]>(() => [
    ...(eligibleIds.length ? [{ key: 'select', header: <UiCheckbox aria-label="选择全部缺主码规格" checked={allEligibleChecked} onChange={checked => p.onChangeGenerateSkuIds?.(checked ? eligibleIds : [])} />, render: (sku: ProductSkuInput) => sku.id && eligibleIds.includes(sku.id) ? <UiCheckbox aria-label={`补齐 ${sku.skuCode} 主条码`} checked={selectedGenSet.has(sku.id)} onChange={checked => p.onChangeGenerateSkuIds?.(checked ? [...selectedGenSet, sku.id!] : [...selectedGenSet].filter(id => id !== sku.id))} /> : null }] : []),
    { key: 'color', header: '颜色', headerClassName: 'nj-col-sku-color', className: 'nj-col-sku-color', render: sku => { const label = p.names.get(sku.colorId) ?? sku.colorId; return <span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(label) }} aria-hidden="true" /><span>{label}</span></span>; } },
    { key: 'fit', header: '版型', headerClassName: 'nj-col-sku-fit', className: 'nj-col-sku-fit', render: sku => p.names.get(sku.fitId) ?? sku.fitId },
    { key: 'size', header: '尺码', headerClassName: 'nj-col-sku-size', className: 'nj-col-sku-size', render: sku => p.names.get(sku.sizeId) ?? sku.sizeId },
    {
      key: 'main', header: '当前主条码', headerClassName: 'nj-col-sku-main', className: 'nj-col-sku-main',
      render: sku => {
        const bound = allBarcodes.filter(x => sameSpec(x, sku));
        const main = bound.find(x => x.kind === 'MAIN' && x.enabled) ?? bound.find(x => x.kind === 'MAIN');
        const willGenerate = Boolean(sku.id && selectedGenSet.has(sku.id));
        return (
          <span className="nj-prod-barcode-cell">
            {main ? <><span className="nj-prod-mono">{main.barcode}{!main.enabled ? <span className="nj-prod-hint">（停用）</span> : null}</span><BarcodeCopyIcon code={main.barcode} /></> : willGenerate ? <UiStatusTag tone="info" label="保存后补生成" /> : <UiStatusTag tone="warning" label="未生成" />}
          </span>
        );
      },
    },
    { key: 'old', header: '历史兼容条码', render: sku => <span className="nj-prod-mono">{allBarcodes.filter(b => sameSpec(b, sku) && b.kind === 'CONFIRMED_OLD').map(b => b.barcode).join('、') || '—'}</span> },
    {
      key: 'ops', header: '操作', headerClassName: 'nj-sticky-action-th nj-col-sku-ops', className: 'nj-sticky-action-td nj-col-sku-ops',
      render: sku => {
        const bound = allBarcodes.filter(x => sameSpec(x, sku));
        const enabledMain = bound.find(x => x.kind === 'MAIN' && x.enabled);
        const canManualMain = Boolean(p.onAddMain && p.canAddMain && sku.id && sku.enabled && !enabledMain);
        const canAddOld = Boolean(p.canSupplement && sku.id);
        return <UiActionMenu label="操作" buttonType="text" items={[
          { key: 'view', label: '查看/管理历史条码' },
          ...(canAddOld ? [{ key: 'old', label: '补充兼容旧码' }] : []), ...(canManualMain ? [{ key: 'main', label: '手动指定主码' }] : []),
          ...(sku.id && eligibleIds.includes(sku.id) ? [{ key: 'generate', label: '补齐单条主条码' }] : []),
        ]} onSelect={key => { if (key === 'generate' && sku.id) p.onChangeGenerateSkuIds?.([...new Set([...selectedGenSet, sku.id])]); else { setSelectedSku(sku); setModalMode(key === 'old' ? 'old' : key === 'main' ? 'main' : 'view'); setInputCode(''); setInputError(''); } }} />;
      },
    },
  ], [p, allBarcodes, selectedGenSet, handleCopyBarcode, eligibleIds, allEligibleChecked]);

  const recordColumns = useMemo<readonly UiDataColumn<ProductBarcodeInput>[]>(() => [
    { key: 'barcode', header: '条码', className: 'nj-prod-mono', render: r => `${r.barcode}${!r.enabled ? '（停用）' : ''}` },
    { key: 'kind', header: '类型', render: r => (r.kind === 'MAIN' ? '主条码' : '历史兼容条码') },
    { key: 'op', header: '操作', headerClassName: 'nj-align-right', className: 'nj-align-right', render: r => (!r.id ? <UiButton type="text" status="danger" onClick={() => p.onChangeDraft(p.draft.filter(x => x !== r))}>移除</UiButton> : <UiButton type="text" onClick={() => handleCopyBarcode(r.barcode)}>复制</UiButton>) },
  ], [p, handleCopyBarcode]);

  return (
    <div className="nj-prod-barcode-panel">
      <BarcodeHeading total={fullRawCount} filtered={total} scheme={p.schemeLabel}><UiButton type="text" onClick={p.onChangeScheme}>更改</UiButton>{eligibleIds.length ? <UiButton type="text" onClick={() => p.onChangeGenerateSkuIds?.(eligibleIds)}>补齐缺失主条码</UiButton> : null}</BarcodeHeading>
      <BarcodeFilterBar filter={filter} onChange={next => { setFilter(next); setPage(1); }} rows={axes ? allPreviewRows : sortedAllSkus} names={p.names} />
      {copiedNotice ? <UiAlertBar tone="success" label="已复制">{copiedNotice}</UiAlertBar> : null}
      {p.onChangeGenerateSkuIds && eligibleIds.length > 0 ? (
        <UiAlertBar tone="warning" label="缺主码" actions={<UiButton type={allEligibleChecked ? 'default' : 'primary'} onClick={() => p.onChangeGenerateSkuIds!(allEligibleChecked ? [] : eligibleIds)}>{allEligibleChecked ? `取消补码 (${eligibleIds.length})` : `一键补生成 (${eligibleIds.length})`}</UiButton>}>
          本款有 {eligibleIds.length} 个规格未生成主条码（不影响已有主条码）{missingPrereqs.length > 0 ? `；请先补填 ${missingPrereqs.join('、')} 后再保存生效。` : '；点右侧按钮后点击「保存修改」即可生成。'}
        </UiAlertBar>
      ) : null}
      {tooLarge ? <UiAlertBar tone="danger" label="超出上限">所选颜色 × 版型 × 尺码组合超出单款规格上限（{PRODUCT_MAINTENANCE_MAX_SKUS}），请减少选择后再保存。</UiAlertBar> : null}
      <div className="nj-prod-barcode-table">
        {axes ? (
          <UiDataTable<PreviewRow> ariaLabel="待生成规格条码预览" tableClassName="nj-prod-sku-table" rows={previewRows} columns={previewColumns} rowKey={r => r.key} empty={<UiEmpty message="先在上方选择颜色、版型与尺码组，即可实时预览预计生成的主条码。" />} />
        ) : (
          <UiDataTable<ProductSkuInput> ariaLabel="商品规格条码表" tableClassName="nj-prod-sku-table" rows={pageSkus} columns={skuColumns} rowKey={sku => sku.id ?? sku.skuCode} empty={<UiEmpty message="保存规格后即可查看主条码。" />} />
        )}
      </div>
      <UiPagination total={total} current={currentPage} pageSize={pageSize} pageSizes={[20, 50, 100]} unit="条" onPageChange={setPage} onPageSizeChange={s => { if (s === 20 || s === 50 || s === 100) { setPageSize(s); setPage(1); } }} />
      <UiModal visible={selectedSku !== null} title={modalMode === 'main' ? '手动指定主条码' : modalMode === 'old' ? '补充历史兼容条码' : '查看全部条码'} width={480} onCancel={() => setSelectedSku(null)} footer={modalMode === 'view' ? <UiButton onClick={() => setSelectedSku(null)}>关闭</UiButton> : <><UiButton onClick={() => setSelectedSku(null)}>取消</UiButton><UiButton type="primary" onClick={handleConfirmAdd}>确定</UiButton></>}>
        {modalMode === 'view' ? (
          <div className="nj-prod-table-box"><UiDataTable<ProductBarcodeInput> ariaLabel="当前规格全部条码" rows={selectedRecords} columns={recordColumns} rowKey={r => r.id ?? r.barcode} empty={<UiEmpty message="当前规格暂无条码记录。" />} /></div>
        ) : (
          <div className="td-doc-meta nj-prod-form-surface" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p className="nj-prod-hint">{modalMode === 'main' ? '确认后立即提交该规格的主条码，商品现有资料与条码规则保持不变。' : '添加后会暂存到当前商品，点击「保存修改」后生效，原主条码保持不变。'}</p>
            <div className="nj-prod-field">
              <span className="nj-prod-label"><span>{modalMode === 'main' ? '主条码' : '历史兼容条码'}<i className="nj-prod-req">*</i></span></span>
              <UiFilterInput value={inputCode} placeholder={modalMode === 'main' ? '请输入主条码' : '请输入需要兼容扫码的旧条码'} onChange={v => { setInputCode(v); setInputError(''); }} onPressEnter={handleConfirmAdd} />
            </div>
            {inputError ? <p className="nj-prod-err-text" role="alert">{inputError}</p> : null}
          </div>
        )}
      </UiModal>
    </div>
  );
}

export function ProductReadOnlyBarcodesPanelV2(p: {
  scope: ReadScope; http: HttpQueryOptions; productId: string;
  reader: NonNullable<ProductFullPageReadOnlyReader['barcodes']> | undefined;
  denied: (err: HttpQueryError) => void; onViewScheme?: (schemeId: string) => void; onCountChange?: (total: number) => void;
}) {
  const dictReader = useMemo(() => createDictionaryHttpReader(p.http), [p.http]);
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [filter, setFilter] = useState<BarcodeFilters>(emptyFilters);
  const [loading, setLoading] = useState(false), [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ProductBarcodeSkuPage | null>(null);
  const [records, setRecords] = useState<readonly ProductBarcodeDetails[]>([]);
  const [detailSkuId, setDetailSkuId] = useState<string | null>(null), [copiedNotice, setCopiedNotice] = useState('');
  const [schemeName, setSchemeName] = useState<string | null>(null);
  // Read every server page before local filtering/pagination; old-code search includes every binding, not just firstConfirmedOld.
  const pageQuery = useMemo(() => new LatestQuery<{ productId: string }, { skus: ProductBarcodeSkuPage | null; records: ProductBarcodeDetails[] }>({
    scope: p.scope, execute: async read => {
      const reader = p.reader;
      if (!reader) return { skus: null, records: [] };
      const productId = entityId('product', read.parameters.productId);
      async function pages<T>(first: readonly T[], total: number, load: (page: number) => Promise<readonly T[]>) {
        const rows = [...first];
        for (let page = 2; page <= Math.ceil(total / 100); page += 2) {
          const batch = await Promise.all([load(page), page * 100 < total ? load(page + 1) : []]);
          rows.push(...batch[0], ...batch[1]);
        }
        return rows;
      }
      const skuPage = async (page: number) => {
        const res = await reader.read({ ...read, parameters: { productId, view: 'SKU', page, pageSize: 100 } });
        return res && 'kind' in res ? res : null;
      };
      const bindingPage = async (page: number) => {
        const res = await reader.read({ ...read, parameters: { productId, page, pageSize: 100 } });
        return res && !('kind' in res) ? res : null;
      };
      const [skus, records] = await Promise.all([
        skuPage(1).then(async res => {
          if (!res) return null;
          const skus = res.items;
          if (skus.length >= res.totalSkus) return res;
          return { ...res, items: await pages(skus, res.totalSkus, async n => (await skuPage(n))?.items ?? []) };
        }),
        bindingPage(1).then(res => {
          if (!res) return [];
          const records = [...res.items];
          if (records.length >= res.total) return records;
          return pages(records, res.total, async n => (await bindingPage(n))?.items ?? []);
        }),
      ]);
      return { skus, records };
    },
  }), [p.scope, p.reader]);
  useEffect(() => () => pageQuery.dispose(), [pageQuery]);
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    const res = await pageQuery.run({ productId: p.productId });
    if (!p.scope.active) return;
    if (res.status === 'success') { setData(res.data.skus); setRecords(res.data.records); p.onCountChange?.(res.data.skus?.totalSkus ?? 0); }
    else if (res.status === 'error') { if (isAccessDeniedError(res.error)) p.denied(res.error); else setError(readProductsErrorMessage(res.error, '条码读取失败')); }
    if (pageQuery.getSnapshot().phase !== 'loading') setLoading(false);
  }, [pageQuery, p.productId, p.scope, p.denied, p.onCountChange]);
  useEffect(() => { void load(); }, [load]);
  const schemeId = data?.defaultScheme.state === 'AVAILABLE' ? data.defaultScheme.schemeId : null;
  const schemeQuery = useMemo(() => new LatestQuery<{ readonly schemeId: string }, DictionaryBarcodeScheme | null>({ scope: p.scope, execute: read => dictReader.readBarcodeScheme(read) }), [p.scope, dictReader]);
  useEffect(() => () => schemeQuery.dispose(), [schemeQuery]);
  useEffect(() => {
    setSchemeName(null);
    if (schemeId) void schemeQuery.run({ schemeId }).then(res => { if (res.status === 'success') setSchemeName(res.data?.name ?? schemeId); else if (res.status === 'error') { if (isAccessDeniedError(res.error)) p.denied(res.error); else setSchemeName('规则名称读取失败'); } });
  }, [schemeId, schemeQuery, p.denied]);
  const names = useMemo(() => new Map((data?.items ?? []).flatMap(r => [[r.colorId, r.colorLabel ?? r.colorId], [r.fitId, r.fitLabel ?? r.fitId], [r.sizeId, r.sizeLabel ?? r.sizeId]] as [string, string][])), [data]);
  const visibleItems = useMemo(() => (data?.items ?? []).filter(row => matchesBarcodeFilters(row, records.filter(b => b.skuId === row.skuId), filter)), [data, records, filter]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(visibleItems.length / pageSize)));
  const handleCopy = useCallback((code: string) => { void copyProductCode(code, (_msg, ok) => { if (ok) setCopiedNotice(`已复制条码 ${code}`); }); }, []);
  type SkuRow = ProductBarcodeSkuPage['items'][number];
  const columns = useMemo<readonly UiDataColumn<SkuRow>[]>(() => [
    { key: 'color', header: '颜色', headerClassName: 'nj-col-sku-color', className: 'nj-col-sku-color', render: r => <span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(r.colorLabel ?? '') }} />{r.colorLabel ?? '—'}</span> },
    { key: 'fit', header: '版型', render: r => r.fitLabel ?? '—' }, { key: 'size', header: '尺码', render: r => r.sizeLabel ?? '—' },
    { key: 'main', header: '当前主条码', headerClassName: 'nj-col-sku-main', className: 'nj-col-sku-main', render: r => r.main?.barcode ? <span className="nj-prod-barcode-cell"><span className="nj-prod-mono">{r.main.barcode}</span><BarcodeCopyIcon code={r.main.barcode} /></span> : '—' },
    { key: 'old', header: '历史兼容条码', className: 'nj-prod-mono', render: r => records.filter(b => b.skuId === r.skuId && b.kind === 'CONFIRMED_OLD').map(b => b.barcode).join('、') || '—' },
    { key: 'ops', header: '操作', headerClassName: 'nj-sticky-action-th nj-col-sku-ops', className: 'nj-sticky-action-td nj-col-sku-ops', render: r => <UiCellLink onClick={() => setDetailSkuId(r.skuId)}>历史条码</UiCellLink> },
  ], [records]);
  const bindingCols: readonly UiDataColumn<ProductBarcodeDetails>[] = [
    { key: 'barcode', header: '条码', className: 'nj-prod-mono', render: r => r.barcode },
    { key: 'kind', header: '类型', render: r => `${r.kind === 'MAIN' ? '主条码' : '历史兼容条码'}${r.enabled ? '' : '（停用）'}` },
    { key: 'copy', header: '操作', render: r => <UiButton type="text" onClick={() => handleCopy(r.barcode)}>复制</UiButton> },
  ];
  return <div className="nj-prod-barcode-panel">
    <BarcodeHeading total={data?.totalSkus ?? 0} filtered={visibleItems.length} scheme={schemeId ? schemeName ?? '正在读取…' : '未设置'}>{schemeId && p.onViewScheme ? <UiButton type="text" onClick={() => p.onViewScheme?.(schemeId)}>查看规则</UiButton> : null}</BarcodeHeading>
    <BarcodeFilterBar filter={filter} onChange={next => { setFilter(next); setPage(1); }} rows={data?.items ?? []} names={names} />
    {copiedNotice ? <UiAlertBar tone="success" label="已复制">{copiedNotice}</UiAlertBar> : null}
    {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}
    <div className="nj-prod-barcode-table"><UiDataTable<SkuRow> ariaLabel="商品规格条码只读表" tableClassName="nj-prod-sku-table" rows={visibleItems.slice((currentPage - 1) * pageSize, currentPage * pageSize)} columns={columns} rowKey={r => r.skuId} loading={loading} empty={<UiEmpty message="当前没有符合条件的规格。" />} /></div>
    <UiPagination total={visibleItems.length} current={currentPage} pageSize={pageSize} pageSizes={[20, 50, 100]} unit="条" onPageChange={setPage} onPageSizeChange={s => { if (s === 20 || s === 50 || s === 100) { setPageSize(s); setPage(1); } }} />
    <UiModal visible={detailSkuId !== null} title="规格全部条码" width={480} onCancel={() => setDetailSkuId(null)} footer={<UiButton onClick={() => setDetailSkuId(null)}>关闭</UiButton>}><UiDataTable ariaLabel="规格条码明细" rows={records.filter(b => b.skuId === detailSkuId)} columns={bindingCols} rowKey={r => r.id} /></UiModal>
  </div>;
}
