import { useEffect, useMemo, useRef, useState } from 'react';
import { Popover, Tag } from '@arco-design/web-react';
import type {
  CurrentFormProduct,
  CurrentFormSku,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import { defaultDocumentFit, documentSpecOptions } from '../../../current-form/document-fit-default.ts';
import {
  UiAlertBar,
  UiButton,
  UiModal,
  UiProductPicker,
  UiSelect,
  UiSizeMatrix,
  type ProductChoice,
  type UiProductSearchPageResult,
  type UiSizeMatrixExtraColumn,
  type UiSizeMatrixRow,
  type UiSizeMatrixSection,
} from '../../ui/index.ts';
import {
  defaultDealPriceForProduct,
  formatMinorToYuan,
  isNonRetailCustomer,
  normalizeSalesQtyInput,
  productReferencePrice,
  resolveEditableSectionSizes,
  resolveSalesRowPriceDisplay,
} from './sales-v2-core.ts';
import type { SalesBatchSkuInput, SalesMatrixSpec, V2SalesSession } from './session.ts';

const DEFAULT_BATCH_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'].map(name => ({ id: name, name }));

export function SalesPriceInputWithPopover(p: {
  product: CurrentFormProduct;
  value: string;
  placeholder: string;
  ariaLabel: string;
  title?: string;
  dataRowId?: string;
  className: string;
  disabled: boolean;
  canShowMenu: boolean;
  onChange: (value: string) => void;
  onPickPrice: (price: string) => void;
  onEnter?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const refPrice = productReferencePrice(p.product);

  const inputEl = (
    <input
      type="text"
      inputMode="decimal"
      {...(p.dataRowId ? { 'data-sales-deal-price': p.dataRowId } : {})}
      className={p.className}
      aria-label={p.ariaLabel}
      placeholder={p.placeholder}
      title={p.title}
      value={p.value}
      disabled={p.disabled}
      onFocus={() => { if (p.canShowMenu) setOpen(true); }}
      onClick={() => { if (p.canShowMenu) setOpen(true); }}
      onBlur={() => setOpen(false)}
      onKeyDown={e => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          setOpen(false);
          p.onEnter?.();
        }
      }}
      onChange={e => p.onChange(e.target.value)}
    />
  );

  if (!p.canShowMenu) return inputEl;

  return (
    <Popover
      trigger="click"
      position="br"
      popupVisible={open}
      unmountOnExit
      className="nj-theme nj-popup sales-price-arcopop"
      content={
        <div className="sales-price-menu" role="listbox" aria-label="批发价与历史价快捷选择">
          <div className="sales-price-popover-head">
            <span>价格档位{refPrice ? ` · 参考价 ¥${refPrice}` : ''}</span>
            <span>单价</span>
          </div>
          {p.product.lastDealPrice != null ? (
            <button
              type="button"
              role="option"
              className="sales-price-option is-history"
              onMouseDown={e => {
                e.preventDefault();
                p.onPickPrice(p.product.lastDealPrice!);
                setOpen(false);
              }}
            >
              <span>历史成交价{p.product.lastDealDate ? ` (${p.product.lastDealDate})` : ''}</span>
              <strong>¥{p.product.lastDealPrice}</strong>
            </button>
          ) : null}
          {(p.product.wholesalePrices ?? []).map(opt => (
            <button
              type="button"
              role="option"
              key={opt.tier}
              className="sales-price-option"
              onMouseDown={e => {
                e.preventDefault();
                p.onPickPrice(opt.price);
                setOpen(false);
              }}
            >
              <span>{opt.label}</span>
              <strong>¥{opt.price}</strong>
            </button>
          ))}
          <div className="sales-price-popover-foot">点击选用 · 也可直接手填</div>
        </div>
      }
    >
      {inputEl}
    </Popover>
  );
}

interface BatchMatrixRow {
  readonly id: string;
  readonly product: CurrentFormProduct;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly skus: readonly CurrentFormSku[];
  readonly color: SalesMatrixSpec | null;
  readonly fit: SalesMatrixSpec | null;
  readonly dealPrice: string;
  readonly isGift: boolean;
  readonly sizeQuantities: Readonly<Record<string, string>>;
}

function defaultColorAndFit(skus: readonly CurrentFormSku[]): { color: SalesMatrixSpec | null; fit: SalesMatrixSpec | null } {
  const colors = [...new Map(skus.map(s => [s.colorId, s.colorName])).entries()];
  const color = colors.length === 1 ? { id: colors[0]![0], name: colors[0]![1] } : null;
  const autoFit = defaultDocumentFit(skus, color?.id);
  const fit = autoFit ? { id: autoFit.id, name: autoFit.name } : null;
  return { color, fit };
}

export function SalesBatchSizeModalV2(p: {
  visible: boolean;
  businessType: 'SALE' | 'RETURN';
  customer: CurrentSalesReferenceItem | null;
  hideWholesalePrices: boolean;
  isOperationalSalesperson: boolean;
  session: V2SalesSession;
  entryProductChoices: readonly ProductChoice[];
  entryProductMap: ReadonlyMap<string, CurrentFormProduct>;
  searchEntryProductsPage: (term: string, page: number, signal: AbortSignal) => Promise<UiProductSearchPageResult>;
  readEntryProductDetail: (id: string, signal: AbortSignal) => Promise<ProductChoice>;
  historyKey: string;
  initialGroups: ReadonlyMap<string, DictionarySizeGroup>;
  onConfirm: (entries: readonly SalesBatchSkuInput[]) => { readonly ok: boolean; readonly addedCount: number; readonly mergedCount: number; readonly message?: string };
  onClose: () => void;
}) {
  const [rows, setRows] = useState<readonly BatchMatrixRow[]>([]);
  const [localGroups, setLocalGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(() => new Map(p.initialGroups));
  const [notice, setNotice] = useState('');
  const [autoFocusRowKey, setAutoFocusRowKey] = useState<string | undefined>(undefined);
  const nextIdRef = useRef(0);
  const entryInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!p.visible) {
      setRows([]);
      setNotice('');
      setAutoFocusRowKey(undefined);
      return;
    }
    setLocalGroups(prev => {
      const merged = new Map(prev);
      for (const [k, v] of p.initialGroups) merged.set(k, v);
      return merged;
    });
    const timer = window.setTimeout(() => {
      entryInputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [p.visible, p.initialGroups]);

  // Fetch any missing size groups referenced in modal rows
  const wantedGroupIds = JSON.stringify(
    [...new Set(rows.flatMap(r => (r.product.sizeGroupId ? [String(r.product.sizeGroupId)] : [])))].sort(),
  );
  useEffect(() => {
    if (!p.visible) return;
    const requested = JSON.parse(wantedGroupIds) as string[];
    if (!requested.length || requested.every(id => localGroups.has(id))) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    void (async () => {
      try {
        const found = new Map(localGroups);
        for (let page = 1; ; page++) {
          const result = await p.session.matrix.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
          if (signal.aborted) return;
          for (const g of result.items) if (requested.includes(g.id)) found.set(g.id, g);
          if (requested.every(id => found.has(id)) || page * 100 >= result.total) break;
        }
        if (!signal.aborted) setLocalGroups(found);
      } catch {
        // Fallback to SKU size names via resolveEditableSectionSizes
      }
    })();
    return () => ctrl.abort();
  }, [p.visible, wantedGroupIds, p.session.matrix, p.session.scope.signal]);

  const addBatchProduct = async (product: CurrentFormProduct) => {
    setNotice('');
    if (!product.sizeGroupId) {
      setNotice(`商品「${product.code} ${product.name}」未配置尺码组，无法批量录码。`);
      return;
    }
    const rowId = `batch-row-${++nextIdRef.current}`;
    const autoDeal = defaultDealPriceForProduct(product, p.customer, p.isOperationalSalesperson);
    const initial: BatchMatrixRow = {
      id: rowId,
      product: structuredClone(product),
      phase: 'loading',
      skus: [],
      color: null,
      fit: null,
      dealPrice: autoDeal,
      isGift: false,
      sizeQuantities: {},
    };
    setRows(prev => [...prev, initial]);
    try {
      const skus = await p.session.matrix.readProductSkusComplete(product.id, product.sizeGroupId, p.session.scope.signal);
      if (skus.length === 0) {
        setRows(prev => prev.filter(r => r.id !== rowId));
        setNotice(`「${product.code} ${product.name}」暂无可用规格。`);
        return;
      }
      const { color, fit } = defaultColorAndFit(skus);
      setRows(prev => prev.map(r => (r.id === rowId ? { ...r, phase: 'ready', skus, color, fit } : r)));
      setAutoFocusRowKey(rowId);
    } catch {
      setRows(prev => prev.map(r => (r.id === rowId ? { ...r, phase: 'error' } : r)));
      setNotice(`「${product.code}」规格读取失败，请删除后重试。`);
    }
  };

  const rowById = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows]);
  const nonRetail = isNonRetailCustomer(p.customer);

  const groupedSections = useMemo(() => {
    const sgIds = [...new Set(rows.flatMap(r => (r.product.sizeGroupId ? [String(r.product.sizeGroupId)] : [])))];
    return sgIds
      .map(id => ({
        id,
        group: localGroups.get(id),
        rows: rows.filter(r => r.product.sizeGroupId === id),
      }))
      .sort((a, b) => compareSizeGroupRank(a.group, b.group));
  }, [rows, localGroups]);

  const matrixSections: UiSizeMatrixSection[] = useMemo(() => groupedSections.map(sec => {
    const sizeList = resolveEditableSectionSizes(sec.group, sec.rows);
    const matrixSizes = sizeList.length ? sizeList : DEFAULT_BATCH_SIZES;
    return {
      sizeGroupId: sec.id,
      sizeGroupName: sec.group?.name ?? '尺码组',
      sizes: matrixSizes,
      rows: sec.rows.map((row): UiSizeMatrixRow => {
        const qtyRecord: Record<string, string> = {};
        for (const sz of matrixSizes) {
          const raw = row.sizeQuantities[sz.id] ?? '';
          qtyRecord[sz.id] = raw === '0' || raw === '-0' ? '' : raw;
        }
        return {
          key: row.id,
          productId: row.product.id,
          productCode: row.product.code,
          productName: row.product.name,
          color: row.color?.name ?? '',
          fit: row.fit?.name ?? '',
          quantities: qtyRecord,
          ...(row.phase !== 'ready' ? { availableSizeIds: [] } : {}),
        };
      }),
    };
  }), [groupedSections]);

  const extraColumns: readonly UiSizeMatrixExtraColumn[] = useMemo(() => [
    {
      key: 'dealPrice',
      title: '成交单价',
      width: 96,
      align: 'right',
      placement: 'after-subtotal',
      render: row => {
        const dr = rowById.get(row.key);
        if (!dr) return null;
        if (dr.isGift) {
          return <Tag size="small" color="arcoblue">赠品 0</Tag>;
        }
        const refPrice = productReferencePrice(dr.product);
        const canShowMenu = !p.hideWholesalePrices
          && nonRetail
          && ((dr.product.wholesalePrices && dr.product.wholesalePrices.length > 0) || dr.product.lastDealPrice != null);
        return (
          <SalesPriceInputWithPopover
            product={dr.product}
            value={dr.dealPrice}
            placeholder={refPrice ? `¥${refPrice}` : '单价'}
            ariaLabel={`${dr.product.code} 批量成交单价`}
            className="sales-sku-input"
            disabled={false}
            canShowMenu={canShowMenu}
            onChange={val => setRows(prev => prev.map(r => (r.id === dr.id ? { ...r, dealPrice: val } : r)))}
            onPickPrice={price => setRows(prev => prev.map(r => (r.id === dr.id ? { ...r, dealPrice: price } : r)))}
            onEnter={() => { entryInputRef.current?.focus(); entryInputRef.current?.select(); }}
          />
        );
      },
    },
  ], [rowById, p.hideWholesalePrices, nonRetail]);

  const compiled = useMemo(() => {
    const entries: SalesBatchSkuInput[] = [];
    const errors: string[] = [];
    let totalQty = 0n;
    const styleSet = new Set<string>();

    for (const row of rows) {
      const filled = Object.entries(row.sizeQuantities).filter(([, raw]) => raw.trim() !== '');
      if (filled.length === 0) continue;
      if (row.phase !== 'ready') {
        errors.push(`「${row.product.code}」规格未就绪`);
        continue;
      }
      if (!row.color || !row.fit) {
        errors.push(`「${row.product.code}」请先选择颜色和版型`);
        continue;
      }
      const { dealMinor } = resolveSalesRowPriceDisplay({
        product: row.product,
        pricingRule: 'UNIT_PRICE',
        dealPrice: row.dealPrice,
        discount: '',
        isGift: row.isGift,
        zeroConfirmed: false,
      });
      if (!row.isGift && dealMinor === null) {
        errors.push(`「${row.product.code}」请填写有效成交单价`);
        continue;
      }
      const sg = row.product.sizeGroupId ? localGroups.get(row.product.sizeGroupId) : undefined;
      for (const [sizeId, rawQty] of filled) {
        const s = rawQty.trim();
        if (!/^-?[1-9]\d{0,18}$/.test(s)) {
          errors.push(`「${row.product.code}」数量「${rawQty}」格式无效`);
          continue;
        }
        const sku = row.skus.find(k => k.colorId === row.color!.id && k.fitId === row.fit!.id && k.sizeId === sizeId);
        const sizeName = sku?.sizeName ?? sg?.sizes.find(sz => sz.id === sizeId)?.name ?? sizeId;
        entries.push({
          product: row.product,
          skus: row.skus,
          color: row.color,
          fit: row.fit,
          size: { id: sizeId, name: sizeName },
          quantity: s,
          pricingRule: 'UNIT_PRICE',
          dealPrice: row.isGift ? '0.00' : formatMinorToYuan(dealMinor!),
          discount: '',
          isGift: row.isGift,
          zeroConfirmed: false,
        });
        totalQty += BigInt(s);
        styleSet.add(row.product.id);
      }
    }
    return { entries, errors, totalQty, styleCount: styleSet.size };
  }, [rows, localGroups]);

  const handleConfirm = () => {
    if (compiled.errors.length > 0) {
      setNotice(compiled.errors.join('；'));
      return;
    }
    if (compiled.entries.length === 0) {
      setNotice('请先选择商品并在尺码格中填写数量。');
      return;
    }
    const res = p.onConfirm(compiled.entries);
    if (!res.ok) {
      setNotice(res.message ?? '未能加入明细，请核对后重试。');
      return;
    }
    p.onClose();
  };

  const lastSec = matrixSections[matrixSections.length - 1];
  const entrySizes = lastSec ? lastSec.sizes : DEFAULT_BATCH_SIZES;
  const entryGroupId = lastSec ? lastSec.sizeGroupId : '__batch_default__';

  const entryRowNode = (
    <UiProductPicker
      mode="single"
      variant="inline"
      allowDisabledSelection={false}
      placeholder="搜索款号 / 名称添加待录商品"
      inputRef={entryInputRef}
      products={p.entryProductChoices}
      searchPage={p.searchEntryProductsPage}
      readDetail={p.readEntryProductDetail}
      historyKey={p.historyKey}
      value={[]}
      onChange={ids => {
        const pickedId = ids[0];
        if (!pickedId) return;
        const found = p.entryProductMap.get(pickedId);
        if (found) void addBatchProduct(found);
      }}
    />
  );

  return (
    <UiModal
      visible={p.visible}
      title="按尺码批量录"
      width={1120}
      onCancel={p.onClose}
      footer={
        <div className="sales-batch-footer">
          <span className="sales-batch-summary">
            {compiled.entries.length > 0
              ? `待加入 ${compiled.styleCount} 款 · ${compiled.entries.length} 条明细 · 合计 ${compiled.totalQty.toString()} 件`
              : p.businessType === 'RETURN'
                ? '批发退货连录：输正数自动记为负数，确认后按 SKU 展开到明细表'
                : '批发多码连录：横排填完多尺码，确认后自动按 SKU 展开到明细表'}
          </span>
          <div className="sales-batch-actions">
            <UiButton onClick={p.onClose}>取消</UiButton>
            <UiButton type="primary" disabled={compiled.entries.length === 0 && compiled.errors.length === 0} onClick={handleConfirm}>
              加入明细{compiled.entries.length > 0 ? ` (${compiled.entries.length})` : ''}
            </UiButton>
          </div>
        </div>
      }
    >
      <div className="sales-batch-body">
        {notice ? <UiAlertBar tone="warning" label="提示" onClose={() => setNotice('')}>{notice}</UiAlertBar> : null}
        <UiSizeMatrix
          editable
          allowNegative
          extraColumns={extraColumns}
          sections={matrixSections}
          {...(autoFocusRowKey ? { autoFocusRowKey } : {})}
          entryRow={{ sizeGroupId: entryGroupId, sizes: entrySizes, productNode: entryRowNode }}
          onQuantityChange={(rowKey, sizeId, raw) => {
            setNotice('');
            const normalized = normalizeSalesQtyInput(raw, p.businessType);
            setRows(prev => prev.map(r => {
              if (r.id !== rowKey) return r;
              const nextQtys = { ...r.sizeQuantities };
              if (normalized === '') delete nextQtys[sizeId];
              else nextQtys[sizeId] = normalized;
              return { ...r, sizeQuantities: nextQtys };
            }));
          }}
          onEnterAfterLastQty={() => {
            entryInputRef.current?.focus();
            entryInputRef.current?.select();
          }}
          renderColorCell={row => {
            const dr = rowById.get(row.key);
            if (!dr) return null;
            const opts = [...new Map(
              documentSpecOptions(dr.skus, 'color', dr).map(s => [s.colorId, { value: s.colorId, label: s.colorName }]),
            ).values()];
            return (
              <div data-nj-spec-empty={dr.color ? undefined : 'true'}>
                <UiSelect
                  variant="inline"
                  ariaLabel="颜色"
                  value={dr.color?.id ?? ''}
                  placeholder="颜色"
                  disabled={dr.phase !== 'ready'}
                  choices={opts}
                  onChange={cid => {
                    const hit = dr.skus.find(s => s.colorId === cid);
                    if (!hit) return;
                    const nextColor = { id: hit.colorId, name: hit.colorName };
                    const fitsForColor = dr.skus.filter(s => s.colorId === nextColor.id);
                    const nextFit = dr.fit && fitsForColor.some(s => s.fitId === dr.fit!.id)
                      ? dr.fit
                      : (() => {
                          const af = defaultDocumentFit(dr.skus, nextColor.id);
                          return af ? { id: af.id, name: af.name } : null;
                        })();
                    setRows(prev => prev.map(r => (r.id === dr.id ? { ...r, color: nextColor, fit: nextFit } : r)));
                  }}
                />
              </div>
            );
          }}
          renderFitCell={row => {
            const dr = rowById.get(row.key);
            if (!dr) return null;
            const opts = [...new Map(
              documentSpecOptions(dr.skus, 'fit', dr).map(s => [s.fitId, { value: s.fitId, label: s.fitName }]),
            ).values()];
            return (
              <div data-nj-spec-empty={dr.fit ? undefined : 'true'}>
                <UiSelect
                  variant="inline"
                  ariaLabel="版型"
                  value={dr.fit?.id ?? ''}
                  placeholder="版型"
                  disabled={dr.phase !== 'ready'}
                  choices={opts}
                  onChange={fid => {
                    const hit = dr.skus.find(s => s.fitId === fid);
                    if (!hit) return;
                    setRows(prev => prev.map(r => (r.id === dr.id ? { ...r, fit: { id: hit.fitId, name: hit.fitName } } : r)));
                  }}
                />
              </div>
            );
          }}
          renderRowLabelAction={row => {
            const dr = rowById.get(row.key);
            if (!dr) return null;
            return (
              <button
                type="button"
                className="nj-mx-link"
                onClick={() => setRows(prev => prev.map(r => (r.id === dr.id ? { ...r, isGift: !r.isGift } : r)))}
              >
                {dr.isGift ? '撤赠' : '赠品'}
              </button>
            );
          }}
          onDeleteRow={row => setRows(prev => prev.filter(r => r.id !== row.key))}
        />
      </div>
    </UiModal>
  );
}
