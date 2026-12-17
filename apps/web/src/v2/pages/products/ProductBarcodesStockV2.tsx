import { useCallback, useEffect, useMemo, useState } from 'react';
import { Dropdown, Menu } from '@arco-design/web-react';
import { BARCODE_SCHEMES } from '../../../../../../packages/application/src/barcode-generation.ts';
import type {
  ProductBarcodeQuery,
  ProductBarcodeQueryResult,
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
import { previewSkuBarcode, resolveColorSwatchHex } from './routes-core.ts';

const sameSpec = (a: ProductBarcodeInput, b: ProductSkuInput) =>
  a.colorId === b.colorId && a.fitId === b.fitId && a.sizeId === b.sizeId;

export interface DraftBarcodeAxes {
  readonly colorIds: readonly string[];
  readonly fitIds: readonly string[];
  readonly sizeIds: readonly string[];
}

export interface DraftBarcodePreviewConfig {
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
  filterColorId?: string | null;
  missingSystemItemCode?: boolean;
  missingDefaultScheme?: boolean;
  onChangeDraft: (rows: ProductBarcodeInput[]) => void;
  generateSkuIds?: readonly string[];
  onChangeGenerateSkuIds?: (ids: string[]) => void;
  preview?: DraftBarcodeAxes;
  previewConfig?: DraftBarcodePreviewConfig;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [selectedSku, setSelectedSku] = useState<ProductSkuInput | null>(null);
  const [modalMode, setModalMode] = useState<'view' | 'old' | 'main'>('view');
  const [inputCode, setInputCode] = useState('');
  const [inputError, setInputError] = useState('');
  const [copiedNotice, setCopiedNotice] = useState('');

  useEffect(() => {
    setPage(1);
  }, [p.filterColorId]);

  const sizeRank = useMemo(() => new Map((p.sizeOrder ?? []).map((id, idx) => [id, idx])), [p.sizeOrder]);
  const allBarcodes = useMemo(() => [...p.barcodes, ...p.draft], [p.barcodes, p.draft]);

  const axes = useMemo(() => {
    if (!p.preview) return null;
    const rawColors = p.filterColorId
      ? p.preview.colorIds.filter(id => id === p.filterColorId)
      : p.preview.colorIds;
    return {
      colors: [...new Set(rawColors)].sort((a, b) => compareZhText(p.names.get(a) ?? a, p.names.get(b) ?? b)),
      fits: [...new Set(p.preview.fitIds)].sort((a, b) => {
        const fa = p.names.get(a) ?? a;
        const fb = p.names.get(b) ?? b;
        const d = fitDisplayRank(fa) - fitDisplayRank(fb);
        return d !== 0 ? d : compareZhText(fa, fb);
      }),
      sizes: [...new Set(p.preview.sizeIds)],
    };
  }, [p.preview, p.filterColorId, p.names]);

  const sortedAllSkus = useMemo(
    () => (axes ? [] : [...p.skus].sort((a, b) => compareBarcodeSpec(a, b, p.names, sizeRank))),
    [axes, p.skus, p.names, sizeRank],
  );

  const visibleSkus = useMemo(
    () => (p.filterColorId ? sortedAllSkus.filter(s => s.colorId === p.filterColorId) : sortedAllSkus),
    [sortedAllSkus, p.filterColorId],
  );

  const fullRawCount = p.preview
    ? new Set(p.preview.colorIds).size * new Set(p.preview.fitIds).size * new Set(p.preview.sizeIds).size
    : sortedAllSkus.length;
  const tooLarge = fullRawCount > PRODUCT_MAINTENANCE_MAX_SKUS;
  const filteredCount = axes ? axes.colors.length * axes.fits.length * axes.sizes.length : visibleSkus.length;
  const total = tooLarge ? 0 : filteredCount;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));

  const previewRows = useMemo<readonly PreviewRow[]>(() => {
    if (!axes || tooLarge || total === 0) return [];
    const start = (currentPage - 1) * pageSize;
    const len = Math.min(pageSize, Math.max(0, total - start));
    return Array.from({ length: len }, (_, offset) => {
      const i = start + offset;
      const colorId = axes.colors[Math.floor(i / (axes.fits.length * axes.sizes.length))]!;
      const fitId = axes.fits[Math.floor(i / axes.sizes.length) % axes.fits.length]!;
      const sizeId = axes.sizes[i % axes.sizes.length]!;
      return { key: `${colorId}:${fitId}:${sizeId}`, colorId, fitId, sizeId };
    });
  }, [axes, tooLarge, total, currentPage, pageSize]);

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
  ], [p.names, p.previewConfig]);

  const skuColumns = useMemo<readonly UiDataColumn<ProductSkuInput>[]>(() => [
    { key: 'color', header: '颜色', headerClassName: 'nj-col-sku-color', className: 'nj-col-sku-color', render: sku => { const label = p.names.get(sku.colorId) ?? sku.colorId; return <span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(label) }} aria-hidden="true" /><span>{label}</span></span>; } },
    { key: 'fit', header: '版型', headerClassName: 'nj-col-sku-fit', className: 'nj-col-sku-fit', render: sku => p.names.get(sku.fitId) ?? sku.fitId },
    { key: 'size', header: '尺码', headerClassName: 'nj-col-sku-size', className: 'nj-col-sku-size', render: sku => p.names.get(sku.sizeId) ?? sku.sizeId },
    {
      key: 'main', header: '当前主条码', headerClassName: 'nj-col-sku-main', className: 'nj-col-sku-main',
      render: sku => {
        const bound = allBarcodes.filter(x => sameSpec(x, sku));
        const main = bound.find(x => x.kind === 'MAIN' && x.enabled) ?? bound.find(x => x.kind === 'MAIN');
        const olds = bound.filter(x => x.kind === 'CONFIRMED_OLD');
        const willGenerate = Boolean(sku.id && selectedGenSet.has(sku.id));
        return (
          <span className="nj-prod-barcode-cell">
            {main ? <span className="nj-prod-mono">{main.barcode}{!main.enabled ? <span className="nj-prod-hint">（停用）</span> : null}</span> : willGenerate ? <UiStatusTag tone="info" label="保存后补生成" /> : <UiStatusTag tone="warning" label="未生成" />}
            {olds.length > 0 ? <button type="button" className="nj-prod-old-badge" onClick={() => { setSelectedSku(sku); setModalMode('view'); }}>含 {olds.length} 条旧码</button> : null}
          </span>
        );
      },
    },
    {
      key: 'ops', header: '更多', headerClassName: 'nj-align-right nj-col-sku-ops', className: 'nj-align-right nj-col-sku-ops',
      render: sku => {
        const bound = allBarcodes.filter(x => sameSpec(x, sku));
        const enabledMain = bound.find(x => x.kind === 'MAIN' && x.enabled);
        const anyMain = enabledMain ?? bound.find(x => x.kind === 'MAIN');
        const canManualMain = Boolean(p.onAddMain && p.canAddMain && sku.id && sku.enabled && !enabledMain);
        const canAddOld = Boolean(p.canSupplement && sku.id);
        return (
          <Dropdown trigger="click" position="br" droplist={<Menu className="nj-theme nj-action-menu">{anyMain ? <Menu.Item key="copy" onClick={() => handleCopyBarcode(anyMain.barcode)}>复制主条码</Menu.Item> : null}<Menu.Item key="view" onClick={() => { setSelectedSku(sku); setModalMode('view'); }}>查看全部条码</Menu.Item>{canAddOld ? <Menu.Item key="old" onClick={() => { setSelectedSku(sku); setInputCode(''); setInputError(''); setModalMode('old'); }}>补充兼容旧码</Menu.Item> : null}{canManualMain ? <Menu.Item key="main" onClick={() => { setSelectedSku(sku); setInputCode(''); setInputError(''); setModalMode('main'); }}>手动指定主码</Menu.Item> : null}</Menu>}>
            <button type="button" className="nj-prod-more-btn" aria-label="更多条码操作">···</button>
          </Dropdown>
        );
      },
    },
  ], [p, allBarcodes, selectedGenSet, handleCopyBarcode]);

  const recordColumns = useMemo<readonly UiDataColumn<ProductBarcodeInput>[]>(() => [
    { key: 'barcode', header: '条码', className: 'nj-prod-mono', render: r => `${r.barcode}${!r.enabled ? '（停用）' : ''}` },
    { key: 'kind', header: '类型', render: r => (r.kind === 'MAIN' ? '主条码' : '历史兼容条码') },
    { key: 'op', header: '操作', headerClassName: 'nj-align-right', className: 'nj-align-right', render: r => (!r.id ? <UiButton type="text" status="danger" onClick={() => p.onChangeDraft(p.draft.filter(x => x !== r))}>移除</UiButton> : <UiButton type="text" onClick={() => handleCopyBarcode(r.barcode)}>复制</UiButton>) },
  ], [p, handleCopyBarcode]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {copiedNotice ? <UiAlertBar tone="success" label="已复制">{copiedNotice}</UiAlertBar> : null}
      {p.onChangeGenerateSkuIds && eligibleIds.length > 0 ? (
        <UiAlertBar tone="warning" label="缺主码" actions={<UiButton type={allEligibleChecked ? 'default' : 'primary'} onClick={() => p.onChangeGenerateSkuIds!(allEligibleChecked ? [] : eligibleIds)}>{allEligibleChecked ? `取消补码 (${eligibleIds.length})` : `一键补生成 (${eligibleIds.length})`}</UiButton>}>
          本款有 {eligibleIds.length} 个规格未生成主条码（不影响已有主条码）{missingPrereqs.length > 0 ? `；请先补填 ${missingPrereqs.join('、')} 后再保存生效。` : '；点右侧按钮后点击「保存修改」即可生成。'}
        </UiAlertBar>
      ) : null}
      {tooLarge ? <UiAlertBar tone="danger" label="超出上限">所选颜色 × 版型 × 尺码组合超出单款规格上限（{PRODUCT_MAINTENANCE_MAX_SKUS}），请减少选择后再保存。</UiAlertBar> : null}
      <div className="nj-prod-table-box">
        {axes ? (
          <UiDataTable<PreviewRow> ariaLabel="待生成规格条码预览" tableClassName="nj-prod-sku-table" rows={previewRows} columns={previewColumns} rowKey={r => r.key} empty={<UiEmpty message="先在上方选择颜色、版型与尺码组，即可实时预览预计生成的主条码。" />} />
        ) : (
          <UiDataTable<ProductSkuInput> ariaLabel="商品规格条码表" tableClassName="nj-prod-sku-table" rows={pageSkus} columns={skuColumns} rowKey={sku => sku.id ?? sku.skuCode} empty={<UiEmpty message="保存规格后即可查看主条码。" />} />
        )}
      </div>
      {total > pageSize ? <UiPagination total={total} current={currentPage} pageSize={pageSize} pageSizes={[20, 50, 100]} unit="条" onPageChange={setPage} onPageSizeChange={s => { if (s === 20 || s === 50 || s === 100) { setPageSize(s); setPage(1); } }} /> : null}
      <UiModal visible={selectedSku !== null} title={modalMode === 'main' ? '手动指定主条码' : modalMode === 'old' ? '补充历史兼容条码' : '查看全部条码'} width={480} onCancel={() => setSelectedSku(null)} footer={modalMode === 'view' ? <UiButton onClick={() => setSelectedSku(null)}>关闭</UiButton> : <><UiButton onClick={() => setSelectedSku(null)}>取消</UiButton><UiButton type="primary" onClick={handleConfirmAdd}>确定</UiButton></>}>
        {modalMode === 'view' ? (
          <div className="nj-prod-table-box"><UiDataTable<ProductBarcodeInput> ariaLabel="当前规格全部条码" rows={selectedRecords} columns={recordColumns} rowKey={r => r.id ?? r.barcode} empty={<UiEmpty message="当前规格暂无条码记录。" />} /></div>
        ) : (
          <div className="td-doc-meta nj-prod-form-surface" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p className="nj-prod-hint">{modalMode === 'main' ? '确认后立即提交该规格的主条码，商品现有资料与条码规则保持不变。' : '添加后会暂存到当前商品，点击「保存修改」后生效，原主条码保持不变。'}</p>
            <div className="nj-prod-field">
              <span className="nj-prod-label"><span>{modalMode === 'main' ? '主条码' : '历史兼容条码'}<i className="nj-prod-req">*</i></span></span>
              <UiFilterInput allowClear={false} value={inputCode} placeholder={modalMode === 'main' ? '请输入主条码' : '请输入需要兼容扫码的旧条码'} onChange={v => { setInputCode(v); setInputError(''); }} onPressEnter={handleConfirmAdd} />
            </div>
            {inputError ? <p className="nj-prod-err-text" role="alert">{inputError}</p> : null}
          </div>
        )}
      </UiModal>
    </div>
  );
}

export function ProductReadOnlyBarcodesPanelV2(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  productId: string;
  reader: NonNullable<ProductFullPageReadOnlyReader['barcodes']> | undefined;
  denied: (err: HttpQueryError) => void;
  filterColorLabel?: string | null;
  onViewScheme?: (schemeId: string) => void;
  onCountChange?: (total: number) => void;
}) {
  const dictReader = useMemo(() => createDictionaryHttpReader(p.http), [p.http]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ProductBarcodeSkuPage | null>(null);
  const [detailSkuId, setDetailSkuId] = useState<string | null>(null);
  const [skuBindings, setSkuBindings] = useState<readonly { id: string; barcode: string; kind: string; enabled: boolean }[]>([]);
  const [skuLoading, setSkuLoading] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState('');

  const [schemeName, setSchemeName] = useState<string | null>(null);
  const [schemeNameErr, setSchemeNameErr] = useState(false);

  const pageQuery = useMemo(
    () => new LatestQuery<ProductBarcodeQuery, ProductBarcodeQueryResult | null>({
      scope: p.scope,
      execute: read => (p.reader ? p.reader.read(read) : Promise.resolve(null)),
    }),
    [p.scope, p.reader],
  );
  useEffect(() => () => pageQuery.dispose(), [pageQuery]);

  const schemeQuery = useMemo(
    () => new LatestQuery<{ readonly schemeId: string }, DictionaryBarcodeScheme | null>({
      scope: p.scope,
      execute: read => dictReader.readBarcodeScheme(read),
    }),
    [p.scope, dictReader],
  );
  useEffect(() => () => schemeQuery.dispose(), [schemeQuery]);

  const skuQuery = useMemo(
    () => new LatestQuery<ProductBarcodeQuery, ProductBarcodeQueryResult | null>({
      scope: p.scope,
      execute: read => (p.reader ? p.reader.read(read) : Promise.resolve(null)),
    }),
    [p.scope, p.reader],
  );
  useEffect(() => () => skuQuery.dispose(), [skuQuery]);

  const loadPage = useCallback(async (nextPage: number, nextSize: 20 | 50 | 100) => {
    if (!p.reader || !p.scope.active) return;
    setLoading(true);
    setError(null);
    try {
      const outcome = await pageQuery.run({ productId: entityId('product', p.productId), view: 'SKU', page: nextPage, pageSize: nextSize });
      if (!p.scope.active) return;
      if (outcome.status === 'success') {
        const res = outcome.data;
        if (res && 'kind' in res) {
          setData(res);
          p.onCountChange?.(res.totalSkus);
        } else {
          setData(null);
        }
      } else if (outcome.status === 'error') {
        if (isAccessDeniedError(outcome.error)) {
          p.denied(outcome.error);
          p.scope.dispose();
        } else {
          setError(readProductsErrorMessage(outcome.error, '条码读取失败'));
        }
      }
    } finally {
      if (p.scope.active && pageQuery.getSnapshot().phase !== 'loading') setLoading(false);
    }
  }, [p.reader, p.scope, p.productId, p.denied, p.onCountChange, pageQuery]);

  useEffect(() => {
    void loadPage(page, pageSize);
  }, [loadPage, page, pageSize]);

  const schemeId = data?.defaultScheme?.state === 'AVAILABLE' ? data.defaultScheme.schemeId : null;

  const loadSchemeName = useCallback(async () => {
    if (!schemeId || !p.scope.active) return;
    setSchemeNameErr(false);
    try {
      const res = await schemeQuery.run({ schemeId });
      if (!p.scope.active) return;
      if (res.status === 'success') setSchemeName(res.data?.name ?? null);
      else if (res.status === 'error') {
        if (isAccessDeniedError(res.error)) p.denied(res.error);
        else setSchemeNameErr(true);
      }
    } catch {
      /* handled via LatestQuery outcome */
    }
  }, [schemeId, p.scope, schemeQuery, p.denied]);

  useEffect(() => {
    setSchemeName(null);
    setSchemeNameErr(false);
    if (schemeId) void loadSchemeName();
  }, [schemeId, loadSchemeName]);

  useEffect(() => {
    if (!detailSkuId || !p.reader || !p.scope.active) { setSkuBindings([]); return; }
    setSkuLoading(true);
    void skuQuery.run({ productId: entityId('product', p.productId), skuId: detailSkuId, page: 1, pageSize: 50 })
      .then(outcome => {
        if (!p.scope.active) return;
        if (outcome.status === 'success' && outcome.data && !('kind' in outcome.data)) {
          setSkuBindings(outcome.data.items);
        }
      })
      .finally(() => {
        if (p.scope.active && skuQuery.getSnapshot().phase !== 'loading') setSkuLoading(false);
      });
  }, [detailSkuId, p.reader, p.scope, p.productId, skuQuery]);

  const handleCopy = useCallback((code: string) => {
    void copyProductCode(code, () => {
      setCopiedNotice(`已复制条码 ${code}`);
      window.setTimeout(() => setCopiedNotice(prev => (prev === `已复制条码 ${code}` ? '' : prev)), 2000);
    });
  }, []);

  const visibleItems = useMemo(() => {
    const rows = data?.items ?? [];
    if (!p.filterColorLabel) return rows;
    return rows.filter(r => r.colorLabel === p.filterColorLabel);
  }, [data?.items, p.filterColorLabel]);

  type SkuRow = ProductBarcodeSkuPage['items'][number];
  const columns = useMemo<readonly UiDataColumn<SkuRow>[]>(() => [
    { key: 'color', header: '颜色', headerClassName: 'nj-col-sku-color', className: 'nj-col-sku-color', render: r => <span className="nj-prod-color-cell">{r.colorLabel ? <span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(r.colorLabel) }} aria-hidden="true" /> : null}<span>{r.colorLabel ?? '—'}</span></span> },
    { key: 'fit', header: '版型', headerClassName: 'nj-col-sku-fit', className: 'nj-col-sku-fit', render: r => r.fitLabel ?? '—' },
    { key: 'size', header: '尺码', headerClassName: 'nj-col-sku-size', className: 'nj-col-sku-size', render: r => r.sizeLabel ?? '—' },
    {
      key: 'main', header: '当前主条码', headerClassName: 'nj-col-sku-main', className: 'nj-col-sku-main',
      render: r => (
        <span className="nj-prod-barcode-cell">
          {r.main ? <span className="nj-prod-mono">{r.main.barcode}{r.main.enabled ? '' : <span className="nj-prod-hint">（停用）</span>}</span> : <UiStatusTag tone="warning" label="未生成" />}
          {r.confirmedOldCount > 0 ? <button type="button" className="nj-prod-old-badge" onClick={() => setDetailSkuId(r.skuId)}>含 {r.confirmedOldCount} 条旧码</button> : null}
        </span>
      ),
    },
    {
      key: 'ops', header: '更多', headerClassName: 'nj-align-right nj-col-sku-ops', className: 'nj-align-right nj-col-sku-ops',
      render: r => (
        <Dropdown trigger="click" position="br" droplist={<Menu className="nj-theme nj-action-menu">{r.main ? <Menu.Item key="copy" onClick={() => handleCopy(r.main!.barcode)}>复制主条码</Menu.Item> : null}<Menu.Item key="view" onClick={() => setDetailSkuId(r.skuId)}>查看全部条码</Menu.Item></Menu>}>
          <button type="button" className="nj-prod-more-btn" aria-label="更多条码操作">···</button>
        </Dropdown>
      ),
    },
  ], [handleCopy]);

  const bindingCols = useMemo<readonly UiDataColumn<{ id: string; barcode: string; kind: string; enabled: boolean }>[]>(() => [
    { key: 'barcode', header: '条码', className: 'nj-prod-mono', render: r => r.barcode },
    { key: 'kind', header: '类型', render: r => `${r.kind === 'MAIN' ? '主条码' : '历史兼容条码'}${!r.enabled ? '（停用）' : ''}` },
    { key: 'copy', header: '操作', headerClassName: 'nj-align-right', className: 'nj-align-right', render: r => <UiButton type="text" onClick={() => handleCopy(r.barcode)}>复制</UiButton> },
  ], [handleCopy]);

  const schemeLabel = data?.defaultScheme?.state === 'AVAILABLE' ? (schemeName ?? (schemeNameErr ? '规则名称读取失败' : '正在读取…')) : data?.defaultScheme?.state === 'NOT_SET' ? '未设置' : '资料未提供';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="nj-prod-sec-head">
        <span className="nj-prod-hint">条码规则：<strong style={{ color: 'var(--nj-color-text)' }}>{schemeLabel}</strong></span>
        <div className="nj-prod-inline-row">
          {schemeNameErr ? <UiButton type="text" className="nj-prod-label-action" onClick={() => void loadSchemeName()}>重试名称</UiButton> : null}
          {schemeId && p.onViewScheme ? <UiButton type="text" className="nj-prod-label-action" onClick={() => p.onViewScheme!(schemeId)}>查看规则</UiButton> : null}
        </div>
      </div>
      {copiedNotice ? <UiAlertBar tone="success" label="已复制">{copiedNotice}</UiAlertBar> : null}
      {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadPage(page, pageSize)}>重试</UiButton>}>{error}</UiAlertBar> : null}
      <div className="nj-prod-table-box">
        <UiDataTable<SkuRow> ariaLabel="商品规格条码只读表" tableClassName="nj-prod-sku-table" rows={visibleItems} columns={columns} rowKey={r => r.skuId} loading={loading} empty={<UiEmpty message="当前没有可展示的主条码记录。" />} />
      </div>
      {data && data.totalSkus > pageSize ? <UiPagination total={data.totalSkus} current={data.page} pageSize={data.pageSize} pageSizes={[20, 50, 100]} unit="条" onPageChange={setPage} onPageSizeChange={s => { if (s === 20 || s === 50 || s === 100) { setPageSize(s); setPage(1); } }} /> : null}
      <UiModal visible={detailSkuId !== null} title="规格全部条码" width={480} onCancel={() => setDetailSkuId(null)} footer={<UiButton onClick={() => setDetailSkuId(null)}>关闭</UiButton>}>
        <div className="nj-prod-table-box"><UiDataTable ariaLabel="规格条码明细" rows={skuBindings} columns={bindingCols} rowKey={r => r.id} loading={skuLoading} empty={<UiEmpty message="该规格暂无条码记录。" />} /></div>
      </UiModal>
    </div>
  );
}
