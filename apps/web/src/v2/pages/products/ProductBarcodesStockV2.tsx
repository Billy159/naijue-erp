import { useCallback, useEffect, useMemo, useState } from 'react';
import { Input } from '@arco-design/web-react';
import type {
  ProductBarcodeQuery,
  ProductBarcodeQueryResult,
  ProductBarcodeSkuPage,
  ProductStockOverviewItem,
  ProductStockOverviewQuery,
  ProductStockOverviewResult,
} from '../../../../../../packages/application/src/product-details-query-ports.ts';
import { PRODUCT_MAINTENANCE_MAX_SKUS } from '../../../../../../packages/application/src/product-maintenance-validation.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { Selection } from '../../../inventory/contracts.ts';
import { formatQuantity } from '../../../inventory/model.ts';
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
  UiCellLink,
  UiCheckbox,
  UiDataTable,
  UiEmpty,
  UiModal,
  UiPagination,
  UiStatusTag,
  type UiDataColumn,
} from '../../ui/index.ts';
import { isAccessDeniedError, readProductsErrorMessage } from './adapters.ts';

const sameSpec = (a: ProductBarcodeInput, b: ProductSkuInput) =>
  a.colorId === b.colorId && a.fitId === b.fitId && a.sizeId === b.sizeId;

export interface DraftBarcodeAxes {
  readonly colorIds: readonly string[];
  readonly fitIds: readonly string[];
  readonly sizeIds: readonly string[];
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
  missingSystemItemCode?: boolean;
  missingDefaultScheme?: boolean;
  onChangeDraft: (rows: ProductBarcodeInput[]) => void;
  generateSkuIds?: readonly string[];
  onChangeGenerateSkuIds?: (ids: string[]) => void;
  preview?: DraftBarcodeAxes;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [selectedSku, setSelectedSku] = useState<ProductSkuInput | null>(null);
  const [modalMode, setModalMode] = useState<'view' | 'old' | 'main'>('view');
  const [inputCode, setInputCode] = useState('');
  const [inputError, setInputError] = useState('');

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

  const sortedSkus = useMemo(
    () => (axes ? [] : [...p.skus].sort((a, b) => compareBarcodeSpec(a, b, p.names, sizeRank))),
    [axes, p.skus, p.names, sizeRank],
  );

  const rawCount = axes ? axes.colors.length * axes.fits.length * axes.sizes.length : sortedSkus.length;
  const tooLarge = rawCount > PRODUCT_MAINTENANCE_MAX_SKUS;
  const total = tooLarge ? 0 : rawCount;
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
    () => sortedSkus.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [sortedSkus, currentPage, pageSize],
  );

  const eligibleIds = useMemo(
    () => (p.onChangeGenerateSkuIds && p.canSupplement
      ? sortedSkus
        .filter(sku => sku.id && sku.enabled && !allBarcodes.some(x => sameSpec(x, sku) && x.kind === 'MAIN'))
        .map(sku => sku.id!)
      : []),
    [p.onChangeGenerateSkuIds, p.canSupplement, sortedSkus, allBarcodes],
  );

  const selectedGenSet = useMemo(() => new Set(p.generateSkuIds ?? []), [p.generateSkuIds]);
  const allEligibleChecked = eligibleIds.length > 0 && eligibleIds.every(id => selectedGenSet.has(id));
  const missingPrereqs = [p.missingSystemItemCode && '系统货号（左侧基础资料）', p.missingDefaultScheme && '主条码默认方案'].filter(Boolean) as string[];
  const selectedRecords = selectedSku ? allBarcodes.filter(x => sameSpec(x, selectedSku)) : [];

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
    { key: 'color', header: '颜色', render: r => p.names.get(r.colorId) ?? r.colorId },
    { key: 'fit', header: '版型', render: r => p.names.get(r.fitId) ?? r.fitId },
    { key: 'size', header: '尺码', render: r => p.names.get(r.sizeId) ?? r.sizeId },
    { key: 'main', header: '当前主条码', render: () => <UiStatusTag tone="neutral" label="保存后生成" /> },
    { key: 'old', header: '历史 / 兼容条码', render: () => <span className="nj-prod-hint">—</span> },
  ], [p.names]);

  const skuColumns = useMemo<readonly UiDataColumn<ProductSkuInput>[]>(() => {
    const cols: UiDataColumn<ProductSkuInput>[] = [
      { key: 'color', header: '颜色', render: sku => p.names.get(sku.colorId) ?? sku.colorId },
      { key: 'fit', header: '版型', render: sku => p.names.get(sku.fitId) ?? sku.fitId },
      { key: 'size', header: '尺码', render: sku => p.names.get(sku.sizeId) ?? sku.sizeId },
      {
        key: 'main',
        header: '当前主条码',
        className: 'nj-prod-mono',
        render: sku => {
          const bound = allBarcodes.filter(x => sameSpec(x, sku));
          const main = bound.find(x => x.kind === 'MAIN' && x.enabled) ?? bound.find(x => x.kind === 'MAIN');
          return main ? (
            <>
              {main.barcode}
              {!main.enabled ? <span className="nj-prod-hint">（停用）</span> : null}
            </>
          ) : (
            <UiStatusTag tone="warning" label="未生成" />
          );
        },
      },
      {
        key: 'old',
        header: '历史 / 兼容条码',
        className: 'nj-prod-mono',
        render: sku => {
          const olds = allBarcodes.filter(x => sameSpec(x, sku) && x.kind === 'CONFIRMED_OLD');
          return (
            <span className="nj-prod-inline-row" style={{ gap: 4 }}>
              <span>{olds[0]?.barcode ?? '—'}</span>
              {olds.length > 1 ? (
                <UiCellLink onClick={() => { setSelectedSku(sku); setModalMode('view'); }}>+{olds.length - 1} 更多</UiCellLink>
              ) : null}
            </span>
          );
        },
      },
    ];
    if (p.onChangeGenerateSkuIds) {
      cols.push({
        key: 'gen',
        header: '补主码',
        render: sku => {
          const bound = allBarcodes.filter(x => sameSpec(x, sku));
          const main = bound.find(x => x.kind === 'MAIN');
          const canCheckGen = Boolean(p.canSupplement && sku.id && sku.enabled && !main);
          return (
            <UiCheckbox
              disabled={!canCheckGen}
              checked={Boolean(sku.id && selectedGenSet.has(sku.id))}
              onChange={checked => {
                if (!sku.id) return;
                const prev = p.generateSkuIds ?? [];
                p.onChangeGenerateSkuIds!(checked ? [...prev, sku.id] : prev.filter(id => id !== sku.id));
              }}
            />
          );
        },
      });
    }
    cols.push({
      key: 'ops',
      header: '操作',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right',
      render: sku => {
        const bound = allBarcodes.filter(x => sameSpec(x, sku));
        const enabledMain = bound.find(x => x.kind === 'MAIN' && x.enabled);
        return (
          <div className="nj-prod-inline-row" style={{ justifyContent: 'flex-end', gap: 10 }}>
            <UiCellLink onClick={() => { setSelectedSku(sku); setModalMode('view'); }}>查看</UiCellLink>
            <UiCellLink
              disabled={!p.canSupplement || !sku.id}
              title={!p.canSupplement ? '当前无保存权限' : !sku.id ? '请先保存后再补旧码' : '补充历史/兼容条码，不替换主码'}
              onClick={() => { setSelectedSku(sku); setInputCode(''); setInputError(''); setModalMode('old'); }}
            >
              补旧码
            </UiCellLink>
            {p.onAddMain ? (
              <UiCellLink
                disabled={!p.canAddMain || !sku.id || !sku.enabled || Boolean(enabledMain)}
                title={!p.canAddMain ? '请先保存或放弃当前修改，并确认已有默认方案' : undefined}
                onClick={() => { setSelectedSku(sku); setInputCode(''); setInputError(''); setModalMode('main'); }}
              >
                指定主码
              </UiCellLink>
            ) : null}
          </div>
        );
      },
    });
    return cols;
  }, [p, allBarcodes, selectedGenSet]);

  const recordColumns = useMemo<readonly UiDataColumn<ProductBarcodeInput>[]>(() => [
    { key: 'barcode', header: '条码', className: 'nj-prod-mono', render: r => `${r.barcode}${!r.enabled ? '（停用）' : ''}` },
    { key: 'kind', header: '类型', render: r => (r.kind === 'MAIN' ? '主条码' : '已确认旧条码') },
    {
      key: 'op',
      header: '操作',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right',
      render: r => (!r.id ? (
        <UiButton type="text" status="danger" onClick={() => p.onChangeDraft(p.draft.filter(x => x !== r))}>移除</UiButton>
      ) : '—'),
    },
  ], [p]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="nj-prod-sec-head">
        <span className="nj-prod-hint">
          {axes
            ? '新建商品保存后将按所选方案自动生成各规格主条码。'
            : '历史商品条码已定稿不自动重算；勾选补码只给无主码的已启用规格补生成，不覆盖已有主码。'}
        </span>
        {p.onChangeGenerateSkuIds && eligibleIds.length > 0 ? (
          <UiButton
            type={allEligibleChecked ? 'secondary' : 'primary'}
            onClick={() => p.onChangeGenerateSkuIds!(allEligibleChecked ? [] : eligibleIds)}
          >
            {allEligibleChecked ? '取消全选补码' : `一键勾选缺码规格（${eligibleIds.length}）`}
          </UiButton>
        ) : null}
      </div>

      {p.onChangeGenerateSkuIds && eligibleIds.length > 0 && missingPrereqs.length > 0 ? (
        <UiAlertBar tone="warning" label="补码提醒">
          当前缺少 {missingPrereqs.join('、')}，请先补填后再勾选补码保存，才能生成主条码。
        </UiAlertBar>
      ) : null}

      {tooLarge ? (
        <UiAlertBar tone="danger" label="超出上限">
          所选颜色 × 版型 × 尺码组合超出单款规格上限（{PRODUCT_MAINTENANCE_MAX_SKUS}），请减少选择后再保存。
        </UiAlertBar>
      ) : null}

      <div className="nj-prod-table-box">
        {axes ? (
          <UiDataTable<PreviewRow>
            ariaLabel="待生成规格条码预览"
            rows={previewRows}
            columns={previewColumns}
            rowKey={r => r.key}
            empty={<UiEmpty message="先在上方选择颜色、版型与尺码组，即可预览待生成规格。" />}
          />
        ) : (
          <UiDataTable<ProductSkuInput>
            ariaLabel="商品规格条码表"
            rows={pageSkus}
            columns={skuColumns}
            rowKey={sku => sku.id ?? sku.skuCode}
            empty={<UiEmpty message="保存规格后即可查看和补齐条码。" />}
          />
        )}
      </div>

      {total > pageSize ? (
        <UiPagination
          total={total}
          current={currentPage}
          pageSize={pageSize}
          pageSizes={[20, 50, 100]}
          unit="条"
          onPageChange={setPage}
          onPageSizeChange={s => { if (s === 20 || s === 50 || s === 100) { setPageSize(s); setPage(1); } }}
        />
      ) : null}

      <UiModal
        visible={selectedSku !== null}
        title={modalMode === 'main' ? '指定主条码' : modalMode === 'old' ? '补充历史 / 兼容条码' : '查看全部条码'}
        width={480}
        onCancel={() => setSelectedSku(null)}
        footer={
          modalMode === 'view' ? (
            <UiButton onClick={() => setSelectedSku(null)}>关闭</UiButton>
          ) : (
            <>
              <UiButton onClick={() => setSelectedSku(null)}>取消</UiButton>
              <UiButton type="primary" onClick={handleConfirmAdd}>确定</UiButton>
            </>
          )
        }
      >
        {modalMode === 'view' ? (
          <div className="nj-prod-table-box">
            <UiDataTable<ProductBarcodeInput>
              ariaLabel="当前规格全部条码"
              rows={selectedRecords}
              columns={recordColumns}
              rowKey={r => r.id ?? r.barcode}
              empty={<UiEmpty message="当前规格暂无条码记录。" />}
            />
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p className="nj-prod-hint">
              {modalMode === 'main'
                ? '确认后立即提交该规格的主条码，商品现有资料与默认方案保持不变。'
                : '添加后会暂存到当前商品，点击建档台「保存修改」后生效，原主条码保持不变。'}
            </p>
            <div className="nj-prod-field">
              <span className="nj-prod-label">{modalMode === 'main' ? '主条码' : '历史 / 兼容条码'}<i className="nj-prod-req">*</i></span>
              <Input
                className="nj-prod-input"
                value={inputCode}
                placeholder={modalMode === 'main' ? '请输入主条码' : '请输入历史或兼容条码'}
                onChange={v => { setInputCode(v); setInputError(''); }}
                onPressEnter={handleConfirmAdd}
              />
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

  const [schemeName, setSchemeName] = useState<string | null>(null);
  const [schemeNameErr, setSchemeNameErr] = useState(false);

  const loadPage = useCallback(async (nextPage: number, nextSize: 20 | 50 | 100) => {
    if (!p.reader || !p.scope.active) return;
    setLoading(true);
    setError(null);
    const query = new LatestQuery<ProductBarcodeQuery, ProductBarcodeQueryResult | null>({
      scope: p.scope,
      execute: read => p.reader!.read(read),
    });
    try {
      const outcome = await query.run({ productId: entityId('product', p.productId), view: 'SKU', page: nextPage, pageSize: nextSize });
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
      query.dispose();
      setLoading(false);
    }
  }, [p.reader, p.scope, p.productId, p.denied, p.onCountChange]);

  useEffect(() => {
    void loadPage(page, pageSize);
  }, [loadPage, page, pageSize]);

  const schemeId = data?.defaultScheme?.state === 'AVAILABLE' ? data.defaultScheme.schemeId : null;

  const loadSchemeName = useCallback(async () => {
    if (!schemeId || !p.scope.active) return;
    setSchemeNameErr(false);
    const q = new LatestQuery<{ readonly schemeId: string }, DictionaryBarcodeScheme | null>({
      scope: p.scope,
      execute: read => dictReader.readBarcodeScheme(read),
    });
    try {
      const res = await q.run({ schemeId });
      if (!p.scope.active) return;
      if (res.status === 'success') setSchemeName(res.data?.name ?? null);
      else if (res.status === 'error') {
        if (isAccessDeniedError(res.error)) p.denied(res.error);
        else setSchemeNameErr(true);
      }
    } finally {
      q.dispose();
    }
  }, [schemeId, p.scope, dictReader, p.denied]);

  useEffect(() => {
    setSchemeName(null);
    setSchemeNameErr(false);
    if (schemeId) void loadSchemeName();
  }, [schemeId, loadSchemeName]);

  useEffect(() => {
    if (!detailSkuId || !p.reader || !p.scope.active) { setSkuBindings([]); return; }
    setSkuLoading(true);
    const query = new LatestQuery<ProductBarcodeQuery, ProductBarcodeQueryResult | null>({
      scope: p.scope,
      execute: read => p.reader!.read(read),
    });
    void query.run({ productId: entityId('product', p.productId), skuId: detailSkuId, page: 1, pageSize: 50 })
      .then(outcome => {
        if (!p.scope.active) return;
        if (outcome.status === 'success' && outcome.data && !('kind' in outcome.data)) {
          setSkuBindings(outcome.data.items);
        }
      })
      .finally(() => {
        query.dispose();
        setSkuLoading(false);
      });
  }, [detailSkuId, p.reader, p.scope, p.productId]);

  type SkuRow = ProductBarcodeSkuPage['items'][number];
  const columns = useMemo<readonly UiDataColumn<SkuRow>[]>(() => [
    { key: 'color', header: '颜色', render: r => r.colorLabel ?? '—' },
    { key: 'fit', header: '版型', render: r => r.fitLabel ?? '—' },
    { key: 'size', header: '尺码', render: r => r.sizeLabel ?? '—' },
    {
      key: 'main',
      header: '当前主条码',
      className: 'nj-prod-mono',
      render: r => (r.main ? `${r.main.barcode}${r.main.enabled ? '' : '（停用）'}` : <UiStatusTag tone="warning" label="未生成" />),
    },
    {
      key: 'old',
      header: '历史 / 兼容条码',
      className: 'nj-prod-mono',
      render: r => (
        <span className="nj-prod-inline-row" style={{ gap: 4 }}>
          <span>{r.firstConfirmedOld?.barcode ?? '—'}</span>
          {r.confirmedOldCount > 1 ? <UiCellLink onClick={() => setDetailSkuId(r.skuId)}>+{r.confirmedOldCount - 1} 更多</UiCellLink> : null}
        </span>
      ),
    },
    {
      key: 'ops',
      header: '操作',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right',
      render: r => (r.bindingCount > 0 ? <UiCellLink onClick={() => setDetailSkuId(r.skuId)}>查看</UiCellLink> : '—'),
    },
  ], []);

  const bindingCols = useMemo<readonly UiDataColumn<{ id: string; barcode: string; kind: string; enabled: boolean }>[]>(() => [
    { key: 'barcode', header: '条码', className: 'nj-prod-mono', render: r => r.barcode },
    { key: 'kind', header: '类型', render: r => `${r.kind === 'MAIN' ? '主条码' : '已确认旧条码'}${!r.enabled ? '（停用）' : ''}` },
  ], []);

  const schemeLabel = data?.defaultScheme?.state === 'AVAILABLE'
    ? (schemeName ?? (schemeNameErr ? '方案名称读取失败' : '正在读取方案名称…'))
    : data?.defaultScheme?.state === 'NOT_SET'
      ? '未设置'
      : '资料未提供';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="nj-prod-sec-head">
        <span className="nj-prod-hint">
          主条码默认方案：<strong style={{ color: 'var(--nj-color-text)' }}>{schemeLabel}</strong>
        </span>
        <div className="nj-prod-inline-row">
          {schemeNameErr ? <UiButton type="text" onClick={() => void loadSchemeName()}>重试名称</UiButton> : null}
          {schemeId && p.onViewScheme ? <UiButton onClick={() => p.onViewScheme!(schemeId)}>查看方案</UiButton> : null}
        </div>
      </div>

      {error ? (
        <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadPage(page, pageSize)}>重试</UiButton>}>
          {error}
        </UiAlertBar>
      ) : null}

      <div className="nj-prod-table-box">
        <UiDataTable<SkuRow>
          ariaLabel="商品规格条码只读表"
          rows={data?.items ?? []}
          columns={columns}
          rowKey={r => r.skuId}
          loading={loading}
          empty={<UiEmpty message="当前没有可展示的 SKU 条码。" />}
        />
      </div>

      {data && data.totalSkus > pageSize ? (
        <UiPagination
          total={data.totalSkus}
          current={data.page}
          pageSize={data.pageSize}
          pageSizes={[20, 50, 100]}
          unit="条"
          onPageChange={setPage}
          onPageSizeChange={s => { if (s === 20 || s === 50 || s === 100) { setPageSize(s); setPage(1); } }}
        />
      ) : null}

      <UiModal
        visible={detailSkuId !== null}
        title="查看全部条码"
        width={460}
        onCancel={() => setDetailSkuId(null)}
        footer={<UiButton onClick={() => setDetailSkuId(null)}>关闭</UiButton>}
      >
        <div className="nj-prod-table-box">
          <UiDataTable
            ariaLabel="单规格全部条码"
            rows={skuBindings}
            columns={bindingCols}
            rowKey={r => r.id}
            loading={skuLoading}
            empty={<UiEmpty message="当前规格无条码记录。" />}
          />
        </div>
      </UiModal>
    </div>
  );
}

export function ProductStockPanelV2(p: {
  scope: ReadScope;
  product: Selection | null;
  reader: ProductFullPageReadOnlyReader['stock'];
  denied: (err: HttpQueryError) => void;
  onOpenInventory: (product: Selection) => void;
  onTotalChange?: (totalText: string | null) => void;
}) {
  const [mode, setMode] = useState<'NON_ZERO' | 'ALL'>('NON_ZERO');
  const [data, setData] = useState<ProductStockOverviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const readOverview = p.reader?.readOverview;
    if (!p.product || !readOverview || !p.scope.active) return;
    setLoading(true);
    setError(null);
    const query = new LatestQuery<ProductStockOverviewQuery, ProductStockOverviewResult | null>({
      scope: p.scope,
      execute: read => readOverview(read),
    });
    try {
      const outcome = await query.run({ productId: entityId('product', p.product.id), warehouseMode: 'ALL' });
      if (!p.scope.active) return;
      if (outcome.status === 'success') {
        setData(outcome.data);
        if (outcome.data) {
          p.onTotalChange?.(outcome.data.total.state === 'KNOWN' ? formatQuantity(outcome.data.total.quantity!) : '未知');
        }
      } else if (outcome.status === 'error') {
        if (isAccessDeniedError(outcome.error)) {
          p.denied(outcome.error);
          p.scope.dispose();
        } else {
          setError(readProductsErrorMessage(outcome.error, '库存读取失败'));
        }
      }
    } finally {
      query.dispose();
      setLoading(false);
    }
  }, [p.product, p.reader, p.scope, p.denied, p.onTotalChange]);

  useEffect(() => { void load(); }, [load]);

  const columns = useMemo<readonly UiDataColumn<ProductStockOverviewItem>[]>(() => [
    { key: 'warehouse', header: '仓库', render: r => r.warehouseName },
    {
      key: 'qty',
      header: '现存量',
      headerClassName: 'nj-align-right',
      className: 'nj-tabular nj-align-right',
      render: r => (r.state === 'KNOWN' ? `${formatQuantity(r.quantity!)} 件` : '未知'),
    },
  ], []);

  if (!p.product) {
    return <UiEmpty message="新商品保存后即可查看各仓现存量。" />;
  }

  const visibleItems = data
    ? (mode === 'ALL' ? data.items : data.items.filter(row => row.state === 'UNKNOWN' || row.quantity !== '0'))
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {error ? (
        <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>
          {error}
        </UiAlertBar>
      ) : null}

      <div className="nj-prod-sec-head">
        <strong>
          {data
            ? `${data.coverage === 'ALL_BUSINESS_WAREHOUSES' ? '全仓总库存' : '当前可查看库存'}：${data.total.state === 'KNOWN' ? `${formatQuantity(data.total.quantity!)} 件` : '未知'}`
            : (loading ? '正在读取库存…' : '分仓现存量')}
        </strong>
        <div className="nj-prod-inline-row">
          <UiButton onClick={() => setMode(m => (m === 'ALL' ? 'NON_ZERO' : 'ALL'))}>
            {mode === 'ALL' ? '仅看有库存' : '查看全部仓库'}
          </UiButton>
          <UiButton type="primary" onClick={() => p.onOpenInventory(p.product!)}>
            查看详细库存
          </UiButton>
        </div>
      </div>

      <div className="nj-prod-table-box">
        <UiDataTable<ProductStockOverviewItem>
          ariaLabel="商品分仓现存量表"
          rows={visibleItems}
          columns={columns}
          rowKey={r => r.warehouseId}
          loading={loading}
          empty={
            <UiEmpty
              message={
                data?.counts.unknownWarehouses
                  ? '存在未知库存，尚不能确认全仓为 0'
                  : !data?.counts.authorizedWarehouses
                    ? '当前暂无可查看仓库'
                    : data?.coverage === 'ALL_BUSINESS_WAREHOUSES'
                      ? '各仓库当前库存为 0'
                      : '当前可查看仓库库存为 0'
              }
            />
          }
        />
      </div>
    </div>
  );
}
