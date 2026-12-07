import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Select from '@arco-design/web-react/es/Select';
import type { SelectProps } from '@arco-design/web-react';
import type { ComponentType } from 'react';
import type { CurrentFormProduct, CurrentFormSku } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import type { TransferWarehouseReference } from '../../../../../../packages/application/src/transfer-query-ports.ts';
import { entityId, version as domainVersion } from '../../../../../../packages/domain/src/values.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import { DocumentOutputActions } from '../../../components/document-output.tsx';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import { currentBusinessDate } from '../../../current-form/business-date.ts';
import { defaultDocumentFit, standardDocumentFitSkus } from '../../../current-form/document-fit-default.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  formatPurchaseDecimal, parsePriceToMinor, purchaseBusinessTypeLabels,
  type PurchaseBusinessType, type PurchaseDetailDto, type PurchaseSaveLineInput, type PurchaseSupplierCandidateDto,
} from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { transferCount } from '../../../transfers/format.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { unsavedChanges } from '../common/dialog-copy.ts';
import { candidateQuery, CandidateScrollStatus, scrollCandidateEnd, useCandidateScroll } from '../common/ui/candidate-scroll.tsx';
import { singleCss } from '../common/ui/control-css.ts';
import { SourceControl } from '../common/ui/source-control.tsx';
import { ProductCandidatePreview } from '../products/preview.tsx';
import { DocumentDetailBack } from './document-detail-back.tsx';
import { DocumentHistoryDialog } from './document-history-dialog.tsx';
import { formatExactMoney } from './document-list-totals.tsx';
import { FinderMatch, FinderProgress } from './product-finder-presentation.tsx';
import { ProposalTrigger } from './proposal-picker.tsx';
import { ResponsibleSelect } from './responsible-select.tsx';
import { SourceDate, SourceSingle } from './source-controls.tsx';
import { DocumentLabelHeaderActions, type DocumentLabelLineInput } from '../labels/document-label-actions.tsx';

const FlatSelect = Select as unknown as ComponentType<Omit<SelectProps, 'value'> & { readonly value: SelectProps['value'] }>;
type CurrentFormReader = ReturnType<typeof createCurrentFormHttpReader>;

const SOURCE_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL'] as const;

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
  readonly cells: Record<string, MatrixCell>;
  readonly skuBySize: Record<string, string>;
}
interface PendingDraft {
  readonly product: CurrentFormProduct;
  readonly skus: readonly CurrentFormSku[];
  readonly defaultSupplier: { readonly id: string; readonly name: string } | null;
  colorId: string;
  fitId: string;
  unitPrice: string;
  quantities: Record<string, string>;
}
interface SizeCol {
  readonly id: string | null;
  readonly name: string;
  readonly retainedOnly?: boolean;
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
function formatScanUnitPrice(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '未填';
  const minor = parsePriceToMinor(trimmed);
  return minor === null ? trimmed : `¥${formatPurchaseDecimal(minor.toString())}`;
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

function padSizeColumns(sizes: readonly SizeCol[], columns: number): (SizeCol | null)[] {
  const list = [...sizes];
  const noSize = list.length < columns && list.at(-1)?.name === '无尺码' ? list.pop() : undefined;
  return [
    ...list,
    ...Array.from({ length: Math.max(0, columns - sizes.length) }, () => null),
    ...(noSize ? [noSize] : []),
  ];
}

function autoFitForColor(skus: readonly CurrentFormSku[], colorId: string): string {
  if (!colorId) return '';
  const colorFits = [...new Map(skus.filter(s => s.colorId === colorId).map(s => [s.fitId, s.fitName])).entries()];
  if (colorFits.length === 1) return colorFits[0]![0];
  const standard = defaultDocumentFit(standardDocumentFitSkus(skus), colorId);
  return standard?.id ?? '';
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
  viewProduct?: (product: { id: string; label: string }) => void;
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
  const supplierRef = useRef<{ id: string; name: string } | null>(supplier);
  supplierRef.current = supplier;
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
  const [savingMode, setSavingMode] = useState<'save' | 'approve' | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [error, setError] = useState('');
  const [committedTerminal, setCommittedTerminal] = useState<{ readonly id: string; readonly status: 'APPROVED' | 'VOID' } | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [deletingRow, setDeletingRow] = useState<{ readonly key: string; readonly label: string } | null>(null);
  const deletingRowRef = useRef<{ readonly key: string; readonly label: string } | null>(deletingRow);
  deletingRowRef.current = deletingRow;
  const [historyOpen, setHistoryOpen] = useState(false);

  const supplierQuery = useMemo(
    () => candidateQuery(p.scope, async read => {
      const res = await p.client.readSuppliers(read.parameters.search, read.parameters.page, 20, read.signal);
      return { page: read.parameters.page, items: res.items, total: res.total };
    }),
    [p.scope, p.client],
  );
  const supplierScroll = useCandidateScroll(supplierQuery);
  const supplierCacheRef = useRef<readonly PurchaseSupplierCandidateDto[]>([]);
  useEffect(() => {
    if (supplierScroll.data?.items.length) {
      supplierCacheRef.current = [...new Map([...supplierCacheRef.current, ...supplierScroll.data.items].map(s => [s.id, s])).values()];
    }
  }, [supplierScroll.data]);
  useEffect(() => {
    if (supplierScroll.state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(supplierScroll.state.error.kind)) {
      p.denied(supplierScroll.state.error);
    }
  }, [supplierScroll.state.error]);

  const warehouseQuery = useMemo(
    () => candidateQuery(p.scope, read => p.client.readWarehouses(read.parameters.search, read.parameters.page, 20, read.signal)),
    [p.scope, p.client],
  );
  const warehouseScroll = useCandidateScroll(warehouseQuery);
  const warehouseCacheRef = useRef<readonly TransferWarehouseReference[]>([]);
  useEffect(() => {
    if (warehouseScroll.data?.items.length) {
      warehouseCacheRef.current = [...new Map([...warehouseCacheRef.current, ...warehouseScroll.data.items].map(w => [w.id, w])).values()];
    }
  }, [warehouseScroll.data]);
  useEffect(() => {
    if (warehouseScroll.state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(warehouseScroll.state.error.kind)) {
      p.denied(warehouseScroll.state.error);
    }
  }, [warehouseScroll.state.error]);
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

  // Inline draft entry row & product/spec picker state (1:1 parity with TransferProposalForm)
  const rootRef = useRef<HTMLElement>(null);
  const linesBoxRef = useRef<HTMLDivElement>(null);
  const prodInputRef = useRef<HTMLInputElement>(null);
  const [pinned, setPinned] = useState(false);
  const [anchor, setAnchor] = useState<'PRODUCT' | 'color' | 'fit' | null>(null);
  const [prodQuery, setProdQuery] = useState('');
  const [prodItems, setProdItems] = useState<readonly CurrentFormProduct[]>([]);
  const [prodPage, setProdPage] = useState(1);
  const [prodTotal, setProdTotal] = useState<bigint>(0n);
  const [prodPhase, setProdPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [prodLoadedQuery, setProdLoadedQuery] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [pendingProd, setPendingProd] = useState<PendingDraft | null>(null);
  const pendingProdRef = useRef<PendingDraft | null>(pendingProd);
  pendingProdRef.current = pendingProd;
  const [pendingSkuLoading, setPendingSkuLoading] = useState(false);
  const dismissedQueryRef = useRef<string | null>(null);
  const prodSearchSeqRef = useRef(0);
  const prodAttemptRef = useRef<{ readonly q: string; readonly page: number }>({ q: '', page: 1 });
  const selectSeqRef = useRef(0);

  // Scanner drawer state
  const [scanOpen, setScanOpen] = useState(false);
  const [scanAnchor, setScanAnchor] = useState<HTMLButtonElement | null>(null);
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
  const [scanSuccess, setScanSuccess] = useState<{
    readonly rowKey: string;
    readonly sizeId: string;
    readonly delta: bigint;
    readonly before: string | null;
    readonly after: string;
    readonly code: string;
    readonly name: string;
    readonly color: string;
    readonly fit: string;
    readonly size: string;
    readonly priceLabel: string;
  } | null>(null);
  const [activeScanCellKey, setActiveScanCellKey] = useState<string | null>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);
  const scanRetryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { p.onDirtyChange(dirty); }, [dirty, p.onDirtyChange]);

  // Initial load: default warehouse on new purchase + size groups
  useEffect(() => {
    const signal = p.scope.signal;
    if (!initH) {
      void p.client.readWarehouses('', 1, 20, signal).then(res => {
        if (signal.aborted || res.items.length === 0) return;
        warehouseCacheRef.current = [...new Map([...warehouseCacheRef.current, ...res.items].map(w => [w.id, w])).values()];
        const preferred = res.items.find(w => w.name === '多立方总仓')
          ?? res.items.find(w => w.name === '杭州多立方总仓')
          ?? res.items.find(w => w.name.includes('多立方总仓'))
          ?? res.items.find(w => w.name.includes('总仓'))
          ?? res.items[0]!;
        setWarehouse(prev => prev ?? { id: preferred.id, name: preferred.name });
      }, err => {
        if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    }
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

  useEffect(() => {
    const element = linesBoxRef.current;
    if (!element) return;
    const measure = () => setPinned(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    const dock = element.querySelector('.mx-draft-dock');
    if (dock) observer?.observe(dock);
    return () => observer?.disconnect();
  }, [rows, pendingProd, sizeGroups]);

  const closePicker = () => setAnchor(null);
  const focusProduct = () => requestAnimationFrame(() => {
    prodInputRef.current?.focus({ preventScroll: true });
    prodInputRef.current?.select();
  });

  const searchProducts = (q: string, page = 1) => {
    const seq = ++prodSearchSeqRef.current;
    prodAttemptRef.current = { q, page };
    setProdPhase('loading');
    if (page === 1) {
      setProdLoadedQuery(null);
      setProdItems([]);
      setPreviewId(null);
    }
    void p.currentForm.readProducts({ context: { kind: 'TRANSFER' }, search: q, page, pageSize: 20 }, p.scope.signal)
      .then(res => {
        if (prodSearchSeqRef.current !== seq || p.scope.signal.aborted) return;
        setProdPage(page);
        setProdTotal(res.exactTotal);
        setProdLoadedQuery(q);
        setProdItems(prev => {
          const next = page === 1 ? res.items : [...new Map([...prev, ...res.items].map(item => [item.id, item])).values()];
          if (page === 1) setPreviewId(next[0]?.id ?? null);
          return next;
        });
        setProdPhase('ready');
      }, err => {
        if (prodSearchSeqRef.current !== seq || p.scope.signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setProdPhase('error');
      });
  };

  const guardPendingBeforeSwitch = (): boolean => {
    const cur = pendingProdRef.current;
    if (!cur) return true;
    const nonEmpty = Object.values(cur.quantities).map(v => v.trim()).filter(Boolean);
    if (!nonEmpty.length) return true;
    if (nonEmpty.some(raw => normalizeCellQty(raw, businessTypeRef.current) === null)) {
      setError(`「${cur.product.code}」待录入行数量必须为整数，请先修正或点击删除后再切换商品。`);
      return false;
    }
    if (cur.colorId && cur.fitId) commitPendingDraft();
    return true;
  };

  const openProductPicker = (q = prodQuery) => {
    if (!guardPendingBeforeSwitch()) return;
    setAnchor('PRODUCT');
    searchProducts(q, 1);
  };

  const loadMoreProducts = () => {
    if (prodPhase === 'loading' || prodPhase === 'error') return;
    if (BigInt(prodItems.length) >= prodTotal) return;
    searchProducts(prodQuery, prodPage + 1);
  };

  const readProductDefaultInfo = async (productId: string): Promise<{
    readonly purchasePrice: string;
    readonly supplier: { readonly id: string; readonly name: string } | null;
  }> => {
    const res = await p.client.readProductDefaults([productId], p.scope.signal);
    const item = res.items[0];
    const sup = item?.supplierId && item.supplierName && item.supplierEnabled
      ? { id: item.supplierId, name: item.supplierName }
      : null;
    return { purchasePrice: item?.purchasePrice ?? '', supplier: sup };
  };

  const applyProductDefaults = async (productId: string): Promise<string> => {
    const info = await readProductDefaultInfo(productId);
    if (info.supplier && !p.scope.signal.aborted && !supplierRef.current) {
      supplierRef.current = info.supplier;
      setSupplier(prev => prev ?? info.supplier);
    }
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

  const selectProduct = async (prod: CurrentFormProduct) => {
    if (!guardPendingBeforeSwitch()) return;
    const seq = ++selectSeqRef.current;
    const isStale = () => selectSeqRef.current !== seq || p.scope.signal.aborted;
    setAnchor(null);
    setPendingProd(null);
    setProdQuery(prod.code);
    setPendingSkuLoading(true);
    setError('');
    try {
      const [skus, defaults] = await Promise.all([
        loadAllProductSkus(prod.id),
        readProductDefaultInfo(prod.id),
      ]);
      if (isStale()) return;
      if (skus.length === 0) {
        setError('该商品暂无可用规格，请先在商品信息中维护规格后再录入。');
        setProdQuery('');
        setPendingProd(null);
        return;
      }
      const colors = [...new Map(skus.map(s => [s.colorId, s.colorName])).entries()];
      const autoColorId = colors.length === 1 ? colors[0]![0] : '';
      const autoFitId = autoColorId ? autoFitForColor(skus, autoColorId) : '';
      const nextPending: PendingDraft = {
        product: prod,
        skus,
        defaultSupplier: defaults.supplier,
        colorId: autoColorId,
        fitId: autoFitId,
        unitPrice: defaults.purchasePrice,
        quantities: {},
      };
      pendingProdRef.current = nextPending;
      setPendingProd(nextPending);
      markDirty();
      if (autoColorId && autoFitId) {
        setAnchor(null);
        requestAnimationFrame(() => {
          rootRef.current?.querySelector<HTMLInputElement>('[data-purchase-pending="true"]')?.focus({ preventScroll: true });
        });
      } else if (!autoColorId) {
        setAnchor('color');
      } else {
        setAnchor('fit');
      }
    } catch (err) {
      if (isStale()) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError('商品规格或默认进价读取失败，请重试。');
    } finally {
      if (!isStale()) setPendingSkuLoading(false);
    }
  };

  const commitPendingDraft = (focusSizeId?: string, keepProduct = false): boolean => {
    const draft = pendingProdRef.current;
    if (!draft || !draft.colorId || !draft.fitId) return false;
    const activeEntries: Array<{ sizeId: string; raw: string; qty: bigint }> = [];
    for (const [sizeId, raw] of Object.entries(draft.quantities)) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const q = normalizeCellQty(trimmed, businessTypeRef.current);
      if (q === null) return false;
      if (q !== 0n) activeEntries.push({ sizeId, raw: trimmed, qty: q });
    }
    if (!activeEntries.length) return false;
    const skuBySize: Record<string, string> = {};
    let colorName = '';
    let fitName = '';
    for (const s of draft.skus) {
      if (s.colorId === draft.colorId && s.fitId === draft.fitId) {
        skuBySize[s.sizeId] = s.id;
        if (!colorName) colorName = s.colorName;
        if (!fitName) fitName = s.fitName;
      }
    }
    const bt = businessTypeRef.current;
    const hasPos = activeEntries.some(e => e.qty > 0n);
    const hasNeg = activeEntries.some(e => e.qty < 0n);
    const draftSign: 'IN' | 'OUT' | 'MIXED' = hasPos && hasNeg ? 'MIXED' : hasNeg ? 'OUT' : 'IN';
    const prev = rowsRef.current;
    const existingIdx = prev.findIndex(r => {
      if (r.productId !== draft.product.id || r.colorId !== draft.colorId || r.fitId !== draft.fitId || r.unitPrice !== draft.unitPrice) return false;
      const rSign = rowScanSign(r, bt);
      if (rSign !== 'EMPTY' && rSign !== draftSign) return false;
      return activeEntries.every(e => !r.cells[e.sizeId]?.quantity?.trim());
    });
    let committedKey: string;
    let nextRows: MatrixRow[];
    if (existingIdx >= 0) {
      const target = prev[existingIdx]!;
      committedKey = target.key;
      const mergedCells = { ...target.cells };
      for (const e of activeEntries) {
        mergedCells[e.sizeId] = {
          ...(target.cells[e.sizeId] ?? {}),
          ...(skuBySize[e.sizeId] ? { skuId: skuBySize[e.sizeId] } : {}),
          quantity: e.raw,
        };
      }
      nextRows = [...prev];
      nextRows[existingIdx] = { ...target, skuBySize: { ...target.skuBySize, ...skuBySize }, cells: mergedCells };
    } else {
      committedKey = freshRowKey();
      const cells: Record<string, MatrixCell> = {};
      for (const e of activeEntries) {
        cells[e.sizeId] = { ...(skuBySize[e.sizeId] ? { skuId: skuBySize[e.sizeId] } : {}), quantity: e.raw };
      }
      nextRows = [...prev, {
        key: committedKey,
        productId: draft.product.id,
        productCode: draft.product.code,
        productName: draft.product.name,
        sizeGroupId: draft.product.sizeGroupId ?? draft.skus[0]?.sizeGroupId ?? 'other',
        colorId: draft.colorId,
        colorName: colorName || '未记录',
        fitId: draft.fitId,
        fitName: fitName || '未记录',
        unitPrice: draft.unitPrice,
        cells,
        skuBySize,
      }];
    }
    if (draft.defaultSupplier && !supplierRef.current) {
      supplierRef.current = draft.defaultSupplier;
      setSupplier(prev => prev ?? draft.defaultSupplier);
    }
    rowsRef.current = nextRows;
    setRows(nextRows);
    markDirty();
    if (keepProduct) return true;
    setPendingProd(null);
    pendingProdRef.current = null;
    setProdQuery('');
    setAnchor(null);
    if (focusSizeId) {
      requestAnimationFrame(() => {
        if (!p.scope.active) return;
        const rowInputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('[data-purchase-row][data-purchase-size]') ?? [])
          .filter(input => input.dataset.purchaseRow === committedKey);
        const preferred = rowInputs.find(input => input.dataset.purchaseSize === focusSizeId);
        const target = preferred && preferred.value.trim() === ''
          ? preferred
          : rowInputs.find(input => input.value.trim() === '');
        if (target) {
          target.focus({ preventScroll: true });
          target.select();
        } else {
          focusProduct();
        }
      });
    }
    return true;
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

  const handleQtyKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!['Enter', 'Tab'].includes(event.key)) return;
    const isPendingCell = event.currentTarget.dataset.purchasePending === 'true';
    if (isPendingCell) {
      const parsed = normalizeCellQty(event.currentTarget.value, businessTypeRef.current);
      if (parsed !== null && parsed !== 0n) {
        event.preventDefault();
        const pendingInputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('input[data-purchase-pending="true"]:not([disabled])') ?? []);
        const nextPending = pendingInputs[pendingInputs.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)];
        commitPendingDraft(nextPending?.dataset.purchaseSize ?? event.currentTarget.dataset.purchaseSize);
        return;
      }
      if (event.key === 'Tab') return;
      event.preventDefault();
      const pendingInputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('input[data-purchase-pending="true"]:not([disabled])') ?? []);
      const nextPending = pendingInputs[pendingInputs.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)];
      (nextPending ?? prodInputRef.current)?.focus();
      return;
    }
    if (event.key === 'Tab') return;
    event.preventDefault();
    const rowKey = event.currentTarget.dataset.purchaseRow;
    const rowInputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('input[data-purchase-quantity]:not([data-purchase-pending]):not([disabled])') ?? [])
      .filter(input => input.dataset.purchaseRow === rowKey);
    const idx = rowInputs.indexOf(event.currentTarget);
    const candidates = event.shiftKey ? rowInputs.slice(0, idx).reverse() : rowInputs.slice(idx + 1);
    const nextEmpty = candidates.find(input => input.value.trim() === '');
    (nextEmpty ?? prodInputRef.current)?.focus();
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
          let beforeQty: string | null = null;
          let scannedRowKey = '';
          let scannedUnitPrice = defaultPrice;
          let nextRows: MatrixRow[];
          if (idx >= 0) {
            const target = prev[idx]!;
            scannedRowKey = target.key;
            scannedUnitPrice = target.unitPrice;
            const rawExisting = target.cells[sku.sizeId]?.quantity ?? '';
            const oldVal = normalizeCellQty(rawExisting, enqueuedType);
            if (oldVal === null) {
              lockScanError(code, delta, '当前规格已有非法或超限数量，请先核对主表明细后再扫码。');
              return;
            }
            beforeQty = rawExisting.trim() ? oldVal.toString() : null;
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
            scannedRowKey = freshRowKey();
            nextRows = [...prev, {
              key: scannedRowKey,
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
          setScanSuccess({
            rowKey: scannedRowKey, sizeId: sku.sizeId, delta, before: beforeQty, after: afterQty,
            code: sku.productCode, name: sku.productName, color: sku.colorName, fit: sku.fitName, size: sku.sizeName,
            priceLabel: formatScanUnitPrice(scannedUnitPrice),
          });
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
    const delta = currentType === 'RETURN' ? -1n : 1n;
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

  // Compute totals including both committed rows and any active inline draft quantities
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
    let pendingQty = 0n, pendingAmt = 0n, pendingPriceValid = true;
    if (pendingProd && pendingProd.colorId && pendingProd.fitId) {
      const priceMinor = parsePriceToMinor(pendingProd.unitPrice);
      for (const raw of Object.values(pendingProd.quantities)) {
        const q = normalizeCellQty(raw, businessType);
        if (q !== null && q !== 0n) {
          pendingQty += q;
          if (q > 0n) inQty += q; else retQty -= q;
          products.add(pendingProd.product.id);
        }
      }
      pendingAmt = priceMinor !== null ? pendingQty * priceMinor : 0n;
      netAmount += pendingAmt;
      pendingPriceValid = pendingQty !== 0n ? priceMinor !== null : (pendingProd.unitPrice.trim() === '' || priceMinor !== null);
    }
    return { styles: products.size, inQty, retQty, netQty: inQty - retQty, netAmount, rowStats, pendingQty, pendingAmt, pendingPriceValid };
  }, [rows, pendingProd, businessType]);

  const collectLines = (): { lines?: PurchaseSaveLineInput[]; error?: string } => {
    if (pendingProdRef.current) {
      commitPendingDraft();
      const leftover = pendingProdRef.current;
      if (leftover) {
        const nonEmptyRaws = Object.values(leftover.quantities).map(v => v.trim()).filter(Boolean);
        if (nonEmptyRaws.length > 0) {
          if (!leftover.colorId || !leftover.fitId) {
            return { error: `「${leftover.product.code}」请先选择颜色和版型。` };
          }
          for (const raw of nonEmptyRaws) {
            if (normalizeCellQty(raw, businessType) === null) {
              return { error: `「${leftover.product.code}」数量必须为整数。` };
            }
          }
        }
      }
    }
    if (!date) return { error: '请选择单据日期。' };
    if (!supplierRef.current) return { error: '请选择供应商。' };
    if (!warehouse) return { error: '请选择仓库。' };
    const lines: PurchaseSaveLineInput[] = [];
    for (const r of rowsRef.current) {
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
    setBusy(true); busyRef.current = true; setSavingMode(andApprove ? 'approve' : 'save'); setError(''); syncUnresolved(true);
    try {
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
              supplierId: supplierRef.current!.id,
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
          const approveLabel = savedDocRef.current ? '审核' : '保存并审核';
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
    } finally { setBusy(false); busyRef.current = false; setSavingMode(null); syncUnresolved(false); }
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
    }).sort((a, b) => compareSizeGroupRank(
      sizeGroups.get(a.id) ?? (a.id === 'other' ? null : a.name),
      sizeGroups.get(b.id) ?? (b.id === 'other' ? null : b.name),
    ));
  }, [rows, sizeGroups, sizeNames]);

  const initialDisplay = !pendingProd && !rows.length;
  const pendingGroupId = pendingProd ? (pendingProd.product.sizeGroupId ?? pendingProd.skus[0]?.sizeGroupId ?? 'other') : undefined;
  const pendingGroup = pendingGroupId ? sizeGroups.get(pendingGroupId) : undefined;
  const dockGroupId = pendingGroupId ?? (!pendingProd ? sections.at(-1)?.id : undefined);
  const dockSizes: readonly SizeCol[] = useMemo(() => {
    if (pendingProd) {
      if (pendingGroup?.sizes.length) return pendingGroup.sizes.map(s => ({ id: s.id, name: s.name }));
      const uniq = new Map<string, string>();
      for (const s of pendingProd.skus) if (!uniq.has(s.sizeId)) uniq.set(s.sizeId, s.sizeName);
      if (uniq.size > 0) return [...uniq.entries()].map(([id, name]) => ({ id, name }));
    }
    if (!pendingProd && sections.length > 0) {
      return sections.at(-1)!.sizes.map(s => ({ id: s.id, name: s.name }));
    }
    return SOURCE_EMPTY_SIZES.map(name => ({ id: null, name }));
  }, [pendingProd, pendingGroup, sections]);

  const columns = Math.max(
    initialDisplay ? SOURCE_EMPTY_SIZES.length : 0,
    ...sections.map(s => s.sizes.length),
    dockSizes.length,
  );

  const savedOutput = useMemo(() => (p.initialDetail ? purchaseDocumentOutput(p.initialDetail) : null), [p.initialDetail]);
  const actionLocked = busy || scanStatus === 'loading' || scanStatus === 'error' || scanRetryPending || scanQueuedCount > 0 || committedTerminal !== null;

  const handleBack = () => {
    if (actionLocked) return;
    if (dirty || pendingProd) setConfirmLeave(true);
    else p.back();
  };

  const renderTable = (sizeList: readonly SizeCol[], children: ReactNode, key: string, dock = false, showHeader = true) => {
    const padded = padSizeColumns(sizeList, columns);
    return (
      <section
        key={key}
        className={'mx-section' + (dock ? ' mx-draft-dock' + (pinned ? ' mx-draft-pinned' : '') : '')}
        style={{ '--mx-table-width': `${674 + columns * 52}px` } as CSSProperties}
      >
        <table className="mx-table">
          <colgroup>
            <col style={{ width: 240 }} />
            <col style={{ width: 68 }} />
            <col style={{ width: 72 }} />
            {Array.from({ length: columns }, (_, i) => <col key={i} style={{ width: 52 }} />)}
            <col style={{ width: 52 }} />
            <col style={{ width: 78 }} />
            <col style={{ width: 84 }} />
            <col style={{ width: 80 }} />
          </colgroup>
          {showHeader && (
            <thead>
              <tr>
                <th className="mx-product">款号／商品名称</th>
                <th className="tc-color mx-color">颜色</th>
                <th className="mx-fit-col">版型</th>
                {padded.map((size, i) => (
                  size
                    ? <th key={size.id ?? 'default-' + i} data-size-id={size.id ?? ''}>{size.name}</th>
                    : <th key={'gap-' + i} className="mx-size-gap" aria-hidden />
                ))}
                <th className="tc-subtotal">小计</th>
                <th className="purchase-col-price">单价</th>
                <th className="purchase-col-amount">金额</th>
                <th className="ui-action-cell">操作</th>
              </tr>
            </thead>
          )}
          <tbody>{children}</tbody>
        </table>
      </section>
    );
  };

  const renderSpecPicker = (kind: 'color' | 'fit') => {
    const skus = pendingProd?.skus ?? [];
    const filtered = !pendingProd
      ? []
      : kind === 'color'
        ? skus
        : (pendingProd.colorId ? skus.filter(s => s.colorId === pendingProd.colorId) : skus);
    const values = [...new Map<string, { id: string; name: string }>(
      filtered.map(s => kind === 'color' ? [s.colorId, { id: s.colorId, name: s.colorName }] : [s.fitId, { id: s.fitId, name: s.fitName }]),
    ).values()];
    const selectedId = pendingProd ? (kind === 'color' ? pendingProd.colorId : pendingProd.fitId) : '';
    const selectedName = selectedId ? (values.find(v => v.id === selectedId)?.name ?? skus.find(s => (kind === 'color' ? s.colorId : s.fitId) === selectedId)?.[kind === 'color' ? 'colorName' : 'fitName'] ?? null) : null;

    const flushPendingBeforeSpecChange = (): boolean => {
      const cur = pendingProdRef.current;
      if (!cur) return true;
      const nonEmpty = Object.values(cur.quantities).map(v => v.trim()).filter(Boolean);
      if (!nonEmpty.length) return true;
      if (nonEmpty.some(raw => normalizeCellQty(raw, businessTypeRef.current) === null)) {
        setError(`「${cur.product.code}」待录入行数量必须为整数，请先修正或点击删除后再切换规格。`);
        return false;
      }
      if (cur.colorId && cur.fitId) commitPendingDraft(undefined, true);
      return true;
    };

    return (
      <ProposalTrigger
        spec
        visible={anchor === kind}
        close={closePicker}
        popup={() => (
          <div
            className="mx-spec-menu"
            style={{ position: 'relative', width: '100%' }}
            aria-label={'选择' + (kind === 'color' ? '颜色' : '版型')}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePicker(); }
              if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]'));
                const index = buttons.indexOf(event.target as HTMLButtonElement);
                if (buttons.length) {
                  event.preventDefault();
                  buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1) + buttons.length) % buttons.length]?.focus();
                }
              }
            }}
          >
            <div className="mx-spec-menu-head">
              选择{kind === 'color' ? '颜色' : '版型'}
              <span>{values.length} 项</span>
            </div>
            <div className="mx-spec-menu-options" role="listbox" aria-label={'可选' + (kind === 'color' ? '颜色' : '版型')}>
              {values.map(value => (
                <button
                  type="button"
                  data-mx-spec-option={value.id}
                  role="option"
                  aria-selected={selectedId === value.id}
                  key={value.id}
                  onClick={() => {
                    if (!pendingProd) return;
                    if (kind === 'color') {
                      const nextColorId = value.id;
                      if (nextColorId === pendingProd.colorId) {
                        if (pendingProd.fitId) {
                          setAnchor(null);
                          requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('[data-purchase-pending="true"]')?.focus({ preventScroll: true }));
                        } else {
                          setAnchor('fit');
                        }
                        return;
                      }
                      if (!flushPendingBeforeSpecChange()) { setAnchor(null); return; }
                      const currentFitStillValid = pendingProd.fitId && pendingProd.skus.some(s => s.colorId === nextColorId && s.fitId === pendingProd.fitId);
                      const nextFitId = currentFitStillValid ? pendingProd.fitId : autoFitForColor(pendingProd.skus, nextColorId);
                      const nextPending = { ...pendingProd, colorId: nextColorId, fitId: nextFitId, quantities: {} };
                      pendingProdRef.current = nextPending;
                      setPendingProd(nextPending);
                      markDirty();
                      if (nextFitId) {
                        setAnchor(null);
                        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('[data-purchase-pending="true"]')?.focus({ preventScroll: true }));
                      } else {
                        setAnchor('fit');
                      }
                    } else {
                      if (value.id === pendingProd.fitId) {
                        setAnchor(null);
                        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('[data-purchase-pending="true"]')?.focus({ preventScroll: true }));
                        return;
                      }
                      if (!flushPendingBeforeSpecChange()) { setAnchor(null); return; }
                      const nextPending = { ...pendingProd, fitId: value.id, quantities: {} };
                      pendingProdRef.current = nextPending;
                      setPendingProd(nextPending);
                      markDirty();
                      setAnchor(null);
                      requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('[data-purchase-pending="true"]')?.focus({ preventScroll: true }));
                    }
                  }}
                >
                  {value.name}
                </button>
              ))}
              {!values.length && <p>本组暂无可用规格</p>}
            </div>
          </div>
        )}
      >
        <button
          type="button"
          id={'mx-transfer-' + kind}
          aria-label={'选择' + (kind === 'color' ? '颜色' : '版型')}
          title={selectedName ?? (kind === 'color' ? '颜色' : '版型')}
          className={'mx-spec-picker' + (selectedName ? ' has-value' : '')}
          data-transfer-spec={kind}
          aria-haspopup="listbox"
          aria-expanded={anchor === kind}
          disabled={busy || pendingSkuLoading || !pendingProd}
          onClick={() => {
            const visible = anchor === kind;
            closePicker();
            if (!visible) setAnchor(kind);
          }}
          onKeyDown={event => {
            if (['Enter', ' ', 'ArrowDown'].includes(event.key)) {
              event.preventDefault();
              closePicker();
              setAnchor(kind);
            }
          }}
        >
          <span>{selectedName ?? (kind === 'color' ? '颜色' : '版型')}</span>
          <svg viewBox="0 0 12 12" aria-hidden><path d="m2 4 4 4 4-4" /></svg>
        </button>
      </ProposalTrigger>
    );
  };

  const anchorWidth = prodInputRef.current?.getBoundingClientRect().width ?? 280;
  const listWidth = Math.max(anchorWidth, 300);
  const finderWidth = Math.min(Math.max(listWidth + 390, 690), (typeof window !== 'undefined' ? window.innerWidth : 1280) - 16);
  const previewProduct = prodItems.find(item => item.id === previewId) ?? prodItems[0] ?? null;

  const paddedDockSizes = padSizeColumns(dockSizes, columns);
  const draftRow = (
    <tr key="pending" className="mx-draft-row">
      <td className="mx-product">
        <ProposalTrigger
          width={finderWidth}
          visible={anchor === 'PRODUCT'}
          close={closePicker}
          popup={() => (
            <div
              id="transfer-product-finder"
              className="product-finder pf-inventory-style"
              style={{ position: 'relative', width: '100%', '--pf-list-width': `${Math.min(listWidth, Math.max(240, finderWidth - 220))}px` } as CSSProperties}
              role="dialog"
              aria-label="商品候选"
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePicker(); }
                if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-transfer-candidate]'));
                  const index = buttons.indexOf(event.target as HTMLButtonElement);
                  if (buttons.length) {
                    event.preventDefault();
                    buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1) + buttons.length) % buttons.length]?.focus();
                  }
                }
              }}
            >
              {!prodItems.length && prodPhase === 'loading' ? (
                <p role="status">正在查找…</p>
              ) : !prodItems.length && prodPhase === 'error' ? (
                <p role="alert">商品读取失败 <button type="button" className="btn" onClick={() => searchProducts(prodQuery, 1)}>重试</button></p>
              ) : (
                <div className="pf-layout">
                  <div className="pf-results">
                    <div className="pf-list" role="listbox" onScroll={e => scrollCandidateEnd(e.currentTarget, loadMoreProducts)}>
                      {prodItems.length > 0 && <div className="pf-heading"><span>商品款号</span><span>商品名称</span></div>}
                      {prodItems.map((item, index) => (
                        <button
                          type="button"
                          data-finder-option={index}
                          data-inline-option={index}
                          data-transfer-candidate
                          key={item.id}
                          role="option"
                          aria-selected={previewId === item.id}
                          onMouseDown={event => event.preventDefault()}
                          onMouseEnter={() => setPreviewId(item.id)}
                          onFocus={() => setPreviewId(item.id)}
                          onClick={() => void selectProduct(item)}
                        >
                          <strong title={item.code}><FinderMatch text={item.code} search={prodQuery} /></strong>
                          <span title={item.name}>{item.name}</span>
                        </button>
                      ))}
                      {!prodItems.length && <p>没有匹配结果，请继续输入</p>}
                    </div>
                    <FinderProgress loaded={prodItems.length} total={prodTotal} phase={prodPhase} retry={() => searchProducts(prodAttemptRef.current.q, prodAttemptRef.current.page)} />
                  </div>
                  {previewProduct && (
                    <aside className="pf-preview">
                      <ProductCandidatePreview
                        key={previewProduct.id}
                        productId={previewProduct.id}
                        reader={p.productReader}
                        scope={p.scope}
                        portal={document.body}
                        onAccessFailure={p.denied}
                      />
                    </aside>
                  )}
                </div>
              )}
            </div>
          )}
        >
          <div className={'mx-entry-identity' + (pendingProd ? ' has-product' : '')}>
            <input
              ref={prodInputRef}
              id="mx-transfer-search"
              className="tc-matrix-product-input"
              aria-label="商品款号 / 名称 / 条码"
              autoComplete="off"
              spellCheck={false}
              role="combobox"
              aria-expanded={anchor === 'PRODUCT'}
              placeholder="商品款号 / 名称 / 条码"
              disabled={busy}
              value={prodQuery}
              onChange={event => {
                const nextVal = event.target.value;
                if (!guardPendingBeforeSwitch()) return;
                dismissedQueryRef.current = null;
                selectSeqRef.current++;
                pendingProdRef.current = null;
                setPendingProd(null);
                setProdQuery(nextVal);
                openProductPicker(nextVal);
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (['Enter', 'ArrowDown'].includes(event.key)) {
                  event.preventDefault();
                  if (anchor === 'PRODUCT') {
                    const options = rootRef.current?.ownerDocument.querySelectorAll<HTMLButtonElement>('[data-transfer-candidate]');
                    if (event.key === 'Enter' && prodPhase === 'ready' && prodLoadedQuery === prodQuery && options?.length === 1) options[0]?.click();
                    else if (prodPhase === 'ready' && prodLoadedQuery === prodQuery) options?.[0]?.focus();
                  } else if (event.key === 'Enter') {
                    openProductPicker();
                  }
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  dismissedQueryRef.current = prodQuery;
                  closePicker();
                }
              }}
              onFocus={() => {
                if (!pendingProd && dismissedQueryRef.current !== prodQuery) openProductPicker();
              }}
            />
            {pendingProd && <span className="mx-inline-name" title={pendingProd.product.name}>{pendingProd.product.name}</span>}
          </div>
        </ProposalTrigger>
      </td>
      <td className="tc-color mx-color">{renderSpecPicker('color')}</td>
      <td className="mx-fit-col">{renderSpecPicker('fit')}</td>
      {paddedDockSizes.map((size, i) => {
        if (!size) return <td key={'gap-' + i} className="mx-size-gap" aria-hidden />;
        if (!size.id || !pendingProd || !pendingProd.colorId || !pendingProd.fitId) {
          return <td key={size.id ?? 'empty-' + i} />;
        }
        const matches = pendingProd.skus.filter(s => s.colorId === pendingProd.colorId && s.fitId === pendingProd.fitId && s.sizeId === size.id);
        if (matches.length > 1 || (matches.length === 0 && !pendingGroup)) return <td key={size.id} />;
        const raw = pendingProd.quantities[size.id] ?? '';
        const parsed = normalizeCellQty(raw, businessType);
        const isNeg = parsed !== null && parsed < 0n;
        return (
          <td key={size.id}>
            <input
              className={'tc-qty purchase-qty-input' + (isNeg ? ' is-neg' : '') + (parsed === null ? ' invalid' : '')}
              inputMode="text"
              data-purchase-quantity
              data-purchase-pending="true"
              data-purchase-size={size.id}
              aria-label={`${pendingProd.product.code} ${size.name} 数量`}
              disabled={busy}
              value={raw}
              onKeyDown={handleQtyKeyDown}
              onChange={event => {
                const val = event.target.value;
                setPendingProd(prev => {
                  if (!prev) return prev;
                  const next = { ...prev, quantities: { ...prev.quantities, [size.id!]: val } };
                  pendingProdRef.current = next;
                  return next;
                });
                markDirty();
              }}
              onBlur={event => {
                if (deletingRowRef.current) return;
                const next = event.relatedTarget as HTMLElement | null;
                if (next?.closest('.mx-draft-row') && next.id !== 'mx-transfer-search') return;
                if (next?.closest('[data-t="delete-color"], dialog, .erp-confirm')) return;
                const q = normalizeCellQty(event.currentTarget.value, businessTypeRef.current);
                if (q !== null && q !== 0n) commitPendingDraft();
              }}
            />
          </td>
        );
      })}
      <td className={'tc-subtotal' + (summary.pendingQty < 0n ? ' purchase-neg' : '')}>
        {summary.pendingQty === 0n ? '' : summary.pendingQty.toString()}
      </td>
      <td className="purchase-col-price">
        {pendingProd && pendingProd.colorId && pendingProd.fitId && (
          <input
            className={'tc-qty purchase-price-input' + (summary.pendingPriceValid ? '' : ' invalid')}
            data-purchase-pending-price="true"
            aria-label={`${pendingProd.product.code} 进货单价`}
            disabled={busy}
            value={pendingProd.unitPrice}
            onChange={event => {
              const val = event.target.value;
              setPendingProd(prev => {
                if (!prev) return prev;
                const next = { ...prev, unitPrice: val };
                pendingProdRef.current = next;
                return next;
              });
              markDirty();
            }}
            onBlur={event => {
              if (deletingRowRef.current) return;
              const next = event.relatedTarget as HTMLElement | null;
              if (next?.closest('.mx-draft-row') && next.id !== 'mx-transfer-search') return;
              if (next?.closest('[data-t="delete-color"], dialog, .erp-confirm')) return;
              commitPendingDraft();
            }}
          />
        )}
      </td>
      <td className={'purchase-col-amount' + (summary.pendingAmt < 0n ? ' purchase-neg' : '')}>
        {summary.pendingQty === 0n ? '' : formatExactMoney(summary.pendingAmt.toString())}
      </td>
      <td className="ui-action-cell">
        {pendingProd && (
          <div className="mx-actions">
            {p.viewProduct && (
              <button
                type="button"
                className="btn"
                data-t="detail"
                data-document-product
                disabled={busy}
                onClick={() => p.viewProduct?.({ id: pendingProd.product.id, label: `${pendingProd.product.code} ${pendingProd.product.name}` })}
              >
                查看
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              data-mx="draft-clear"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                selectSeqRef.current++;
                pendingProdRef.current = null;
                setPendingProd(null);
                setProdQuery('');
                closePicker();
                focusProduct();
              }}
            >
              删除
            </button>
          </div>
        )}
      </td>
    </tr>
  );

  const netQtyFormatted = summary.netQty < 0n
    ? '-' + transferCount((-summary.netQty).toString())
    : transferCount(summary.netQty.toString());

  const lastSectionPadded = sections.length > 0 ? padSizeColumns(sections.at(-1)!.sizes, columns) : null;
  const dockMatchesLastHeader = Boolean(
    lastSectionPadded
    && dockGroupId
    && dockGroupId === sections.at(-1)?.id
    && lastSectionPadded.length === paddedDockSizes.length
    && lastSectionPadded.every((col, idx) => (col?.id ?? null) === (paddedDockSizes[idx]?.id ?? null) && (col?.name ?? null) === (paddedDockSizes[idx]?.name ?? null)),
  );
  const showDockHeader = !rows.length || !dockMatchesLastHeader;

  const scanDrawerRows = useMemo(() => {
    const out: Array<{
      readonly key: string;
      readonly rowKey: string;
      readonly sizeId: string;
      readonly code: string;
      readonly name: string;
      readonly color: string;
      readonly fit: string;
      readonly size: string;
      readonly priceLabel: string;
      readonly priceInvalid: boolean;
      readonly quantity: string;
    }> = [];
    for (const r of rows) {
      const groupSizes = sizeGroups.get(r.sizeGroupId)?.sizes;
      const priceLabel = formatScanUnitPrice(r.unitPrice);
      const priceInvalid = parsePriceToMinor(r.unitPrice) === null;
      for (const [sizeId, cell] of Object.entries(r.cells)) {
        const key = `${r.key}:${sizeId}`;
        if (cell.quantity.trim() === '' && activeScanCellKey !== key) continue;
        const sizeLabel = sizeNames[sizeId] ?? groupSizes?.find(s => s.id === sizeId)?.name ?? '尺码';
        out.push({
          key,
          rowKey: r.key,
          sizeId,
          code: r.productCode,
          name: r.productName,
          color: r.colorName,
          fit: r.fitName,
          size: sizeLabel,
          priceLabel,
          priceInvalid,
          quantity: cell.quantity,
        });
      }
    }
    return out;
  }, [rows, sizeGroups, sizeNames, activeScanCellKey]);

  const supplierRows = supplierScroll.data?.items ?? [];
  const supplierOptions = supplier && !supplierRows.some(s => s.id === supplier.id)
    ? [{ id: supplier.id, name: supplier.name, code: '' }, ...supplierRows]
    : supplierRows;
  const warehouseRows = warehouseScroll.data?.items ?? [];
  const warehouseOptions = warehouse && !warehouseRows.some(w => w.id === warehouse.id)
    ? [{ id: warehouse.id, name: warehouse.name }, ...warehouseRows]
    : warehouseRows;

  return (
    <section ref={rootRef} className="tc-workbench tc-editor transfer-editor transfer-proposal-editor purchase-editor">
      <div className="tc-head">
        {savedDoc && <DocumentDetailBack onBack={handleBack} disabled={actionLocked} />}
        <h1>{savedDoc ? '编辑进货单' : '新增进货单'}</h1>
        <span className="tc-status" data-document-status="pending">未审核</span>
        <span id="tc-save-state">{dirty ? '· 有未保存修改' : savedDoc ? '· 已保存' : '· 未保存'}</span>
        <div className="actions">
          {savedDoc ? (
            <>
              <button type="button" className="btn tc-delete-action" disabled={actionLocked} onClick={() => setConfirmVoid(true)}>作废</button>
              <button type="button" className="btn" disabled={actionLocked} onClick={() => void submitSave(false)}>{savingMode === 'save' ? '保存中…' : '保存'}</button>
              <button type="button" className="btn primary" disabled={actionLocked} onClick={() => setConfirmApprove(true)}>{savingMode === 'approve' ? '处理中…' : '审核'}</button>
              <DocumentOutputActions
                sourceKey={`purchase:${savedDoc.id}:${savedDoc.version}`}
                {...(savedOutput && !dirty && !actionLocked && initH && savedDoc.version === initH.version ? { getDocument: () => savedOutput } : {})}
                unavailableReason="请先保存当前修改后再导出或打印"
              />
              <DocumentLabelHeaderActions
                mode="BOTH"
                documentNumber={initH?.number ?? '进货单草稿'}
                disabled={dirty || actionLocked || rows.some(r => Object.entries(r.cells).some(([sizeKey, cell]) => (Math.abs(Number(cell.quantity)) || 0) > 0 && !(cell.skuId ?? r.skuBySize[sizeKey])))}
                disabledReason="请先保存当前进货单修改（生成新尺码规格）后再打印标签"
                lines={rows.flatMap<DocumentLabelLineInput>(r =>
                  Object.entries(r.cells).flatMap(([sizeKey, cell]) => {
                    const skuId = cell.skuId ?? r.skuBySize[sizeKey];
                    const rawQ = cell.quantity.trim().replace(/^-/, '');
                    if (!skuId || !rawQ || rawQ === '0') return [];
                    return [{
                      skuId,
                      productCode: r.productCode,
                      productName: r.productName,
                      colorName: r.colorName,
                      fitName: r.fitName,
                      sizeName: sizeKey,
                      quantity: cell.quantity,
                    }];
                  }),
                )}
              />
              <button type="button" className="btn tc-secondary-action" disabled={busy} onClick={() => setHistoryOpen(true)}>操作历史</button>
            </>
          ) : (
            <>
              <button type="button" className="btn tc-back-link" disabled={actionLocked} onClick={handleBack}>返回列表</button>
              <button type="button" className="btn" disabled={actionLocked} onClick={() => void submitSave(false)}>{savingMode === 'save' ? '保存中…' : '保存'}</button>
              <button type="button" className="btn primary" disabled={actionLocked} onClick={() => void submitSave(true)}>{savingMode === 'approve' ? '保存并审核中…' : '保存并审核'}</button>
            </>
          )}
        </div>
      </div>

      <div className="tc-doc-header">
        <div className="tc-gold-doc-fields">
          <label className="tc-gold-field">
            <span className="tc-required-label">单据日期<span className="ui-required"> *</span></span>
            <span className="tc-arco-date-host">
              <SourceDate required label="单据日期" value={date} disabled={busy} change={v => { setDate(v ?? currentBusinessDate()); markDirty(); }} />
            </span>
          </label>
          <label className="tc-gold-field">
            <span className="tc-required-label">业务类型<span className="ui-required"> *</span></span>
            <SourceSingle
              label="业务类型"
              value={businessType}
              clearable={false}
              disabled={actionLocked}
              items={[
                { value: 'PURCHASE', label: purchaseBusinessTypeLabels.PURCHASE },
                { value: 'RETURN', label: purchaseBusinessTypeLabels.RETURN },
              ]}
              change={val => {
                if (val === 'PURCHASE' || val === 'RETURN') {
                  setBusinessType(val);
                  markDirty();
                }
              }}
            />
          </label>
          <label className="tc-gold-field">
            <span className="tc-required-label">供应商<span className="ui-required"> *</span></span>
            <SourceControl css={singleCss}>{(portal, host) => (
              <FlatSelect
                className="ui-flat-select"
                aria-label="供应商"
                placeholder="搜索供应商"
                value={supplier?.id}
                allowClear
                onClear={() => { setSupplier(null); markDirty(); }}
                disabled={busy}
                loading={supplierScroll.state.phase === 'loading'}
                showSearch
                filterOption={false}
                onFocus={event => {
                  const input = event.target;
                  if (input instanceof HTMLInputElement) {
                    const view = input.closest<HTMLElement>('[role="combobox"]');
                    if (view) view.tabIndex = -1;
                  }
                }}
                getPopupContainer={() => portal}
                triggerProps={{
                  position: 'bl',
                  autoAlignPopupWidth: false,
                  popupStyle: { width: Math.min(Math.max(host.getBoundingClientRect().width, 300), Math.max(180, innerWidth - host.getBoundingClientRect().left - 12)) },
                }}
                onVisibleChange={visible => { if (visible) supplierScroll.run(); else supplierQuery.cancel(); }}
                onSearch={q => supplierScroll.run(q)}
                onPopupScroll={target => scrollCandidateEnd(target, supplierScroll.next)}
                onChange={val => {
                  const found = [...supplierRows, ...supplierCacheRef.current].find(s => s.id === val);
                  if (found) { setSupplier({ id: found.id, name: found.name }); markDirty(); }
                }}
                renderFormat={() => <span className="ui-single-tag">{supplier?.name ?? ''}</span>}
                dropdownRender={menu => <>{menu}<CandidateScrollStatus hasRows={supplierRows.length > 0} phase={supplierScroll.state.phase} message="供应商读取失败" retry={supplierScroll.retry} /></>}
              >
                {supplierOptions.map(s => (
                  <Select.Option key={s.id} value={s.id} disabled={!supplierRows.some(row => row.id === s.id)}>
                    {s.name}{s.code ? ` (${s.code})` : ''}
                  </Select.Option>
                ))}
              </FlatSelect>
            )}</SourceControl>
          </label>
          <label className="tc-gold-field">
            <span className="tc-required-label">仓库<span className="ui-required"> *</span></span>
            <SourceControl css={singleCss}>{(portal, host) => (
              <FlatSelect
                className="ui-flat-select"
                aria-label="仓库"
                placeholder="搜索仓库"
                value={warehouse?.id}
                allowClear
                onClear={() => { setWarehouse(null); markDirty(); }}
                disabled={busy}
                loading={warehouseScroll.state.phase === 'loading'}
                showSearch
                filterOption={false}
                onFocus={event => {
                  const input = event.target;
                  if (input instanceof HTMLInputElement) {
                    const view = input.closest<HTMLElement>('[role="combobox"]');
                    if (view) view.tabIndex = -1;
                  }
                }}
                getPopupContainer={() => portal}
                triggerProps={{
                  position: 'bl',
                  autoAlignPopupWidth: false,
                  popupStyle: { width: Math.min(Math.max(host.getBoundingClientRect().width, 300), Math.max(180, innerWidth - host.getBoundingClientRect().left - 12)) },
                }}
                onVisibleChange={visible => { if (visible) warehouseScroll.run(); else warehouseQuery.cancel(); }}
                onSearch={q => warehouseScroll.run(q)}
                onPopupScroll={target => scrollCandidateEnd(target, warehouseScroll.next)}
                onChange={val => {
                  const found = [...warehouseRows, ...warehouseCacheRef.current].find(w => w.id === val);
                  if (found) { setWarehouse({ id: found.id, name: found.name }); markDirty(); }
                }}
                renderFormat={() => <span className="ui-single-tag">{warehouse?.name ?? ''}</span>}
                dropdownRender={menu => <>{menu}<CandidateScrollStatus hasRows={warehouseRows.length > 0} phase={warehouseScroll.state.phase} message="仓库读取失败" retry={warehouseScroll.retry} /></>}
              >
                {warehouseOptions.map(w => (
                  <Select.Option key={w.id} value={w.id} disabled={!warehouseRows.some(row => row.id === w.id)}>
                    {w.name}
                  </Select.Option>
                ))}
              </FlatSelect>
            )}</SourceControl>
          </label>
          <label className="tc-gold-field tc-gold-meta">
            <span>单号</span>
            <strong className="tc-doc-number-value">{initH?.number ?? '保存后生成'}</strong>
          </label>
          <label className="tc-gold-field tc-gold-meta">
            <span>负责人</span>
            <ResponsibleSelect
              scope={p.scope}
              capability={p.responsibleStaff}
              selected={responsible}
              disabled={busy}
              denied={p.denied}
              clear={() => { setResponsible(null); markDirty(); }}
              change={val => { setResponsible(val); markDirty(); }}
            />
          </label>
          <div className="tc-gold-entry-actions">
            <button type="button" className="btn primary" disabled={busy} onClick={e => { closePicker(); setScanAnchor(e.currentTarget); setScanOpen(true); }}>扫码录入</button>
          </div>
        </div>
      </div>

      <label className="tc-note-row">
        <span>备注</span>
        <input id="tc-note" aria-label="备注" placeholder="输入本单备注（可选）" disabled={busy} value={note} onChange={e => { setNote(e.target.value); markDirty(); }} />
      </label>

      <div id="tc-error" role="alert">
        {error && (
          <>
            <span>{error}</span>
            {committedTerminal?.status === 'APPROVED' && (
              <button type="button" className="btn" style={{ marginLeft: 10 }} onClick={() => { markClean(); p.onSaved(committedTerminal.id, true); }}>查看已审核单据</button>
            )}
            {committedTerminal?.status === 'VOID' && (
              <button type="button" className="btn" style={{ marginLeft: 10 }} onClick={() => { markClean(); p.onVoided(); }}>返回进货单列表</button>
            )}
          </>
        )}
      </div>

      {pendingSkuLoading && <p role="status">正在读取实际规格…</p>}

      <div className="tc-layout mx-transfer-layout">
        <div className="tc-main">
          <div className="tc-section-head">
            <strong>进货明细</strong>
            <span id="tc-lines-hint">{businessType === 'RETURN' ? '采购退货：录入正数自动按退货出库扣减库存与应付' : ''}</span>
          </div>

          <div id="tc-lines" className="mx-results" ref={linesBoxRef} tabIndex={0} aria-label="进货数量矩阵，可横向与纵向滚动">
            {sections.map(sec => {
              const paddedSizes = padSizeColumns(sec.sizes, columns);
              return renderTable(
                sec.sizes,
                sec.rows.map(row => {
                  const stat = summary.rowStats.get(row.key) ?? { qty: 0n, amount: 0n, priceValid: true };
                  return (
                    <tr key={row.key} data-mx-row={row.key}>
                      <td className="mx-product">
                        <span className="mx-product-line">
                          <strong title={row.productCode}>{row.productCode}</strong>
                          <span title={row.productName}>{row.productName}</span>
                        </span>
                      </td>
                      <td className="tc-color mx-color" title={row.colorName}>{row.colorName}</td>
                      <td className="mx-fit-col" title={row.fitName}>{row.fitName}</td>
                      {paddedSizes.map((s, idx) => {
                        if (!s || !s.id) return <td key={'gap-' + idx} className="mx-size-gap" aria-hidden />;
                        const canEditCell = (s.retainedOnly || row.productId.startsWith('snapshot:'))
                          ? Boolean(row.cells[s.id]?.skuId ?? row.skuBySize[s.id])
                          : true;
                        if (!canEditCell) return <td key={s.id} className="mx-size-blank" aria-disabled="true" />;
                        const raw = row.cells[s.id]?.quantity ?? '';
                        const parsed = normalizeCellQty(raw, businessType);
                        const isNeg = parsed !== null && parsed < 0n;
                        return (
                          <td key={s.id}>
                            <input
                              className={'tc-qty purchase-qty-input' + (isNeg ? ' is-neg' : '') + (parsed === null ? ' invalid' : '')}
                              inputMode="text"
                              data-purchase-quantity
                              data-purchase-row={row.key}
                              data-purchase-size={s.id}
                              aria-label={`${row.productCode} ${row.colorName} ${s.name} 数量`}
                              disabled={busy}
                              value={raw}
                              onKeyDown={handleQtyKeyDown}
                              onChange={e => updateCell(row.key, s.id!, e.target.value)}
                            />
                          </td>
                        );
                      })}
                      <td className={'tc-subtotal' + (stat.qty < 0n ? ' purchase-neg' : '')}>{stat.qty === 0n ? '' : stat.qty.toString()}</td>
                      <td className="purchase-col-price">
                        <input
                          className={'tc-qty purchase-price-input' + (stat.priceValid ? '' : ' invalid')}
                          aria-label={`${row.productCode} ${row.colorName} 进货单价`}
                          disabled={busy}
                          value={row.unitPrice}
                          onChange={e => updatePrice(row.key, e.target.value)}
                        />
                      </td>
                      <td className={'purchase-col-amount' + (stat.amount < 0n ? ' purchase-neg' : '')}>
                        {stat.qty === 0n && stat.amount === 0n ? '' : formatExactMoney(stat.amount.toString())}
                      </td>
                      <td className="ui-action-cell">
                        <div className="mx-actions">
                          {p.viewProduct && !row.productId.startsWith('snapshot:') && (
                            <button
                              type="button"
                              className="btn"
                              data-t="detail"
                              data-document-product
                              disabled={busy}
                              onClick={() => p.viewProduct?.({ id: row.productId, label: `${row.productCode} ${row.productName}` })}
                            >
                              查看
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn"
                            data-t="delete-color"
                            disabled={busy}
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => {
                              const target = { key: row.key, label: `${row.productCode} / ${row.productName} / ${row.colorName} / ${row.fitName}` };
                              deletingRowRef.current = target;
                              setDeletingRow(target);
                            }}
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                }),
                sec.id,
              );
            })}
            {renderTable(dockSizes, draftRow, 'pending', true, showDockHeader)}
          </div>

          <div id="tc-totals" className="tc-foot tc-gold-footer purchase-gold-footer">
            <strong>{summary.styles}款 {netQtyFormatted}件</strong>
            {summary.retQty > 0n && (
              <span className="purchase-footer-breakdown">
                进货 {transferCount(summary.inQty.toString())}件 · 退货 <span className="purchase-neg">{transferCount(summary.retQty.toString())}</span>件
              </span>
            )}
            <strong className={'purchase-footer-amount' + (summary.netAmount < 0n ? ' purchase-neg' : '')}>
              应付净额 {formatExactMoney(summary.netAmount.toString())}
            </strong>
          </div>
        </div>
      </div>

      {deletingRow && (
        <ConfirmDialog
          variant="transfer"
          tone="danger"
          title="删掉这组明细吗？"
          onCancel={() => { deletingRowRef.current = null; setDeletingRow(null); }}
          onConfirm={() => { removeRow(deletingRow.key); deletingRowRef.current = null; setDeletingRow(null); }}
          confirmDisabled={busy}
        >
          <p>{deletingRow.label}：只从这张单里删，不会删除商品资料。</p>
        </ConfirmDialog>
      )}
      {confirmLeave && (
        <ConfirmDialog
          variant="transfer"
          tone="danger"
          title={unsavedChanges.leaveTitle}
          cancelLabel="继续编辑"
          confirmLabel="放弃并返回"
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => { markClean(); setConfirmLeave(false); p.back(); }}
        >
          <p>{unsavedChanges.leaveBody}</p>
        </ConfirmDialog>
      )}
      {confirmApprove && (
        <ConfirmDialog
          variant="transfer"
          title="审核这张进货单吗？"
          confirmLabel={dirty ? '保存并审核' : '确认审核'}
          onCancel={() => setConfirmApprove(false)}
          onConfirm={() => { setConfirmApprove(false); void submitSave(true); }}
          confirmDisabled={actionLocked}
        >
          <p>
            {dirty ? '将先保存当前修改，随后' : '审核后，'}
            {businessType === 'RETURN'
              ? `「${warehouse?.name ?? '所选仓库'}」库存将按退货明细扣减。`
              : `「${warehouse?.name ?? '所选仓库'}」库存将按进货明细更新。`}
          </p>
        </ConfirmDialog>
      )}
      {confirmVoid && (
        <ConfirmDialog variant="transfer" tone="danger" title="作废这张单吗？" confirmLabel="确认作废" onCancel={() => setConfirmVoid(false)} onConfirm={() => void doVoid()} confirmDisabled={busy}>
          <p>作废后，单据 {initH?.number ?? ''} 不能再修改或审核，但仍可查看，且不影响当前库存。</p>
        </ConfirmDialog>
      )}
      {historyOpen && savedDoc && (
        <DocumentHistoryDialog
          scope={p.scope} variant="transfer" title="进货单操作历史"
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
        <aside id="transfer-scan-drawer" data-purchase-scanner="" role="dialog" aria-modal="false" aria-label="进货扫码录入" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setScanOpen(false); } }}>
          <header className="tsd-header"><h2>扫码录入</h2><span className="tsd-doc">{initH?.number ?? '新增进货单（未保存）'}</span><button type="button" className="tsd-close" aria-label="关闭扫码抽屉" onClick={() => setScanOpen(false)}>×</button></header>
          <section className="tsd-feedback" data-state={scanStatus} role={scanStatus === 'error' ? 'alert' : 'status'} aria-live={scanStatus === 'error' ? 'assertive' : 'polite'}>
            <div className="tsd-feedback-main">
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
              ) : scanStatus === 'success' && scanSuccess ? (
                <>
                  <div className="tsd-feedback-top">
                    <strong><span aria-hidden>✓</span> {scanSuccess.before === null ? '新增成功' : scanSuccess.delta < 0n ? '数量 -1' : '数量 +1'}</strong>
                    <b>{scanSuccess.before === null ? `当前 ${scanSuccess.after} 件` : `${scanSuccess.before} → ${scanSuccess.after}`}</b>
                  </div>
                  <p className="tsd-feedback-product"><b>{scanSuccess.code}</b> {scanSuccess.name}</p>
                  <p className="tsd-feedback-spec">{scanSuccess.color} / {scanSuccess.fit} / {scanSuccess.size} · 单价 {scanSuccess.priceLabel}</p>
                </>
              ) : (
                <><div className="tsd-feedback-top"><strong>{scanStatus === 'loading' ? '正在核对条码…' : '待扫码'}</strong></div><p>{businessType === 'RETURN' ? '扫描商品条码并回车，按退货（-1）连续录入' : '扫描商品条码并回车，自动累加数量并带出默认进货价'}</p></>
              )}
            </div>
            <div className="tsd-feedback-total" data-scan-total-qty data-qty-scale={summary.netQty.toString().length >= 8 ? 'sm' : summary.netQty.toString().length >= 5 ? 'md' : undefined} aria-label={`当前总数量 ${summary.netQty.toString()}`}>
              <strong>{summary.netQty.toString()}</strong>
            </div>
          </section>
          <div className="tsd-scan-control">
            <label htmlFor="purchase-scan-input">条码</label>
            <input id="purchase-scan-input" ref={scanInputRef} type="text" autoComplete="off" spellCheck={false}
              placeholder={scanStatus === 'error' ? '扫码已暂停，请先处理失败结果' : '扫描条码，回车自动录入'}
              aria-describedby="tsd-scan-hint"
              value={scanRaw} disabled={busy || scanStatus === 'error'}
              onChange={e => setScanRaw(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); enqueueScan(e.currentTarget.value); } }} />
            <p id="tsd-scan-hint">扫描后自动清空，可连续扫描下一件</p>
          </div>
          <div className="tsd-list-title"><h3>录入明细</h3><span data-transfer-count>{scanDrawerRows.length} 条明细</span></div>
          <div className="tsd-grid-head" aria-hidden>{['款号／商品名称', '颜色', '版型', '尺码', '单价', '数量', '操作'].map(label => <span key={label}>{label}</span>)}</div>
          <div className="tsd-list">
            {scanDrawerRows.map(item => {
              const parsed = normalizeCellQty(item.quantity, businessType);
              const isCurrent = scanSuccess?.rowKey === item.rowKey && scanSuccess?.sizeId === item.sizeId;
              const priceTag = `单价 ${item.priceLabel}`;
              return (
                <div className={'tsd-row' + (isCurrent ? ' tsd-row-current' : '')} key={item.key} title={[item.code, item.name, item.color, item.fit, item.size, priceTag].join(' / ')}>
                  <span className="tsd-product"><strong>{item.code}</strong><span>{item.name}</span></span>
                  <span className="tsd-short">{item.color}</span>
                  <span className="tsd-short">{item.fit}</span>
                  <span className="tsd-size">{item.size}</span>
                  <span className={'tsd-price' + (item.priceInvalid ? ' purchase-neg' : '')} data-purchase-scan-price>{item.priceLabel}</span>
                  <input
                    data-transfer-qty
                    inputMode="text"
                    aria-label={[item.code, item.color, item.size, priceTag, '数量'].join(' ')}
                    className={(parsed === null ? 'invalid' : '') + (parsed !== null && parsed < 0n ? ' purchase-neg' : '')}
                    value={item.quantity}
                    disabled={busy}
                    onFocus={() => setActiveScanCellKey(item.key)}
                    onBlur={() => setActiveScanCellKey(cur => (cur === item.key ? null : cur))}
                    onChange={e => updateCell(item.rowKey, item.sizeId, e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.currentTarget.blur();
                        scanInputRef.current?.focus({ preventScroll: true });
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="tsd-delete"
                    aria-label={'删除 ' + [item.code, item.color, item.size, priceTag].join(' ')}
                    disabled={busy}
                    onClick={() => {
                      setActiveScanCellKey(cur => (cur === item.key ? null : cur));
                      setScanSuccess(cur => (cur && cur.rowKey === item.rowKey && cur.sizeId === item.sizeId ? null : cur));
                      updateCell(item.rowKey, item.sizeId, '');
                    }}
                  >
                    删除
                  </button>
                </div>
              );
            })}
            {!scanDrawerRows.length && <div className="tsd-empty">暂无录入明细。扫码后会出现在这里。</div>}
          </div>
        </aside>,
        document.body,
      )}
    </section>
  );
}
