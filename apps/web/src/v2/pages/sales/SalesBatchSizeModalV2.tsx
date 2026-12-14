import { useEffect, useMemo, useRef, useState } from 'react';
import { Popover, Spin, Tag } from '@arco-design/web-react';
import type {
  CurrentFormProduct,
  CurrentFormSku,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { standardDocumentFitSkus } from '../../../current-form/document-fit-default.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiCheckbox,
  UiFilterInput,
  UiModal,
  UiProductPicker,
  type ProductChoice,
  type UiProductSearchPageResult,
} from '../../ui/index.ts';
import {
  defaultDealPriceForProduct,
  formatMinorToYuan,
  isNonRetailCustomer,
  normalizeSalesQtyInput,
  productReferencePrice,
  resolveSalesRowPriceDisplay,
} from './sales-v2-core.ts';
import type { SalesBatchSkuInput, V2SalesSession } from './session.ts';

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
      onFocus={e => {
        e.currentTarget.select();
        if (p.canShowMenu) setOpen(true);
      }}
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
        <div className="nj-select-menu sales-price-menu" role="listbox" aria-label="批发价与历史价快捷选择">
          <div className="sales-price-popover-head">
            <span>价格档位{refPrice ? ` · 参考价 ¥${refPrice}` : ''}</span>
            <span>单价</span>
          </div>
          {p.product.lastDealPrice != null ? (
            <button
              type="button"
              role="option"
              className="arco-select-option sales-price-option is-history"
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
              className="arco-select-option sales-price-option"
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
          <div className="sales-price-popover-foot">点击选用，也可直接手填</div>
        </div>
      }
    >
      {inputEl}
    </Popover>
  );
}

/**
 * Multi-spec batch entry modal matching online multi-select workflow:
 * Pick product -> multi-select Colors, Fits, Sizes -> set shared quantity & dealPrice ->
 * expands all valid (color × fit × size) combinations into independent SKU rows in one click.
 */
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
  const isReturn = p.businessType === 'RETURN';
  const [pickedProduct, setPickedProduct] = useState<CurrentFormProduct | null>(null);
  const [skus, setSkus] = useState<readonly CurrentFormSku[]>([]);
  const [loadingSkus, setLoadingSkus] = useState(false);
  const [localGroups, setLocalGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(() => new Map(p.initialGroups));

  const [selectedColorIds, setSelectedColorIds] = useState<readonly string[]>([]);
  const [selectedFitIds, setSelectedFitIds] = useState<readonly string[]>([]);
  const [selectedSizeIds, setSelectedSizeIds] = useState<readonly string[]>([]);
  const [qty, setQty] = useState(isReturn ? '-1' : '1');
  const [dealPrice, setDealPrice] = useState('');
  const [isGift, setIsGift] = useState(false);
  const [notice, setNotice] = useState('');
  const loadSeqRef = useRef(0);
  const loadCtrlRef = useRef<AbortController | null>(null);

  const abortPendingLoad = () => {
    loadSeqRef.current++;
    loadCtrlRef.current?.abort();
    loadCtrlRef.current = null;
  };

  useEffect(() => () => abortPendingLoad(), []);

  useEffect(() => {
    if (!p.visible) {
      abortPendingLoad();
      setPickedProduct(null);
      setSkus([]);
      setLoadingSkus(false);
      setSelectedColorIds([]);
      setSelectedFitIds([]);
      setSelectedSizeIds([]);
      setQty(isReturn ? '-1' : '1');
      setDealPrice('');
      setIsGift(false);
      setNotice('');
      return;
    }
    setQty(isReturn ? '-1' : '1');
    setLocalGroups(prev => {
      const merged = new Map(prev);
      for (const [k, v] of p.initialGroups) merged.set(k, v);
      return merged;
    });
  }, [p.visible, isReturn, p.initialGroups]);

  const loadProduct = async (product: CurrentFormProduct) => {
    abortPendingLoad();
    const seq = loadSeqRef.current;
    const ctrl = new AbortController();
    loadCtrlRef.current = ctrl;
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);

    setNotice('');
    setPickedProduct(structuredClone(product));
    setSkus([]);
    setSelectedColorIds([]);
    setSelectedFitIds([]);
    setSelectedSizeIds([]);
    setIsGift(false);
    setDealPrice(defaultDealPriceForProduct(product, p.customer, p.isOperationalSalesperson));
    if (!product.sizeGroupId) {
      setLoadingSkus(false);
      setNotice(`商品「${product.code} ${product.name}」未配置尺码组，无法批量录码。`);
      return;
    }

    setLoadingSkus(true);
    try {
      const [loadedSkus] = await Promise.all([
        p.session.matrix.readProductSkusComplete(product.id, product.sizeGroupId, signal),
        !localGroups.has(product.sizeGroupId)
          ? (async () => {
              try {
                for (let page = 1; ; page++) {
                  const res = await p.session.matrix.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
                  if (signal.aborted || seq !== loadSeqRef.current) return;
                  const hit = res.items.find(g => g.id === product.sizeGroupId);
                  if (hit) {
                    setLocalGroups(prev => new Map(prev).set(hit.id, hit));
                    break;
                  }
                  if (page * 100 >= res.total) break;
                }
              } catch { /* fallback to SKU order */ }
            })()
          : Promise.resolve(),
      ]);
      if (signal.aborted || seq !== loadSeqRef.current) return;
      if (loadedSkus.length === 0) {
        setNotice(`「${product.code} ${product.name}」暂无可用规格。`);
        return;
      }
      setSkus(loadedSkus);

      // Default selections: sole color auto-selected; standard fit (or sole fit) auto-selected; sole size auto-selected
      const colorIds = [...new Set(loadedSkus.map(s => s.colorId))];
      const initColors = colorIds.length === 1 ? colorIds : [];
      setSelectedColorIds(initColors);

      const fitSource = initColors.length > 0 ? loadedSkus.filter(s => initColors.includes(s.colorId)) : loadedSkus;
      const fitIds = [...new Set(fitSource.map(s => s.fitId))];
      const stdFits = [...new Set(standardDocumentFitSkus(fitSource).map(s => s.fitId))];
      const initFits = fitIds.length === 1 ? fitIds : stdFits.length === 1 ? stdFits : [];
      setSelectedFitIds(initFits);

      const sizeIds = [...new Set(loadedSkus.map(s => s.sizeId))];
      setSelectedSizeIds(sizeIds.length === 1 ? sizeIds : []);
    } catch {
      if (!signal.aborted && seq === loadSeqRef.current) {
        setNotice(`「${product.code}」规格读取失败，请重试。`);
      }
    } finally {
      if (!signal.aborted && seq === loadSeqRef.current) {
        setLoadingSkus(false);
      }
    }
  };

  const colorOptions = useMemo(
    () => [...new Map(skus.map(s => [s.colorId, { id: s.colorId, name: s.colorName }])).values()],
    [skus],
  );

  const fitOptions = useMemo(() => {
    const filtered = selectedColorIds.length > 0
      ? skus.filter(s => selectedColorIds.includes(s.colorId))
      : skus;
    return [...new Map(filtered.map(s => [s.fitId, { id: s.fitId, name: s.fitName }])).values()];
  }, [skus, selectedColorIds]);

  const validFitIdSet = useMemo(() => new Set<string>(fitOptions.map(f => f.id)), [fitOptions]);
  const effectiveFitIds = useMemo(() => selectedFitIds.filter(id => validFitIdSet.has(id)), [selectedFitIds, validFitIdSet]);

  const sizeOptions = useMemo(() => {
    const filtered = skus.filter(s =>
      (selectedColorIds.length === 0 || selectedColorIds.includes(s.colorId))
      && (effectiveFitIds.length === 0 || effectiveFitIds.includes(s.fitId)),
    );
    const byId = new Map<string, string>();
    for (const s of filtered) if (!byId.has(s.sizeId)) byId.set(s.sizeId, s.sizeName);
    const sg = pickedProduct?.sizeGroupId ? localGroups.get(pickedProduct.sizeGroupId) : undefined;
    const orderById = new Map<string, number>();
    sg?.sizes.forEach((sz, idx) => orderById.set(sz.id, idx));
    return [...byId.entries()]
      .sort(([a], [b]) => (orderById.get(a) ?? Number.MAX_SAFE_INTEGER) - (orderById.get(b) ?? Number.MAX_SAFE_INTEGER))
      .map(([id, name]) => ({ id, name }));
  }, [skus, selectedColorIds, effectiveFitIds, pickedProduct?.sizeGroupId, localGroups]);

  const validSizeIdSet = useMemo(() => new Set<string>(sizeOptions.map(s => s.id)), [sizeOptions]);
  const effectiveSizeIds = useMemo(() => selectedSizeIds.filter(id => validSizeIdSet.has(id)), [selectedSizeIds, validSizeIdSet]);

  const matchedCombinations = useMemo(() => {
    if (!pickedProduct || !selectedColorIds.length || !effectiveFitIds.length || !effectiveSizeIds.length) return [];
    const skuKeySet = new Set(skus.map(s => `${s.colorId}::${s.fitId}::${s.sizeId}`));
    const colorName = new Map(colorOptions.map(c => [c.id, c.name]));
    const fitName = new Map(fitOptions.map(f => [f.id, f.name]));
    const sizeName = new Map(sizeOptions.map(s => [s.id, s.name]));
    const combos: {
      color: { id: string; name: string };
      fit: { id: string; name: string };
      size: { id: string; name: string };
    }[] = [];
    for (const cid of colorOptions.map(c => c.id).filter(id => selectedColorIds.includes(id))) {
      for (const fid of fitOptions.map(f => f.id).filter(id => effectiveFitIds.includes(id))) {
        for (const sid of sizeOptions.map(s => s.id).filter(id => effectiveSizeIds.includes(id))) {
          if (skuKeySet.has(`${cid}::${fid}::${sid}`)) {
            combos.push({
              color: { id: cid, name: colorName.get(cid) ?? cid },
              fit: { id: fid, name: fitName.get(fid) ?? fid },
              size: { id: sid, name: sizeName.get(sid) ?? sid },
            });
          }
        }
      }
    }
    return combos;
  }, [pickedProduct, skus, selectedColorIds, effectiveFitIds, effectiveSizeIds, colorOptions, fitOptions, sizeOptions]);

  const toggleId = (list: readonly string[], id: string): string[] =>
    list.includes(id) ? list.filter(item => item !== id) : [...list, id];

  const handleConfirm = () => {
    setNotice('');
    if (!pickedProduct) {
      setNotice('请先选择商品。');
      return;
    }
    if (selectedColorIds.length === 0) {
      setNotice('请至少选择 1 个颜色。');
      return;
    }
    if (effectiveFitIds.length === 0) {
      setNotice('请至少选择 1 个版型。');
      return;
    }
    if (effectiveSizeIds.length === 0) {
      setNotice('请至少选择 1 个尺码。');
      return;
    }
    if (matchedCombinations.length === 0) {
      setNotice('所选颜色、版型、尺码下没有可用规格组合，请调整勾选。');
      return;
    }
    const normalizedQty = normalizeSalesQtyInput(qty, p.businessType);
    if (!/^-?[1-9]\d{0,18}$/.test(normalizedQty)) {
      setNotice('请填写有效的每行数量（非 0 整数）。');
      return;
    }
    const { dealMinor } = resolveSalesRowPriceDisplay({
      product: pickedProduct,
      pricingRule: 'UNIT_PRICE',
      dealPrice,
      discount: '',
      isGift,
      zeroConfirmed: false,
    });
    if (!isGift && dealMinor === null) {
      setNotice('请填写有效的成交单价。');
      return;
    }

    const entries: SalesBatchSkuInput[] = matchedCombinations.map(combo => ({
      product: pickedProduct,
      skus,
      color: combo.color,
      fit: combo.fit,
      size: combo.size,
      quantity: normalizedQty,
      pricingRule: 'UNIT_PRICE',
      dealPrice: isGift ? '0.00' : formatMinorToYuan(dealMinor!),
      discount: '',
      isGift,
      zeroConfirmed: false,
    }));

    const res = p.onConfirm(entries);
    if (!res.ok) {
      setNotice(res.message ?? '未能加入明细，请核对后重试。');
      return;
    }
    p.onClose();
  };

  const nonRetail = isNonRetailCustomer(p.customer);
  const canShowPriceMenu = Boolean(
    pickedProduct
    && !p.hideWholesalePrices
    && nonRetail
    && !isGift
    && ((pickedProduct.wholesalePrices && pickedProduct.wholesalePrices.length > 0) || pickedProduct.lastDealPrice != null),
  );
  const refPrice = pickedProduct ? productReferencePrice(pickedProduct) : null;
  const parsedQty = /^-?[1-9]\d{0,18}$/.test(normalizeSalesQtyInput(qty, p.businessType))
    ? BigInt(normalizeSalesQtyInput(qty, p.businessType))
    : null;
  const totalQtyText = parsedQty !== null && matchedCombinations.length > 0
    ? (parsedQty * BigInt(matchedCombinations.length)).toString()
    : null;

  return (
    <UiModal
      visible={p.visible}
      title="按尺码批量录"
      width={680}
      onCancel={p.onClose}
      footer={
        <div className="sales-batch-footer">
          <span className="sales-batch-summary">
            {matchedCombinations.length > 0
              ? `将拆分为 ${matchedCombinations.length} 条 SKU 明细${totalQtyText ? ` · 合计 ${totalQtyText} 件` : ''}`
              : '支持颜色、版型、尺码同时多选，确定后拆分为多行'}
          </span>
          <div className="sales-batch-actions">
            <UiButton onClick={p.onClose}>取消</UiButton>
            <UiButton type="primary" disabled={!pickedProduct || loadingSkus} onClick={handleConfirm}>
              加入明细{matchedCombinations.length > 0 ? ` (${matchedCombinations.length})` : ''}
            </UiButton>
          </div>
        </div>
      }
    >
      <div className="sales-batch-body">
        {notice ? <UiAlertBar tone="warning" label="提示" onClose={() => setNotice('')}>{notice}</UiAlertBar> : null}

        <div className="td-meta-field">
          <span className="td-meta-label">商品 <em className="td-req">*</em></span>
          <UiProductPicker
            mode="single"
            allowDisabledSelection={false}
            placeholder="搜索款号 / 名称选择商品"
            products={p.entryProductChoices}
            searchPage={p.searchEntryProductsPage}
            readDetail={p.readEntryProductDetail}
            historyKey={p.historyKey}
            value={pickedProduct ? [pickedProduct.id] : []}
            onChange={ids => {
              const id = ids[0];
              if (!id) {
                abortPendingLoad();
                setLoadingSkus(false);
                setPickedProduct(null);
                setSkus([]);
                setSelectedColorIds([]);
                setSelectedFitIds([]);
                setSelectedSizeIds([]);
                return;
              }
              const found = p.entryProductMap.get(id);
              if (found) void loadProduct(found);
            }}
          />
        </div>

        {loadingSkus ? (
          <div className="sales-batch-loading"><Spin size={16} /> 正在读取商品规格…</div>
        ) : pickedProduct && skus.length > 0 ? (
          <>
            <div className="sales-batch-spec-group">
              <div className="sales-batch-spec-head">
                <span className="td-meta-label">颜色（可多选）<em className="td-req">*</em></span>
                <span className="sales-batch-spec-ops">
                  <UiCellLink onClick={() => setSelectedColorIds(colorOptions.map(c => c.id))}>全选</UiCellLink>
                  {selectedColorIds.length > 0 ? <UiCellLink onClick={() => setSelectedColorIds([])}>清空</UiCellLink> : null}
                </span>
              </div>
              <div className="sales-batch-chip-list">
                {colorOptions.map(c => {
                  const checked = selectedColorIds.includes(c.id);
                  return (
                    <Tag
                      key={c.id}
                      checkable
                      checked={checked}
                      {...(checked ? { color: 'arcoblue' } : {})}
                      className="sales-batch-chip"
                      onCheck={() => {
                        const nextColors = toggleId(selectedColorIds, c.id);
                        setSelectedColorIds(nextColors);
                        const nextFitPool = nextColors.length > 0 ? skus.filter(s => nextColors.includes(s.colorId)) : skus;
                        const nextFitIds = new Set<string>(nextFitPool.map(s => s.fitId));
                        const prunedFits = effectiveFitIds.filter(id => nextFitIds.has(id));
                        setSelectedFitIds(prunedFits);
                        const nextSizePool = skus.filter(s =>
                          (nextColors.length === 0 || nextColors.includes(s.colorId))
                          && (prunedFits.length === 0 || prunedFits.includes(s.fitId)),
                        );
                        const nextSizeIds = new Set<string>(nextSizePool.map(s => s.sizeId));
                        setSelectedSizeIds(effectiveSizeIds.filter(id => nextSizeIds.has(id)));
                      }}
                    >
                      {c.name}
                    </Tag>
                  );
                })}
              </div>
            </div>

            <div className="sales-batch-spec-group">
              <div className="sales-batch-spec-head">
                <span className="td-meta-label">版型（可多选）<em className="td-req">*</em></span>
                <span className="sales-batch-spec-ops">
                  <UiCellLink onClick={() => setSelectedFitIds(fitOptions.map(f => f.id))}>全选</UiCellLink>
                  {effectiveFitIds.length > 0 ? <UiCellLink onClick={() => setSelectedFitIds([])}>清空</UiCellLink> : null}
                </span>
              </div>
              <div className="sales-batch-chip-list">
                {fitOptions.map(f => {
                  const checked = effectiveFitIds.includes(f.id);
                  return (
                    <Tag
                      key={f.id}
                      checkable
                      checked={checked}
                      {...(checked ? { color: 'arcoblue' } : {})}
                      className="sales-batch-chip"
                      onCheck={() => {
                        const nextFits = toggleId(effectiveFitIds, f.id);
                        setSelectedFitIds(nextFits);
                        const nextSizePool = skus.filter(s =>
                          (selectedColorIds.length === 0 || selectedColorIds.includes(s.colorId))
                          && (nextFits.length === 0 || nextFits.includes(s.fitId)),
                        );
                        const nextSizeIds = new Set<string>(nextSizePool.map(s => s.sizeId));
                        setSelectedSizeIds(effectiveSizeIds.filter(id => nextSizeIds.has(id)));
                      }}
                    >
                      {f.name}
                    </Tag>
                  );
                })}
              </div>
            </div>

            <div className="sales-batch-spec-group">
              <div className="sales-batch-spec-head">
                <span className="td-meta-label">尺码（可多选）<em className="td-req">*</em></span>
                <span className="sales-batch-spec-ops">
                  <UiCellLink onClick={() => setSelectedSizeIds(sizeOptions.map(s => s.id))}>全选</UiCellLink>
                  {effectiveSizeIds.length > 0 ? <UiCellLink onClick={() => setSelectedSizeIds([])}>清空</UiCellLink> : null}
                </span>
              </div>
              <div className="sales-batch-chip-list">
                {sizeOptions.map(s => {
                  const checked = effectiveSizeIds.includes(s.id);
                  return (
                    <Tag
                      key={s.id}
                      checkable
                      checked={checked}
                      {...(checked ? { color: 'arcoblue' } : {})}
                      className="sales-batch-chip"
                      onCheck={() => setSelectedSizeIds(toggleId(effectiveSizeIds, s.id))}
                    >
                      {s.name}
                    </Tag>
                  );
                })}
              </div>
            </div>

            <div className="sales-batch-price-row">
              <div className="td-meta-field">
                <span className="td-meta-label">每行数量 <em className="td-req">*</em></span>
                <UiFilterInput
                  aria-label="每行数量"
                  allowClear={false}
                  value={qty}
                  placeholder={isReturn ? '-1' : '1'}
                  onChange={raw => setQty(normalizeSalesQtyInput(raw, p.businessType))}
                />
              </div>

              <div className="td-meta-field">
                <span className="td-meta-label">
                  成交单价 {!isGift ? <em className="td-req">*</em> : null}
                  {refPrice ? <span className="sales-credit-meta" style={{ marginLeft: 6 }}>参考价 ¥{refPrice}</span> : null}
                </span>
                <div className="sales-batch-price-shell">
                  <SalesPriceInputWithPopover
                    product={pickedProduct}
                    value={isGift ? '0.00' : dealPrice}
                    placeholder={refPrice ? `¥${refPrice}` : '输入成交单价'}
                    ariaLabel="批量成交单价"
                    className="sales-batch-price-input"
                    disabled={isGift}
                    canShowMenu={canShowPriceMenu}
                    onChange={setDealPrice}
                    onPickPrice={setDealPrice}
                    onEnter={handleConfirm}
                  />
                </div>
              </div>

              <div className="td-meta-field sales-batch-gift-field">
                <span className="td-meta-label">赠品</span>
                <div className="sales-batch-gift-check">
                  <UiCheckbox checked={isGift} onChange={setIsGift}>设为赠品</UiCheckbox>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </UiModal>
  );
}
