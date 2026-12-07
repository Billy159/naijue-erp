import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Select from '@arco-design/web-react/es/Select';
import type { SelectProps } from '@arco-design/web-react';
import type { ComponentType } from 'react';
import type { CurrentFormProduct, CurrentFormSku } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import type { TransferWarehouseReference } from '../../../../../../packages/application/src/transfer-query-ports.ts';
import { entityId, version as domainVersion } from '../../../../../../packages/domain/src/values.ts';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import { DocumentOutputActions } from '../../../components/document-output.tsx';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import { currentBusinessDate } from '../../../current-form/business-date.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  formatPurchaseDecimal, formatPurchaseMoney, parsePriceToMinor, purchaseBusinessTypeLabels,
  type PurchaseBusinessType, type PurchaseDetailDto, type PurchaseSaveLineInput, type PurchaseSupplierCandidateDto,
} from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { transferCount } from '../../../transfers/format.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { singleCss } from '../common/ui/control-css.ts';
import { SourceControl } from '../common/ui/source-control.tsx';
import { ProductCandidatePreview } from '../products/preview.tsx';
import { DocumentDetailFooter } from './document-detail-footer.tsx';
import { DocumentHistoryDialog } from './document-history-dialog.tsx';
import { FinderMatch } from './product-finder-presentation.tsx';
import { ProposalTrigger } from './proposal-picker.tsx';
import { ResponsibleSelect } from './responsible-select.tsx';
import { SourceDate } from './source-controls.tsx';

const FlatSelect = Select as unknown as ComponentType<Omit<SelectProps, 'value'> & { readonly value: SelectProps['value'] }>;
type CurrentFormReader = ReturnType<typeof createCurrentFormHttpReader>;

interface MatrixCell {
  skuId?: string;
  lineId?: string;
  quantity: string;
}
interface MatrixRow {
  readonly key: string;
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly sizeGroupId: string;
  readonly colorId: string;
  readonly colorName: string;
  readonly fitId: string;
  readonly fitName: string;
  unitPrice: string;
  readonly cells: Record<string, MatrixCell>; // keyed by sizeId
  readonly skuBySize: Record<string, string>; // sizeId -> skuId
}

function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx(), osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'sine'; osc.frequency.value = 320; gain.gain.value = 0.06;
    osc.connect(gain); gain.connect(ctx.destination); osc.start();
    osc.stop(ctx.currentTime + 0.14);
    osc.onended = () => { void ctx.close().catch(() => {}); };
  } catch { /* optional */ }
}

let nextRowSeq = 1;
function freshRowKey() {
  return `purchase-row-${nextRowSeq++}`;
}
function isDefiniteNonCommit(err: unknown): boolean {
  if (!(err instanceof HttpQueryError)) return false;
  if (['invalid-request', 'forbidden', 'unauthenticated', 'not-found', 'conflict', 'too-large'].includes(err.kind)) return true;
  return err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}
function rowScanSign(row: MatrixRow, bt: PurchaseBusinessType): 'IN' | 'OUT' | 'EMPTY' | 'MIXED' {
  if (bt === 'RETURN') return 'OUT';
  let hasPos = false, hasNeg = false;
  for (const cell of Object.values(row.cells)) {
    const q = normalizeCellQty(cell.quantity, bt);
    if (q !== null && q > 0n) hasPos = true;
    if (q !== null && q < 0n) hasNeg = true;
  }
  if (hasPos && hasNeg) return 'MIXED';
  if (hasPos) return 'IN';
  if (hasNeg) return 'OUT';
  return 'EMPTY';
}

export function buildInitialPurchaseRows(detail: PurchaseDetailDto): MatrixRow[] {
  const skuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>(detail.catalog.skus.map(s => [s.skuId, s]));
  const activeGroupSizes = new Map<string, Set<string>>(detail.catalog.sizeGroups.map(g => [g.sizeGroupId, new Set<string>(g.members.map(m => m.sizeId))]));
  const rows: MatrixRow[] = [];
  const rowMeta = new Map<string, { readonly sign: 'IN' | 'OUT' }>();
  for (const ln of detail.document.lines) {
    const cat = skuMap.get(ln.skuId);
    const priceDec = formatPurchaseDecimal(ln.unitPrice);
    const sign: 'IN' | 'OUT' = BigInt(ln.quantity) < 0n ? 'OUT' : 'IN';
    if (!cat) {
      const sizeKey = `sku:${ln.skuId}`;
      const key = freshRowKey();
      rows.push({
        key,
        productId: `snapshot:${ln.snapshot.productCode ?? ln.skuId}`,
        productCode: ln.snapshot.productCode ?? '未记录',
        productName: ln.snapshot.productName ?? '未记录',
        sizeGroupId: 'other',
        colorId: `snapshot:${ln.snapshot.colorName ?? ''}`,
        colorName: ln.snapshot.colorName ?? '未记录',
        fitId: `snapshot:${ln.snapshot.fitName ?? ''}`,
        fitName: ln.snapshot.fitName ?? '未记录',
        unitPrice: priceDec,
        cells: { [sizeKey]: { skuId: ln.skuId, lineId: ln.id, quantity: ln.quantity } },
        skuBySize: { [sizeKey]: ln.skuId },
      });
      rowMeta.set(key, { sign });
      continue;
    }
    let row = rows.find(r =>
      r.productId === cat.productId && r.colorId === cat.colorId && r.fitId === cat.fitId
      && r.unitPrice === priceDec && rowMeta.get(r.key)?.sign === sign && !Object.hasOwn(r.cells, cat.sizeId),
    );
    if (!row) {
      const skuBySize: Record<string, string> = {};
      const activeSizes = activeGroupSizes.get(cat.sizeGroupId);
      for (const s of detail.catalog.skus) {
        if (s.productId === cat.productId && s.colorId === cat.colorId && s.fitId === cat.fitId && (!activeSizes || activeSizes.has(s.sizeId))) {
          skuBySize[s.sizeId] = s.skuId;
        }
      }
      const key = freshRowKey();
      row = {
        key, productId: cat.productId, productCode: ln.snapshot.productCode ?? cat.productCode,
        productName: ln.snapshot.productName ?? cat.productName, sizeGroupId: cat.sizeGroupId,
        colorId: cat.colorId, colorName: ln.snapshot.colorName ?? cat.colorName,
        fitId: cat.fitId, fitName: ln.snapshot.fitName ?? cat.fitName,
        unitPrice: priceDec, cells: {}, skuBySize,
      };
      rowMeta.set(key, { sign });
      rows.push(row);
    }
    row.cells[cat.sizeId] = { skuId: ln.skuId, lineId: ln.id, quantity: ln.quantity };
  }
  return rows;
}

const MAX_REVERSIBLE_QTY = 9_223_372_036_854_775_807n;

function normalizeCellQty(raw: string, businessType: PurchaseBusinessType): bigint | null {
  const s = raw.trim();
  if (s === '' || s === '0' || s === '-0') return 0n;
  if (!/^-?[1-9]\d{0,18}$/.test(s)) return null;
  const n = BigInt(s);
  if (n < -MAX_REVERSIBLE_QTY || n > MAX_REVERSIBLE_QTY) return null;
  return businessType === 'RETURN' ? (n > 0n ? -n : n) : n;
}

export function PurchasesEditor(p: {
  scope: ReadScope;
  client: PurchaseHttpClient;
  currentForm: CurrentFormReader;
  productReader: ProductReadOnlyReader;
  responsibleStaff: DocumentResponsibleStaffCapability;
  currentEmployee: { readonly id: string; readonly name: string | null };
  initialDetail: PurchaseDetailDto | null;
  newRequestKey: () => string;
  back: () => void;
  onSaved: (id: string, approved: boolean) => void;
  onVoided: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onUnresolvedWriteChange?: (unresolved: boolean) => void;
  notify: (msg: string) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const initH = p.initialDetail?.document.header ?? null;
  const [date, setDate] = useState(initH?.businessDate ?? currentBusinessDate());
  const [businessType, setBusinessType] = useState<PurchaseBusinessType>(initH?.businessType ?? 'PURCHASE');
  const businessTypeRef = useRef<PurchaseBusinessType>(businessType);
  businessTypeRef.current = businessType;
  const [supplier, setSupplier] = useState<{ id: string; name: string } | null>(
    initH && p.initialDetail ? { id: initH.supplierId, name: p.initialDetail.references.supplierName } : null,
  );
  const [warehouse, setWarehouse] = useState<{ id: string; name: string } | null>(
    initH && p.initialDetail ? { id: initH.warehouseId, name: p.initialDetail.references.warehouseName } : null,
  );
  const [responsible, setResponsible] = useState<{ id: string; name: string } | null>(
    initH && p.initialDetail
      ? (initH.responsibleStaffId && p.initialDetail.references.responsibleName ? { id: initH.responsibleStaffId, name: p.initialDetail.references.responsibleName } : null)
      : (p.currentEmployee.name ? { id: p.currentEmployee.id, name: p.currentEmployee.name } : null),
  );
  const [note, setNote] = useState(initH?.note ?? '');
  const [rows, setRows] = useState<MatrixRow[]>(() => (p.initialDetail ? buildInitialPurchaseRows(p.initialDetail) : []));
  const rowsRef = useRef<MatrixRow[]>(rows);
  rowsRef.current = rows;
  const [savedDoc, setSavedDoc] = useState<{ id: string; version: number } | null>(() => (initH ? { id: initH.id, version: initH.version } : null));
  const savedDocRef = useRef<{ id: string; version: number } | null>(savedDoc);
  savedDocRef.current = savedDoc;
  const pinnedNewIdRef = useRef<string>(initH?.id ?? globalThis.crypto.randomUUID());
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const pendingSaveKeyRef = useRef<string | null>(null);
  const unconfirmedSaveKeyRef = useRef<string | null>(null);
  const editedDuringPendingSaveRef = useRef(false);
  const pendingApproveRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);
  const pendingVoidRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);
  const markDirty = () => {
    setDirty(true);
    dirtyRef.current = true;
    if (pendingSaveKeyRef.current !== null) editedDuringPendingSaveRef.current = true;
    p.onDirtyChange(true);
  };
  const markClean = () => {
    setDirty(false);
    dirtyRef.current = false;
    editedDuringPendingSaveRef.current = false;
    p.onDirtyChange(false);
  };
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [error, setError] = useState('');
  const [committedTerminal, setCommittedTerminal] = useState<{ readonly id: string; readonly status: 'APPROVED' | 'VOID' } | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [suppliers, setSuppliers] = useState<readonly PurchaseSupplierCandidateDto[]>([]);
  const [warehouses, setWarehouses] = useState<readonly TransferWarehouseReference[]>([]);
  const [sizeGroups, setSizeGroups] = useState<Map<string, DictionarySizeGroup>>(() => {
    const init = new Map<string, DictionarySizeGroup>();
    for (const g of p.initialDetail?.catalog.sizeGroups ?? []) {
      init.set(g.sizeGroupId, { id: g.sizeGroupId, name: g.name, sizes: g.members.map(m => ({ id: m.sizeId, name: m.name, displayOrder: m.displayOrder })) });
    }
    return init;
  });
  const [sizeNames, setSizeNames] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const g of p.initialDetail?.catalog.sizeGroups ?? []) {
      for (const m of g.members) init[m.sizeId] = m.name;
    }
    const initSkuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>((p.initialDetail?.catalog.skus ?? []).map(s => [s.skuId, s]));
    for (const ln of p.initialDetail?.document.lines ?? []) {
      const label = ln.snapshot.sizeName ?? '尺码';
      init[`sku:${ln.skuId}`] = label;
      const cat = initSkuMap.get(ln.skuId);
      if (cat && !init[cat.sizeId]) init[cat.sizeId] = label;
    }
    return init;
  });

  // Product picker state
  const [prodQuery, setProdQuery] = useState('');
  const [prodOpen, setProdOpen] = useState(false);
  const [prodItems, setProdItems] = useState<readonly CurrentFormProduct[]>([]);
  const [prodLoading, setProdLoading] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [pendingProd, setPendingProd] = useState<{
    product: CurrentFormProduct;
    skus: readonly CurrentFormSku[];
    defaultPrice: string;
    defaultSupplier?: { readonly id: string; readonly name: string } | null;
    colorId: string;
    fitId: string;
    fallbackColors?: ReadonlyArray<readonly [string, string]>;
    fallbackFits?: ReadonlyArray<readonly [string, string]>;
  } | null>(null);
  const prodInputRef = useRef<HTMLInputElement>(null);
  const selectSeqRef = useRef(0);

  // Scanner drawer state
  const [scanOpen, setScanOpen] = useState(false);
  const [scanAnchor, setScanAnchor] = useState<HTMLButtonElement | null>(null);
  const [scanMode, setScanMode] = useState<'IN' | 'OUT'>(businessType === 'RETURN' ? 'OUT' : 'IN');
  const [scanRaw, setScanRaw] = useState('');
  const [scanStatus, setScanStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const scanStatusRef = useRef(scanStatus);
  scanStatusRef.current = scanStatus;
  const scanQueueRef = useRef<Array<{ readonly code: string; readonly delta: bigint; readonly enqueuedType: PurchaseBusinessType }>>([]);
  const [scanQueuedCount, setScanQueuedCount] = useState(0);
  const scanFailedDeltaRef = useRef<bigint>(1n);
  const scanRetryNextRef = useRef<bigint | null>(null);
  const [scanRetryPending, setScanRetryPending] = useState(false);
  const scanDrainingRef = useRef(false);
  const syncUnresolved = (inFlight: boolean) => {
    p.onUnresolvedWriteChange?.(
      inFlight
      || scanDrainingRef.current
      || scanStatusRef.current === 'error'
      || scanRetryNextRef.current !== null
      || scanQueueRef.current.length > 0
      || pendingSaveKeyRef.current !== null
      || unconfirmedSaveKeyRef.current !== null
      || pendingApproveRef.current !== null
      || pendingVoidRef.current !== null,
    );
  };
  const [scanMsg, setScanMsg] = useState('');
  const [scanFailedCode, setScanFailedCode] = useState('');
  const [scanLog, setScanLog] = useState<{ key: string; code: string; name: string; spec: string; delta: number; after: string }[]>([]);
  const scanInputRef = useRef<HTMLInputElement>(null);
  const scanRetryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { p.onDirtyChange(dirty); }, [dirty, p.onDirtyChange]);
  useEffect(() => { if (businessType === 'RETURN') setScanMode('OUT'); }, [businessType]);

  // Initial load: warehouses (auto-default 多立方总仓), suppliers, size groups
  useEffect(() => {
    const signal = p.scope.signal;
    void p.client.readWarehouses('', 1, 50, signal).then(res => {
      if (signal.aborted) return;
      setWarehouses(res.items);
      if (!initH && res.items.length > 0) {
        const preferred = res.items.find(w => w.name === '多立方总仓')
          ?? res.items.find(w => w.name === '杭州多立方总仓')
          ?? res.items.find(w => w.name.includes('多立方总仓'))
          ?? res.items.find(w => w.name.includes('总仓'))
          ?? res.items[0]!;
        setWarehouse(prev => prev ?? { id: preferred.id, name: preferred.name });
      }
    }, err => { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); });
    void p.client.readSuppliers('', 1, 50, signal).then(res => { if (!signal.aborted) setSuppliers(res.items); }, () => {});
    void (async () => {
      try {
        for (let page = 1; ; page++) {
          const res = await p.currentForm.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
          if (signal.aborted) return;
          if (res.items.length > 0) {
            setSizeGroups(prev => {
              const next = new Map(prev);
              for (const g of res.items) next.set(g.id, g);
              return next;
            });
          }
          if (page * 100 >= res.total || res.items.length === 0) break;
        }
      } catch (err) {
        if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      }
    })();
  }, [p.scope]);

  // Keep size groups populated if detail has groups
  useEffect(() => {
    if (!p.initialDetail) return;
    setSizeGroups(prev => {
      const next = new Map(prev);
      for (const g of p.initialDetail!.catalog.sizeGroups) {
        if (!next.has(g.sizeGroupId)) {
          next.set(g.sizeGroupId, { id: g.sizeGroupId, name: g.name, sizes: g.members.map(m => ({ id: m.sizeId, name: m.name, displayOrder: m.displayOrder })) });
        }
      }
      return next;
    });
  }, [p.initialDetail]);

  const searchProducts = (q: string) => {
    setProdLoading(true);
    void p.currentForm.readProducts({ context: { kind: 'TRANSFER' }, search: q, page: 1, pageSize: 20 }, p.scope.signal)
      .then(res => { setProdItems(res.items); setPreviewId(res.items[0]?.id ?? null); }, () => {})
      .finally(() => setProdLoading(false));
  };

  const readProductDefaultInfo = async (productId: string): Promise<{
    readonly purchasePrice: string;
    readonly hasAnySkus: boolean | undefined;
    readonly supplier: { readonly id: string; readonly name: string } | null;
  }> => {
    const res = await p.client.readProductDefaults([productId], p.scope.signal);
    const item = res.items[0];
    const supplier = item?.supplierId && item.supplierName && item.supplierEnabled
      ? { id: item.supplierId, name: item.supplierName }
      : null;
    return { purchasePrice: item?.purchasePrice ?? '', hasAnySkus: item?.hasAnySkus, supplier };
  };

  const applyProductDefaults = async (productId: string): Promise<string> => {
    const info = await readProductDefaultInfo(productId);
    if (info.supplier && !p.scope.signal.aborted) setSupplier(prev => prev ?? info.supplier);
    return info.purchasePrice;
  };

  const loadAllProductSkus = async (productId: CurrentFormProduct['id']): Promise<CurrentFormSku[]> => {
    const first = await p.currentForm.readProductSkus({ context: { kind: 'TRANSFER' }, productId, page: 1, pageSize: 20 }, p.scope.signal);
    const items = [...first.items];
    const total = Number(first.exactTotal);
    for (let pg = 2; items.length < total && pg <= 300; pg++) {
      const next = await p.currentForm.readProductSkus({ context: { kind: 'TRANSFER' }, productId, page: pg, pageSize: 20 }, p.scope.signal);
      if (!next.items.length) break;
      items.push(...next.items);
    }
    if (items.length > 0) {
      setSizeNames(prev => {
        let changed = false;
        const next = { ...prev };
        for (const s of items) if (next[s.sizeId] !== s.sizeName) { next[s.sizeId] = s.sizeName; changed = true; }
        return changed ? next : prev;
      });
    }
    return items;
  };

  const loadEnabledSettings = async (kind: 'colors' | 'fits', isStale: () => boolean): Promise<Array<readonly [string, string]>> => {
    const fn = kind === 'colors'
      ? (p.currentForm as { readColors?: CurrentFormReader['readFits'] }).readColors
      : (p.currentForm as { readFits?: CurrentFormReader['readFits'] }).readFits;
    if (typeof fn !== 'function') return [];
    const out: Array<readonly [string, string]> = [];
    for (let pg = 1; ; pg++) {
      const res = await fn({ search: '', status: 'normal', page: pg, pageSize: 100 }, p.scope.signal);
      if (isStale()) return [];
      for (const item of res.items) if (item.enabled) out.push([item.id, item.name] as const);
      if (pg * 100 >= res.total || res.items.length === 0) break;
    }
    return out;
  };

  const selectProduct = async (prod: CurrentFormProduct) => {
    const seq = ++selectSeqRef.current;
    const isStale = () => selectSeqRef.current !== seq || p.scope.signal.aborted;
    setProdOpen(false); setPendingProd(null); setProdQuery(`${prod.code} ${prod.name}`); setError('');
    try {
      const [skus, defaults] = await Promise.all([
        loadAllProductSkus(prod.id),
        readProductDefaultInfo(prod.id),
      ]);
      if (isStale()) return;
      const defaultPrice = defaults.purchasePrice;
      if (skus.length === 0) {
        if (defaults.hasAnySkus !== false) {
          setError('该商品现有规格均已停用，请先在商品信息中启用规格后再录入。');
          setProdQuery(''); setPendingProd(null);
          return;
        }
        const [fallbackColors, fallbackFits] = await Promise.all([
          loadEnabledSettings('colors', isStale),
          loadEnabledSettings('fits', isStale),
        ]);
        if (isStale()) return;
        if (!fallbackColors.length || !fallbackFits.length) {
          setError('该商品暂无已建规格，且当前无启用中的颜色或版型可选。');
          setProdQuery(''); setPendingProd(null);
          return;
        }
        if (fallbackColors.length === 1 && fallbackFits.length === 1) {
          if (defaults.supplier) setSupplier(prev => prev ?? defaults.supplier);
          addColorFitRow(prod, [], fallbackColors[0]![0], fallbackColors[0]![1], fallbackFits[0]![0], fallbackFits[0]![1], defaultPrice);
          setProdQuery(''); setPendingProd(null);
        } else {
          setPendingProd({
            product: prod, skus: [], defaultPrice, defaultSupplier: defaults.supplier,
            colorId: fallbackColors[0]![0], fitId: fallbackFits[0]![0],
            fallbackColors, fallbackFits,
          });
        }
        return;
      }
      const colors = [...new Map(skus.map(s => [s.colorId, s.colorName])).entries()];
      const fits = [...new Map(skus.map(s => [s.fitId, s.fitName])).entries()];
      if (colors.length === 1 && fits.length === 1) {
        if (defaults.supplier) setSupplier(prev => prev ?? defaults.supplier);
        addColorFitRow(prod, skus, colors[0]![0], colors[0]![1], fits[0]![0], fits[0]![1], defaultPrice);
        setProdQuery(''); setPendingProd(null);
      } else {
        const firstColorId = colors[0]?.[0] ?? '';
        const firstFitId = skus.find(s => s.colorId === firstColorId)?.fitId ?? '';
        setPendingProd({ product: prod, skus, defaultPrice, defaultSupplier: defaults.supplier, colorId: firstColorId, fitId: firstFitId });
      }
    } catch (err) {
      if (isStale()) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError('商品规格或默认进价读取失败，请重试。');
    }
  };

  const addColorFitRow = (prod: CurrentFormProduct, skus: readonly CurrentFormSku[], colorId: string, colorName: string, fitId: string, fitName: string, unitPrice: string) => {
    const skuBySize: Record<string, string> = {};
    for (const s of skus) if (s.colorId === colorId && s.fitId === fitId) skuBySize[s.sizeId] = s.id;
    setRows(prev => {
      if (prev.some(r => r.productId === prod.id && r.colorId === colorId && r.fitId === fitId && r.unitPrice === unitPrice)) return prev;
      return [...prev, { key: freshRowKey(), productId: prod.id, productCode: prod.code, productName: prod.name, sizeGroupId: prod.sizeGroupId ?? skus[0]?.sizeGroupId ?? 'other', colorId, colorName, fitId, fitName, unitPrice, cells: {}, skuBySize }];
    });
    markDirty();
  };

  const updateCell = (rowKey: string, sizeId: string, value: string) => {
    setRows(prev => prev.map(r => r.key !== rowKey ? r : {
      ...r, cells: { ...r.cells, [sizeId]: { ...(r.cells[sizeId] ?? {}), ...(r.skuBySize[sizeId] ? { skuId: r.skuBySize[sizeId] } : {}), quantity: value } },
    }));
    markDirty();
  };
  const updatePrice = (rowKey: string, value: string) => {
    setRows(prev => prev.map(r => r.key === rowKey ? { ...r, unitPrice: value } : r));
    markDirty();
  };
  const removeRow = (rowKey: string) => {
    setRows(prev => prev.filter(r => r.key !== rowKey));
    markDirty();
  };

  // Sequential barcode scan queue with immediate input clear and error lock (preserving remaining queued scans)
  const lockScanError = (code: string, delta: bigint, message: string) => {
    setScanFailedCode(code);
    scanFailedDeltaRef.current = delta;
    setScanMsg(message);
    setScanStatus('error');
    scanStatusRef.current = 'error';
    setScanQueuedCount(scanQueueRef.current.length);
    syncUnresolved(busyRef.current);
    playScanBeep();
    requestAnimationFrame(() => scanRetryRef.current?.focus({ preventScroll: true }));
  };

  const isScanLocked = () => scanStatusRef.current === 'error';

  const drainScanQueue = async () => {
    if (scanDrainingRef.current) return;
    scanDrainingRef.current = true;
    syncUnresolved(busyRef.current);
    setScanStatus('loading');
    scanStatusRef.current = 'loading';
    setScanMsg('');
    try {
      while (scanQueueRef.current.length > 0) {
        if (!p.scope.active) {
          scanQueueRef.current.length = 0;
          break;
        }
        if (busyRef.current || isScanLocked()) break;
        const { code, delta, enqueuedType } = scanQueueRef.current.shift()!;
        setScanQueuedCount(scanQueueRef.current.length);
        if (businessTypeRef.current !== enqueuedType) {
          lockScanError(code, delta, '扫码核对期间单据业务类型已变更，已暂停写入，请确认业务类型后重新扫码。');
          return;
        }
        try {
          const res = await p.currentForm.readBarcode({ context: { kind: 'TRANSFER_DRAFT' }, barcode: code }, p.scope.signal);
          if (res.state !== 'FOUND' || !res.sku) {
            lockScanError(code, delta, res.state === 'UNAVAILABLE' ? '该条码对应的商品规格已停用，请核对吊牌。' : '未找到对应商品条码，请检查吊牌或商品条码档案。');
            return;
          }
          const sku = res.sku;
          const defaultPrice = await applyProductDefaults(sku.productId);
          if (businessTypeRef.current !== enqueuedType) {
            lockScanError(code, delta, '扫码核对期间单据业务类型已变更，已暂停写入，请确认业务类型后重新扫码。');
            return;
          }
          setSizeNames(prev => prev[sku.sizeId] === sku.sizeName ? prev : { ...prev, [sku.sizeId]: sku.sizeName });
          const wantedSign: 'IN' | 'OUT' = delta < 0n ? 'OUT' : 'IN';
          const prev = rowsRef.current;
          const compatible = (r: MatrixRow) => {
            const sign = rowScanSign(r, enqueuedType);
            return sign === wantedSign || sign === 'EMPTY';
          };
          const cellMatchesSign = (r: MatrixRow) => {
            const rawCell = r.cells[sku.sizeId]?.quantity?.trim() ?? '';
            if (!rawCell) return false;
            const cellQty = normalizeCellQty(rawCell, enqueuedType);
            if (cellQty === null || cellQty === 0n) return false;
            return (cellQty < 0n ? 'OUT' : 'IN') === wantedSign;
          };
          const sameSize = prev.map((r, i) => (r.productId === sku.productId && r.colorId === sku.colorId && r.fitId === sku.fitId && cellMatchesSign(r) ? i : -1)).filter(i => i >= 0);
          let idx = sameSize.length === 1 ? sameSize[0]! : -1;
          if (idx < 0) {
            idx = prev.findIndex(r => r.productId === sku.productId && r.colorId === sku.colorId && r.fitId === sku.fitId && r.unitPrice === defaultPrice && compatible(r));
          }
          let afterQty = delta.toString();
          let nextRows: MatrixRow[];
          if (idx >= 0) {
            const target = prev[idx]!;
            const rawExisting = target.cells[sku.sizeId]?.quantity ?? '';
            const oldVal = normalizeCellQty(rawExisting, enqueuedType);
            if (oldVal === null) {
              lockScanError(code, delta, '当前规格已有非法或超限数量，请先核对主表明细后再扫码。');
              return;
            }
            const nextVal = oldVal + delta;
            if (nextVal < -MAX_REVERSIBLE_QTY || nextVal > MAX_REVERSIBLE_QTY) {
              lockScanError(code, delta, '扫码后数量超出系统上限，请拆单录入。');
              return;
            }
            afterQty = nextVal.toString();
            const nextCells = { ...target.cells, [sku.sizeId]: { ...(target.cells[sku.sizeId] ?? {}), skuId: sku.id, quantity: nextVal === 0n ? '' : nextVal.toString() } };
            nextRows = [...prev];
            nextRows[idx] = { ...target, skuBySize: { ...target.skuBySize, [sku.sizeId]: sku.id }, cells: nextCells };
          } else {
            nextRows = [...prev, {
              key: freshRowKey(),
              productId: sku.productId, productCode: sku.productCode, productName: sku.productName,
              sizeGroupId: sku.sizeGroupId, colorId: sku.colorId, colorName: sku.colorName, fitId: sku.fitId, fitName: sku.fitName,
              unitPrice: defaultPrice, skuBySize: { [sku.sizeId]: sku.id },
              cells: { [sku.sizeId]: { skuId: sku.id, quantity: afterQty } },
            }];
          }
          rowsRef.current = nextRows;
          setRows(nextRows);
          markDirty();
          setScanMsg(`${sku.productCode} ${sku.productName} · ${sku.colorName}/${sku.fitName}/${sku.sizeName}（当前 ${afterQty} 件）`);
          setScanLog(oldLog => [{ key: `${Date.now()}-${Math.random()}-${sku.id}`, code: sku.productCode, name: sku.productName, spec: `${sku.colorName}/${sku.fitName}/${sku.sizeName}`, delta: Number(delta), after: afterQty }, ...oldLog].slice(0, 60));
        } catch (err) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) { scanQueueRef.current.length = 0; p.denied(err); return; }
          lockScanError(code, delta, '条码核对失败，已暂停扫码，请重试。');
          return;
        }
      }
      if (!isScanLocked()) {
        setScanStatus('success');
        scanStatusRef.current = 'success';
        requestAnimationFrame(() => scanInputRef.current?.focus({ preventScroll: true }));
      }
    } finally {
      scanDrainingRef.current = false;
      setScanQueuedCount(scanQueueRef.current.length);
      syncUnresolved(busyRef.current);
    }
  };

  const enqueueScan = (rawValue?: string) => {
    if (busyRef.current || isScanLocked()) return;
    const code = (rawValue ?? scanInputRef.current?.value ?? scanRaw).trim();
    if (!code) return;
    if (scanInputRef.current) scanInputRef.current.value = '';
    setScanRaw('');
    const currentType = businessTypeRef.current;
    const retryDelta = scanRetryNextRef.current;
    const delta = retryDelta !== null ? (currentType === 'RETURN' ? -1n : retryDelta) : ((currentType === 'RETURN' || scanMode === 'OUT') ? -1n : 1n);
    if (retryDelta !== null) {
      scanRetryNextRef.current = null;
      setScanRetryPending(false);
      scanQueueRef.current.unshift({ code, delta, enqueuedType: currentType });
    } else {
      scanQueueRef.current.push({ code, delta, enqueuedType: currentType });
    }
    setScanQueuedCount(scanQueueRef.current.length);
    syncUnresolved(busyRef.current);
    if (!scanDrainingRef.current) void drainScanQueue();
  };

  useLayoutEffect(() => {
    if (!scanOpen) return;
    document.body.classList.add('transfer-scan-open');
    scanInputRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.classList.remove('transfer-scan-open');
      if (scanAnchor?.isConnected) scanAnchor.focus({ preventScroll: true });
    };
  }, [scanOpen, scanAnchor]);

  // Compute totals & build payload
  const summary = useMemo(() => {
    let inQty = 0n, retQty = 0n, netAmount = 0n;
    const products = new Set<string>();
    const rowStats = new Map<string, { qty: bigint; amount: bigint; priceValid: boolean }>();
    for (const r of rows) {
      const priceMinor = parsePriceToMinor(r.unitPrice);
      let rowQty = 0n;
      for (const cell of Object.values(r.cells)) {
        const q = normalizeCellQty(cell.quantity, businessType);
        if (q !== null && q !== 0n) {
          rowQty += q;
          if (q > 0n) inQty += q; else retQty -= q;
          products.add(r.productId);
        }
      }
      const amt = priceMinor !== null ? rowQty * priceMinor : 0n;
      netAmount += amt;
      rowStats.set(r.key, { qty: rowQty, amount: amt, priceValid: rowQty !== 0n ? priceMinor !== null : (r.unitPrice.trim() === '' || priceMinor !== null) });
    }
    return { styles: products.size, inQty, retQty, netQty: inQty - retQty, netAmount, rowStats };
  }, [rows, businessType]);

  const collectLines = (): { lines?: PurchaseSaveLineInput[]; error?: string } => {
    if (!date) return { error: '请选择单据日期。' };
    if (!supplier) return { error: '请选择供应商。' };
    if (!warehouse) return { error: '请选择仓库。' };
    const lines: PurchaseSaveLineInput[] = [];
    for (const r of rows) {
      const activeCells: Array<{ sizeId: string; cell: MatrixCell; q: bigint }> = [];
      for (const [sizeId, cell] of Object.entries(r.cells)) {
        const raw = cell.quantity.trim();
        if (raw === '' || raw === '0') continue;
        const q = normalizeCellQty(raw, businessType);
        if (q === null) return { error: `「${r.productCode} ${r.colorName}」数量必须为整数。` };
        if (q === 0n) continue;
        activeCells.push({ sizeId, cell, q });
      }
      if (!activeCells.length) continue;
      const priceMinor = parsePriceToMinor(r.unitPrice);
      if (priceMinor === null) return { error: `「${r.productCode} ${r.colorName}」进货单价格式不正确（需为非负数，最多两位小数）。` };
      const unitPrice = formatPurchaseDecimal(priceMinor.toString());
      for (const { sizeId, cell, q } of activeCells) {
        const skuId = cell.skuId ?? r.skuBySize[sizeId];
        lines.push({
          ...(cell.lineId ? { lineId: cell.lineId } : {}),
          ...(skuId ? { skuId } : { spec: { productId: r.productId, colorId: r.colorId, fitId: r.fitId, sizeId } }),
          quantity: q.toString(),
          unitPrice,
        });
      }
    }
    if (!lines.length) return { error: '请至少录入一条数量不为 0 的商品明细。' };
    if (lines.length > 200) return { error: '单张进货单最多支持 200 条非零规格明细，请拆单录入。' };
    return { lines };
  };

  const handleTerminalRecovered = (id: string, status: 'APPROVED' | 'VOID') => {
    pendingApproveRef.current = null;
    pendingVoidRef.current = null;
    pendingSaveKeyRef.current = null;
    unconfirmedSaveKeyRef.current = null;
    syncUnresolved(false);
    if (!dirtyRef.current) {
      markClean();
      setConfirmVoid(false);
      if (status === 'APPROVED') {
        p.notify(businessType === 'RETURN' ? '进货退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。');
        p.onSaved(id, true);
      } else {
        p.notify('进货单已作废。');
        p.onVoided();
      }
      return;
    }
    setConfirmVoid(false);
    setCommittedTerminal({ id, status });
    setError(status === 'APPROVED'
      ? '原进货单此前已完成审核，您刚才修改的内容未被保存；请先查看已审核单据并弃审后再修改。'
      : '原进货单此前已作废，您刚才修改的内容未被保存。');
  };

  const submitSave = async (andApprove: boolean) => {
    if (busyRef.current || scanStatusRef.current === 'loading' || committedTerminal !== null) return;
    if (scanStatusRef.current === 'error' || scanRetryNextRef.current !== null || scanQueueRef.current.length > 0) {
      setError('扫码抽屉中尚有未处理的失败条码或待处理队列，请先处理后再提交。');
      return;
    }
    setBusy(true); busyRef.current = true; setError(''); syncUnresolved(true);
    try {
      // Check any uncertain prior APPROVE / VOID receipt FIRST before validating or re-saving edits
      if (pendingApproveRef.current !== null) {
        const rec = await p.client.readReceipt(pendingApproveRef.current.requestKey, p.scope.signal);
        if (rec !== null) {
          handleTerminalRecovered(rec.purchaseId, 'APPROVED');
          return;
        }
        if (dirtyRef.current || !andApprove) pendingApproveRef.current = null;
      }
      if (pendingVoidRef.current !== null) {
        const rec = await p.client.readReceipt(pendingVoidRef.current.requestKey, p.scope.signal);
        if (rec !== null) {
          handleTerminalRecovered(rec.purchaseId, 'VOID');
          return;
        }
        pendingVoidRef.current = null;
      }
      const check = collectLines();
      if (check.error || !check.lines) { setError(check.error ?? '请检查表单输入。'); return; }
      let target = savedDocRef.current;
      let reuseSaveKey: string | null = null;
      let recoveredUneditedSave = false;
      // Recover any uncertain prior SAVE via server receipt before deciding whether to SAVE again
      if (pendingSaveKeyRef.current !== null) {
        const prevKey = pendingSaveKeyRef.current;
        const recovered = await p.client.readReceipt(prevKey, p.scope.signal);
        if (recovered !== null) {
          pendingSaveKeyRef.current = null;
          unconfirmedSaveKeyRef.current = null;
          target = { id: recovered.purchaseId, version: recovered.version };
          savedDocRef.current = target;
          setSavedDoc(target);
          pendingApproveRef.current = null;
          if (!editedDuringPendingSaveRef.current) { markClean(); recoveredUneditedSave = true; }
          else editedDuringPendingSaveRef.current = false;
        } else if (!editedDuringPendingSaveRef.current) {
          // Receipt not found yet (possible slow in-flight POST): keep the same requestKey
          reuseSaveKey = prevKey;
        } else {
          unconfirmedSaveKeyRef.current = prevKey;
          pendingSaveKeyRef.current = null;
          editedDuringPendingSaveRef.current = false;
        }
      } else if (unconfirmedSaveKeyRef.current !== null) {
        const recovered = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal);
        if (recovered !== null) {
          unconfirmedSaveKeyRef.current = null;
          target = { id: recovered.purchaseId, version: recovered.version };
          savedDocRef.current = target;
          setSavedDoc(target);
          pendingApproveRef.current = null;
        }
      }
      if ((!andApprove && !recoveredUneditedSave) || !target || dirtyRef.current) {
        const runSave = async (purchaseId: string, expectedVersion: number | null, requestKey: string) => {
          pendingSaveKeyRef.current = requestKey;
          editedDuringPendingSaveRef.current = false;
          try {
            const saveRes = await p.client.save(requestKey, {
              purchaseId,
              expectedVersion,
              businessDate: date,
              businessType,
              supplierId: supplier!.id,
              warehouseId: warehouse!.id,
              responsibleStaffId: responsible?.id ?? null,
              note: note.trim() || null,
              lines: check.lines!,
            }, p.scope.signal);
            pendingSaveKeyRef.current = null;
            unconfirmedSaveKeyRef.current = null;
            pendingApproveRef.current = null;
            target = { id: saveRes.purchaseId, version: saveRes.version };
            savedDocRef.current = target;
            setSavedDoc(target);
            markClean();
            return target;
          } catch (e) {
            if (isDefiniteNonCommit(e)) { pendingSaveKeyRef.current = null; editedDuringPendingSaveRef.current = false; }
            throw e;
          }
        };
        const saveKey = reuseSaveKey ?? p.newRequestKey();
        try {
          target = await runSave(target?.id ?? pinnedNewIdRef.current, target?.version ?? null, saveKey);
        } catch (saveErr) {
          if (saveErr instanceof HttpQueryError && saveErr.kind === 'conflict') {
            const lookupId = target?.id ?? pinnedNewIdRef.current;
            let existing: PurchaseDetailDto | null = null;
            try { existing = await p.client.readDetail(lookupId, p.scope.signal); } catch { existing = null; }
            if (existing?.document.header.status === 'APPROVED') {
              handleTerminalRecovered(existing.document.header.id, 'APPROVED');
              return;
            }
            if (existing?.document.header.status === 'VOID') {
              handleTerminalRecovered(existing.document.header.id, 'VOID');
              return;
            }
            if (unconfirmedSaveKeyRef.current !== null) {
              const lateSave = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal);
              unconfirmedSaveKeyRef.current = null;
              if (lateSave !== null) {
                const adopted = { id: lateSave.purchaseId, version: lateSave.version };
                savedDocRef.current = adopted;
                setSavedDoc(adopted);
                pendingSaveKeyRef.current = null;
                target = await runSave(adopted.id, adopted.version, p.newRequestKey());
              } else {
                pendingSaveKeyRef.current = null;
                throw saveErr;
              }
            } else {
              pendingSaveKeyRef.current = null;
              throw saveErr;
            }
          } else {
            if (isDefiniteNonCommit(saveErr)) { pendingSaveKeyRef.current = null; editedDuringPendingSaveRef.current = false; }
            throw saveErr;
          }
        }
      }
      if (!target) throw new Error('进货单保存状态异常，请重试。');
      if (andApprove) {
        const targetKey = `${target.id}:${target.version}`;
        let approveKey: string;
        if (pendingApproveRef.current?.targetKey === targetKey) {
          const prevApproveKey = pendingApproveRef.current.requestKey;
          const recoveredApprove = await p.client.readReceipt(prevApproveKey, p.scope.signal);
          if (recoveredApprove !== null) {
            pendingApproveRef.current = null;
            markClean(); syncUnresolved(false);
            p.notify(businessType === 'RETURN' ? '进货退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。');
            p.onSaved(target.id, true);
            return;
          }
          // Receipt not found yet: reuse the exact same approveKey so a late in-flight APPROVE cannot race and trigger 409
          approveKey = prevApproveKey;
        } else {
          approveKey = p.newRequestKey();
        }
        pendingApproveRef.current = { requestKey: approveKey, targetKey };
        try {
          await p.client.transition('APPROVE', approveKey, target.id, target.version, p.scope.signal);
          pendingApproveRef.current = null;
        } catch (approveErr) {
          if (isDefiniteNonCommit(approveErr)) pendingApproveRef.current = null;
          if (approveErr instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(approveErr.kind)) { p.denied(approveErr); return; }
          const approveLabel = businessType === 'RETURN' ? '审核退货' : '审核入库';
          const reason = approveErr instanceof Error ? approveErr.message : '审核未完成';
          setError(`草稿已保存，但审核失败：${reason}。可直接再次点击「${approveLabel}」重试，不会重复建单。`);
          return;
        }
      }
      pendingSaveKeyRef.current = null;
      unconfirmedSaveKeyRef.current = null;
      pendingApproveRef.current = null;
      pendingVoidRef.current = null;
      markClean(); syncUnresolved(false);
      p.notify(andApprove ? (businessType === 'RETURN' ? '进货退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。') : '进货单草稿已保存。');
      p.onSaved(target.id, andApprove);
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '提交失败，请检查后重试。');
    } finally { setBusy(false); busyRef.current = false; syncUnresolved(false); }
  };

  const doVoid = async () => {
    let target = savedDocRef.current;
    if (!target || busyRef.current || scanStatusRef.current === 'loading' || scanStatusRef.current === 'error' || scanRetryNextRef.current !== null || scanQueueRef.current.length > 0 || committedTerminal !== null) return;
    setBusy(true); busyRef.current = true; setError(''); syncUnresolved(true);
    try {
      if (pendingApproveRef.current !== null) {
        const rec = await p.client.readReceipt(pendingApproveRef.current.requestKey, p.scope.signal);
        if (rec !== null) {
          handleTerminalRecovered(rec.purchaseId, 'APPROVED');
          return;
        }
        pendingApproveRef.current = null;
      }
      if (pendingSaveKeyRef.current !== null) {
        const prevSaveKey = pendingSaveKeyRef.current;
        const rec = await p.client.readReceipt(prevSaveKey, p.scope.signal);
        if (rec !== null) {
          pendingSaveKeyRef.current = null;
          unconfirmedSaveKeyRef.current = null;
          target = { id: rec.purchaseId, version: rec.version };
          savedDocRef.current = target;
          setSavedDoc(target);
        } else {
          unconfirmedSaveKeyRef.current = prevSaveKey;
          pendingSaveKeyRef.current = null;
        }
      } else if (unconfirmedSaveKeyRef.current !== null) {
        const rec = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal);
        if (rec !== null) {
          unconfirmedSaveKeyRef.current = null;
          target = { id: rec.purchaseId, version: rec.version };
          savedDocRef.current = target;
          setSavedDoc(target);
        }
      }
      const targetKey = `${target.id}:${target.version}`;
      let voidKey: string;
      if (pendingVoidRef.current?.targetKey === targetKey) {
        const prevVoidKey = pendingVoidRef.current.requestKey;
        const recovered = await p.client.readReceipt(prevVoidKey, p.scope.signal);
        if (recovered !== null) {
          handleTerminalRecovered(recovered.purchaseId, 'VOID');
          return;
        }
        voidKey = prevVoidKey;
      } else {
        voidKey = p.newRequestKey();
      }
      pendingVoidRef.current = { requestKey: voidKey, targetKey };
      await p.client.transition('VOID', voidKey, target.id, target.version, p.scope.signal);
      pendingVoidRef.current = null;
      pendingSaveKeyRef.current = null;
      unconfirmedSaveKeyRef.current = null;
      pendingApproveRef.current = null;
      markClean(); setConfirmVoid(false); syncUnresolved(false);
      p.notify('进货单已作废。');
      p.onVoided();
    } catch (err) {
      if (err instanceof HttpQueryError && err.kind === 'conflict') {
        let existing: PurchaseDetailDto | null = null;
        try { existing = await p.client.readDetail(target.id, p.scope.signal); } catch { existing = null; }
        if (existing?.document.header.status === 'APPROVED' || existing?.document.header.status === 'VOID') {
          handleTerminalRecovered(existing.document.header.id, existing.document.header.status);
          return;
        }
        if (unconfirmedSaveKeyRef.current !== null) {
          try {
            const lateSave = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal);
            unconfirmedSaveKeyRef.current = null;
            if (lateSave !== null) {
              pendingSaveKeyRef.current = null;
              pendingVoidRef.current = null;
              const adopted = { id: lateSave.purchaseId, version: lateSave.version };
              savedDocRef.current = adopted;
              setSavedDoc(adopted);
              setError('本窗口先前的保存刚刚完成，请再次点击确认作废。');
              return;
            }
          } catch (recErr) {
            pendingVoidRef.current = null;
            if (recErr instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(recErr.kind)) p.denied(recErr);
            else setError('网络异常，无法确认先前保存状态，请稍后重试。');
            return;
          }
        }
        pendingVoidRef.current = null;
        setConfirmVoid(false);
        setError('该进货单草稿已在其他窗口更新，请返回列表重新打开核对最新明细后再操作。');
        return;
      }
      if (isDefiniteNonCommit(err)) pendingVoidRef.current = null;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '作废失败，请重试。');
    } finally { setBusy(false); busyRef.current = false; syncUnresolved(false); }
  };

  const sections = useMemo(() => {
    const groupIds = [...new Set(rows.map(r => r.sizeGroupId))];
    return groupIds.map(gid => {
      const secRows = rows.filter(r => r.sizeGroupId === gid);
      const group = sizeGroups.get(gid);
      const baseSizes: Array<{ readonly id: string; readonly name: string; readonly displayOrder: number; readonly retainedOnly: boolean }> =
        (group?.sizes ?? []).map(s => ({ ...s, retainedOnly: false }));
      const knownIds = new Set(baseSizes.map(s => s.id));
      for (const r of secRows) {
        for (const sid of [...Object.keys(r.skuBySize), ...Object.keys(r.cells)]) {
          if (!knownIds.has(sid)) {
            knownIds.add(sid);
            baseSizes.push({ id: sid, name: sizeNames[sid] ?? '尺码', displayOrder: 9999, retainedOnly: group !== undefined || gid === 'other' });
          }
        }
      }
      return { id: gid, name: group?.name ?? '尺码', sizes: baseSizes, rows: secRows };
    });
  }, [rows, sizeGroups, sizeNames]);

  const savedOutput = useMemo(() => (p.initialDetail ? purchaseDocumentOutput(p.initialDetail) : null), [p.initialDetail]);

  return (
    <section className="tc-workbench tc-editor transfer-editor transfer-proposal-editor purchase-editor">
      <div className="tc-head">
        <button type="button" className="btn" onClick={p.back}>返回列表</button>
        <h1>{savedDoc ? '编辑进货单' : '新建进货单'}</h1>
        <span className="tc-status" data-document-status="pending">未审核</span>
        <span id="tc-save-state">{dirty ? '· 有未保存修改' : savedDoc ? '· 已保存' : '· 未保存'}</span>
        <div className="actions">
          {savedDoc && <button type="button" className="btn" onClick={() => setHistoryOpen(true)}>操作记录</button>}
          {savedOutput && !dirty && initH && savedDoc?.version === initH.version && <DocumentOutputActions sourceKey={`purchase:${initH.id}:${initH.version}`} getDocument={() => savedOutput} />}
          {savedDoc && <button type="button" className="btn danger" disabled={busy || scanStatus === 'loading' || scanStatus === 'error' || scanRetryPending || scanQueuedCount > 0 || committedTerminal !== null} onClick={() => setConfirmVoid(true)}>作废</button>}
          <button type="button" className="btn" disabled={busy || scanStatus === 'loading' || scanStatus === 'error' || scanRetryPending || scanQueuedCount > 0 || committedTerminal !== null} onClick={() => void submitSave(false)}>保存草稿</button>
          <button type="button" className="btn primary" disabled={busy || scanStatus === 'loading' || scanStatus === 'error' || scanRetryPending || scanQueuedCount > 0 || committedTerminal !== null} onClick={() => void submitSave(true)}>{businessType === 'RETURN' ? '审核退货' : '审核入库'}</button>
        </div>
      </div>

      <div className="tc-doc-header">
        <div className="purchase-doc-grid">
          <label className="tc-gold-field">
            <span className="tc-required-label">单据日期<span className="ui-required"> *</span></span>
            <span className="tc-arco-date-host"><SourceDate required label="单据日期" value={date} disabled={busy} change={v => { setDate(v ?? currentBusinessDate()); markDirty(); }} /></span>
          </label>
          <label className="tc-gold-field">
            <span className="tc-required-label">业务类型<span className="ui-required"> *</span></span>
            <select aria-label="业务类型" className="purchase-native-select" value={businessType} disabled={busy || scanStatus === 'loading' || scanStatus === 'error' || scanRetryPending || scanQueuedCount > 0 || committedTerminal !== null} onChange={e => { setBusinessType(e.target.value as PurchaseBusinessType); markDirty(); }}>
              <option value="PURCHASE">{purchaseBusinessTypeLabels.PURCHASE}</option>
              <option value="RETURN">{purchaseBusinessTypeLabels.RETURN}</option>
            </select>
          </label>
          <label className="tc-gold-field">
            <span className="tc-required-label">供应商<span className="ui-required"> *</span></span>
            <SourceControl css={singleCss}>{(portal) => (
              <FlatSelect className="ui-flat-select" aria-label="供应商" placeholder="搜索并选择供应商" value={supplier?.id} disabled={busy} showSearch filterOption={false}
                getPopupContainer={() => portal}
                onSearch={q => void p.client.readSuppliers(q, 1, 50, p.scope.signal).then(res => setSuppliers(res.items), () => {})}
                onChange={val => { const found = suppliers.find(s => s.id === val); if (found) { setSupplier({ id: found.id, name: found.name }); markDirty(); } }}
                renderFormat={() => <span className="ui-single-tag">{supplier?.name ?? ''}</span>}>
                {(supplier && !suppliers.some(s => s.id === supplier.id) ? [{ id: supplier.id, name: supplier.name, code: '' }, ...suppliers] : suppliers)
                  .map(s => <Select.Option key={s.id} value={s.id}>{s.name}{s.code ? ` (${s.code})` : ''}</Select.Option>)}
              </FlatSelect>
            )}</SourceControl>
          </label>
          <label className="tc-gold-field">
            <span className="tc-required-label">仓库<span className="ui-required"> *</span></span>
            <SourceControl css={singleCss}>{(portal) => (
              <FlatSelect className="ui-flat-select" aria-label="仓库" placeholder="选择仓库" value={warehouse?.id} disabled={busy} showSearch filterOption={false}
                getPopupContainer={() => portal}
                onSearch={q => void p.client.readWarehouses(q, 1, 50, p.scope.signal).then(res => setWarehouses(res.items), () => {})}
                onChange={val => { const found = warehouses.find(w => w.id === val); if (found) { setWarehouse({ id: found.id, name: found.name }); markDirty(); } }}
                renderFormat={() => <span className="ui-single-tag">{warehouse?.name ?? ''}</span>}>
                {(warehouse && !warehouses.some(w => w.id === warehouse.id) ? [{ id: warehouse.id, name: warehouse.name }, ...warehouses] : warehouses)
                  .map(w => <Select.Option key={w.id} value={w.id}>{w.name}</Select.Option>)}
              </FlatSelect>
            )}</SourceControl>
          </label>
          <label className="tc-gold-field tc-gold-meta"><span>单号</span><strong className="tc-doc-number-value">{initH?.number ?? '保存后生成'}</strong></label>
          <label className="tc-gold-field tc-gold-meta">
            <span>负责人</span>
            <ResponsibleSelect scope={p.scope} capability={p.responsibleStaff} selected={responsible} disabled={busy} denied={p.denied}
              change={val => { setResponsible(val); markDirty(); }} />
          </label>
          <div className="tc-gold-entry-actions">
            <button type="button" className="btn primary" disabled={busy} onClick={e => { setScanAnchor(e.currentTarget); setScanOpen(true); }}>扫码录入</button>
          </div>
        </div>
      </div>

      <label className="tc-note-row"><span>备注</span><input aria-label="备注" placeholder="输入本单备注（可选）" disabled={busy} value={note} onChange={e => { setNote(e.target.value); markDirty(); }} /></label>
      {error && (
        <div id="tc-error" role="alert">
          <span>{error}</span>
          {committedTerminal?.status === 'APPROVED' && (
            <button type="button" className="btn" style={{ marginLeft: 10 }} onClick={() => { markClean(); p.onSaved(committedTerminal.id, true); }}>查看已审核单据</button>
          )}
          {committedTerminal?.status === 'VOID' && (
            <button type="button" className="btn" style={{ marginLeft: 10 }} onClick={() => { markClean(); p.onVoided(); }}>返回进货单列表</button>
          )}
        </div>
      )}

      <div className="tc-layout mx-transfer-layout">
        <div className="tc-main">
          <div className="tc-section-head">
            <strong>进货明细</strong>
            <span className="hint">{businessType === 'RETURN' ? '采购退货：直接录入退货件数（自动按红字退货扣减库存与应付）' : '普通采购：支持同单正数入库与负数退回混录，自动轧差应付净额'}</span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <ProposalTrigger width={Math.min(680, window.innerWidth - 24)} visible={prodOpen} close={() => setProdOpen(false)} popup={() => (
              <div className="product-finder pf-inventory-style" style={{ position: 'relative', width: '100%' }} role="dialog" aria-label="商品候选">
                {prodLoading && !prodItems.length ? <p role="status">正在查找…</p> : (
                  <div className="pf-layout">
                    <div className="pf-results">
                      <div className="pf-list" role="listbox">
                        {prodItems.map(item => (
                          <button type="button" key={item.id} role="option" aria-selected={previewId === item.id}
                            onMouseDown={e => e.preventDefault()} onMouseEnter={() => setPreviewId(item.id)} onClick={() => void selectProduct(item)}>
                            <strong><FinderMatch text={item.code} search={prodQuery} /></strong><span>{item.name}</span>
                          </button>
                        ))}
                        {!prodItems.length && <p>没有匹配商品</p>}
                      </div>
                    </div>
                    {previewId && <aside className="pf-preview"><ProductCandidatePreview key={previewId} productId={previewId} reader={p.productReader} scope={p.scope} portal={document.body} onAccessFailure={p.denied} /></aside>}
                  </div>
                )}
              </div>
            )}>
              <input ref={prodInputRef} className="tc-matrix-product-input" style={{ width: 280 }} aria-label="添加商品" placeholder="输入款号或商品名称添加明细…"
                value={prodQuery} disabled={busy}
                onFocus={() => { setProdOpen(true); searchProducts(prodQuery); }}
                onChange={e => { selectSeqRef.current++; setPendingProd(null); setProdQuery(e.target.value); setProdOpen(true); searchProducts(e.target.value); }} />
            </ProposalTrigger>

            {pendingProd && (() => {
              const hasExistingSkus = pendingProd.skus.length > 0;
              const colors = hasExistingSkus
                ? [...new Map(pendingProd.skus.map(s => [s.colorId, s.colorName])).entries()]
                : [...(pendingProd.fallbackColors ?? [])];
              const fits = hasExistingSkus
                ? [...new Map(pendingProd.skus.filter(s => !pendingProd.colorId || s.colorId === pendingProd.colorId).map(s => [s.fitId, s.fitName])).entries()]
                : [...(pendingProd.fallbackFits ?? [])];
              const validPair = Boolean(pendingProd.colorId && pendingProd.fitId && (hasExistingSkus
                ? pendingProd.skus.some(s => s.colorId === pendingProd.colorId && s.fitId === pendingProd.fitId)
                : (colors.some(([cid]) => cid === pendingProd.colorId) && fits.some(([fid]) => fid === pendingProd.fitId))));
              return (
                <>
                  <select aria-label="选择颜色" className="purchase-native-select" style={{ width: 110 }} value={pendingProd.colorId} onChange={e => {
                    const nextColorId = e.target.value;
                    if (!hasExistingSkus) {
                      setPendingProd({ ...pendingProd, colorId: nextColorId });
                      return;
                    }
                    const colorSkus = pendingProd.skus.filter(s => s.colorId === nextColorId);
                    const nextFitId = colorSkus.some(s => s.fitId === pendingProd.fitId) ? pendingProd.fitId : (colorSkus[0]?.fitId ?? '');
                    setPendingProd({ ...pendingProd, colorId: nextColorId, fitId: nextFitId });
                  }}>
                    {colors.map(([cid, cname]) => <option key={cid} value={cid}>{cname}</option>)}
                  </select>
                  <select aria-label="选择版型" className="purchase-native-select" style={{ width: 110 }} value={pendingProd.fitId} onChange={e => setPendingProd({ ...pendingProd, fitId: e.target.value })}>
                    {fits.map(([fid, fname]) => <option key={fid} value={fid}>{fname}</option>)}
                  </select>
                  <button type="button" className="btn primary" disabled={!validPair} onClick={() => {
                    if (!validPair) return;
                    selectSeqRef.current++;
                    if (pendingProd.defaultSupplier) setSupplier(prev => prev ?? pendingProd.defaultSupplier!);
                    const cname = colors.find(([cid]) => cid === pendingProd.colorId)?.[1] ?? '';
                    const fname = fits.find(([fid]) => fid === pendingProd.fitId)?.[1] ?? '';
                    addColorFitRow(pendingProd.product, pendingProd.skus, pendingProd.colorId, cname, pendingProd.fitId, fname, pendingProd.defaultPrice);
                    setPendingProd(null); setProdQuery('');
                  }}>加入明细</button>
                  <button type="button" className="btn" onClick={() => { selectSeqRef.current++; setPendingProd(null); setProdQuery(''); }}>取消</button>
                </>
              );
            })()}
          </div>

          <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="进货数量矩阵">
            {sections.map(sec => (
              <section key={sec.id} className="mx-section" style={{ '--mx-table-width': `${752 + sec.sizes.length * 56}px` } as React.CSSProperties}>
                <table className="mx-table">
                  <colgroup>
                    <col style={{ width: 246 }} /><col style={{ width: 68 }} /><col style={{ width: 64 }} />
                    {sec.sizes.map(s => <col key={s.id} style={{ width: 56 }} />)}
                    <col style={{ width: 54 }} /><col style={{ width: 92 }} /><col style={{ width: 100 }} /><col style={{ width: 82 }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="mx-product">款号／商品名称</th><th className="mx-color">颜色</th><th className="mx-fit-col">版型</th>
                      {sec.sizes.map(s => <th key={s.id}>{s.name}</th>)}
                      <th className="purchase-col-subtotal">小计</th><th className="purchase-col-price">进货单价</th><th className="purchase-col-amount">金额</th><th className="purchase-col-action">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sec.rows.map(row => {
                      const stat = summary.rowStats.get(row.key) ?? { qty: 0n, amount: 0n, priceValid: true };
                      return (
                        <tr key={row.key}>
                          <td className="mx-product"><span className="mx-product-line"><strong>{row.productCode}</strong><span>{row.productName}</span></span></td>
                          <td className="mx-color">{row.colorName}</td>
                          <td className="mx-fit-col">{row.fitName}</td>
                          {sec.sizes.map(s => {
                            const canEditCell = (s.retainedOnly || row.productId.startsWith('snapshot:'))
                              ? Boolean(row.cells[s.id]?.skuId ?? row.skuBySize[s.id])
                              : true;
                            if (!canEditCell) {
                              return <td key={s.id} className="tc-num" aria-disabled="true">—</td>;
                            }
                            const raw = row.cells[s.id]?.quantity ?? '';
                            const parsed = normalizeCellQty(raw, businessType);
                            const isNeg = parsed !== null && parsed < 0n;
                            return (
                              <td key={s.id}>
                                <input className={'tc-qty purchase-qty-input' + (isNeg ? ' is-neg' : '') + (parsed === null ? ' invalid' : '')}
                                  inputMode="text" aria-label={`${row.productCode} ${row.colorName} ${s.name} 数量`}
                                  disabled={busy} value={raw} onChange={e => updateCell(row.key, s.id, e.target.value)} />
                              </td>
                            );
                          })}
                          <td className={'purchase-col-subtotal' + (stat.qty < 0n ? ' purchase-neg' : '')}>{stat.qty.toString()}</td>
                          <td className="purchase-col-price">
                            <input className={'purchase-price-input' + (stat.priceValid ? '' : ' invalid')} aria-label={`${row.productCode} ${row.colorName} 进货单价`}
                              disabled={busy} value={row.unitPrice} onChange={e => updatePrice(row.key, e.target.value)} />
                          </td>
                          <td className={'purchase-col-amount' + (stat.amount < 0n ? ' purchase-neg' : '')}>¥{formatPurchaseMoney(stat.amount.toString())}</td>
                          <td className="purchase-col-action"><button type="button" className="btn" disabled={busy} onClick={() => removeRow(row.key)}>删除</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            ))}
            {!rows.length && <div className="tc-empty">请在上方搜索选择商品，或点击右上角「扫码录入」添加进货明细。</div>}
          </div>

          <DocumentDetailFooter id="tc-totals">
            <div className="purchase-footer-summary">
              <div className="purchase-footer-metrics">
                <span>共 <strong>{summary.styles}</strong> 款</span>
                <span>进货 <strong>{transferCount(summary.inQty.toString())}</strong> 件</span>
                {summary.retQty > 0n && <span>退货 <strong className="purchase-neg">{transferCount(summary.retQty.toString())}</strong> 件</span>}
                <span>净入库 <strong>{summary.netQty < 0n ? '-' + transferCount((-summary.netQty).toString()) : transferCount(summary.netQty.toString())}</strong> 件</span>
              </div>
              <span className={'purchase-footer-net' + (summary.netAmount < 0n ? ' is-neg' : '')}>应付净额：¥{formatPurchaseMoney(summary.netAmount.toString())}</span>
            </div>
          </DocumentDetailFooter>
        </div>
      </div>

      {confirmVoid && (
        <ConfirmDialog variant="transfer" tone="danger" title="确认作废这张进货单？" onCancel={() => setConfirmVoid(false)} onConfirm={() => void doVoid()} confirmDisabled={busy}>
          <p>作废后单据将永久标记为已作废且不可恢复，不影响当前库存。</p>
        </ConfirmDialog>
      )}
      {historyOpen && savedDoc && (
        <DocumentHistoryDialog
          scope={p.scope} variant="transfer" title="进货单操作记录"
          readPage={async read => {
            const page = await p.client.readHistory(savedDoc.id, read.parameters, 20, read.signal);
            return {
              page: page.page, exactTotal: page.exactTotal,
              items: page.items.map(it => ({
                id: entityId('audit', it.id), operationId: entityId('operation', it.operationId),
                actorAccountId: entityId('account', it.actorAccountId), action: it.action, occurredAt: it.occurredAt,
                oldVersion: it.oldVersion === null ? null : domainVersion(it.oldVersion), newVersion: domainVersion(it.newVersion),
              })),
            };
          }}
          close={() => setHistoryOpen(false)} denied={p.denied}
        />
      )}
      {scanOpen && createPortal(
        <aside id="transfer-scan-drawer" role="dialog" aria-modal="false" aria-label="进货扫码录入" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setScanOpen(false); } }}>
          <header className="tsd-header"><h2>扫码录入</h2><span className="tsd-doc">{initH?.number ?? '新建进货单（未保存）'}</span><button type="button" className="tsd-close" aria-label="关闭扫码抽屉" onClick={() => setScanOpen(false)}>×</button></header>
          <div className="purchase-scan-mode" role="group" aria-label="扫码方向">
            <button type="button" className={scanMode === 'IN' ? 'is-active is-in' : ''} disabled={businessType === 'RETURN'} onClick={() => setScanMode('IN')}>扫码入库 (+1)</button>
            <button type="button" className={scanMode === 'OUT' ? 'is-active is-out' : ''} onClick={() => setScanMode('OUT')}>扫码退回 (-1)</button>
          </div>
          <section className="tsd-feedback" data-state={scanStatus} role={scanStatus === 'error' ? 'alert' : 'status'} aria-live={scanStatus === 'error' ? 'assertive' : 'polite'}>
            {scanStatus === 'error' ? (
              <>
                <div className="tsd-feedback-top"><strong>扫码失败 · 已暂停</strong><span className="tsd-feedback-code">{scanFailedCode}</span></div>
                <p className="tsd-feedback-reason">{scanMsg}</p>
                {scanQueuedCount > 0 && <p className="tsd-feedback-reason">队列中还有 {scanQueuedCount} 条已扫条码待继续处理。</p>}
                <div className="tsd-feedback-actions">
                  <button type="button" className="btn" ref={scanRetryRef} onClick={() => { scanRetryNextRef.current = scanFailedDeltaRef.current; setScanRetryPending(true); setScanStatus('idle'); scanStatusRef.current = 'idle'; syncUnresolved(busyRef.current); setScanRaw(scanFailedCode); requestAnimationFrame(() => { scanInputRef.current?.focus(); scanInputRef.current?.select(); }); }}>重新扫码</button>
                  <button type="button" className="btn" onClick={() => { scanRetryNextRef.current = null; setScanRetryPending(false); setScanStatus('idle'); scanStatusRef.current = 'idle'; syncUnresolved(busyRef.current); setScanRaw(''); if (scanQueueRef.current.length > 0) { void drainScanQueue(); } else { requestAnimationFrame(() => scanInputRef.current?.focus()); } }}>忽略并继续</button>
                </div>
              </>
            ) : scanStatus === 'idle' && scanRetryPending ? (
              <>
                <div className="tsd-feedback-top"><strong>待补扫确认</strong><span className="tsd-feedback-code">{scanFailedCode}</span></div>
                <p>请重新扫描或修改条码并回车，或点击忽略跳过此条。</p>
                <div className="tsd-feedback-actions">
                  <button type="button" className="btn" onClick={() => { scanRetryNextRef.current = null; setScanRetryPending(false); setScanRaw(''); syncUnresolved(busyRef.current); if (scanQueueRef.current.length > 0) { void drainScanQueue(); } else { requestAnimationFrame(() => scanInputRef.current?.focus()); } }}>忽略并继续</button>
                </div>
              </>
            ) : scanStatus === 'success' ? (
              <><div className="tsd-feedback-top"><strong>✓ 扫码成功</strong></div><p className="tsd-feedback-product">{scanMsg}</p></>
            ) : (
              <><div className="tsd-feedback-top"><strong>{scanStatus === 'loading' ? '正在核对条码…' : '待扫码'}</strong></div><p>扫描商品条码并回车，自动累加数量并带出默认进货价</p></>
            )}
          </section>
          <div className="tsd-scan-control">
            <label htmlFor="purchase-scan-input">条码</label>
            <input id="purchase-scan-input" ref={scanInputRef} type="text" autoComplete="off" spellCheck={false}
              placeholder={scanStatus === 'error' ? '扫码已暂停，请先处理失败结果' : '扫描条码，回车自动录入'}
              value={scanRaw} disabled={busy || scanStatus === 'error'}
              onChange={e => setScanRaw(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); enqueueScan(e.currentTarget.value); } }} />
          </div>
          <div className="tsd-list-title"><h3>本次扫码记录</h3><span>{scanLog.length} 次</span></div>
          <div className="tsd-list">
            {scanLog.map(item => (
              <div className="tsd-row" key={item.key}>
                <span className="tsd-product"><strong>{item.code}</strong><span>{item.name}</span></span>
                <span className="tsd-short">{item.spec}</span>
                <span className={item.delta < 0 ? 'purchase-neg' : undefined}>{item.delta > 0 ? '+1' : '-1'} → {item.after}</span>
              </div>
            ))}
            {!scanLog.length && <div className="tsd-empty">暂无扫码记录，扫描条码后将自动汇总到主表。</div>}
          </div>
        </aside>,
        document.body,
      )}
    </section>
  );
}
