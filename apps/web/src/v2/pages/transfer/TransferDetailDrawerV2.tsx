import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { CurrentFormProduct, CurrentFormSku, CurrentTransferWarehouse } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import { entityId, quantity } from '../../../../../../packages/domain/src/values.ts';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import { documentSpecOptions } from '../../../current-form/document-fit-default.ts';
import {
  transferProposalLineIdentity,
  transferProposalRowKey,
  type TransferPendingRow,
  type TransferProposalSession,
} from '../../../current-form/transfer-proposal.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import { TransferCommandError } from '../../../transfers/commands/contracts.ts';
import { transferMatrix } from '../../../transfers/matrix.ts';
import { assertTransferDetailsUnchanged, createTransferYintaiWorkbook, triggerXlsxDownload } from '../../../transfers/yintai-export.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiActionMenu,
  UiAlertBar,
  UiButton,
  UiDatePicker,
  UiDocumentHistoryModal,
  UiDocumentStatus,
  UiDrawer,
  UiFilterInput,
  UiModal,
  UiProductPhotos,
  UiProductPicker,
  UiScanToggleButton,
  UiSelect,
  UiSizeMatrix,
  UiWarehousePicker,
  type ProductChoice,
  type UiProductSearchPageResult,
  type UiSizeMatrixCellHint,
  type UiSizeMatrixRow,
  type UiSizeMatrixRowError,
  type UiSizeMatrixSection,
  type WarehouseOptions,
} from '../../ui/index.ts';
import {
  findMainWarehouseId,
  groupRetouchedImages,
  inferWarehouseCity,
  inferWarehouseInitials,
  inferWarehouseProvince,
  isSameResponsibleHall,
  normalizeTransferQuantityInput,
  orderedResponsibleStaff,
  useProductArchive,
} from './adapters.ts';
import { TransferDetailCategoryFooter } from './CategorySummaryCell.tsx';
import { canApproveTransfer, canUnapproveTransfer, ownsTransferDraft } from './permissions.ts';
import { canLeaveV2Transfer, type V2ResponsibleStaffOption, type V2TransferSession } from './session.ts';
import {
  DocumentLabelModalHostV2,
  type DocumentLabelLineInput as V2LabelLineInput,
  type DocumentLabelModalRequest as LabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { TransferScanEditablePaneV2, TransferScanReadOnlyPaneV2 } from './TransferScanPaneV2.tsx';
import { TransferSlipPrintModalV2 } from './TransferSlipPrintModalV2.tsx';

const DEFAULT_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'].map(name => ({ id: name, name }));

const CLOSE_ICON = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

interface ViewedProductTarget {
  rowKey: string;
  productId: string;
  code: string;
  name: string;
}

interface FieldErrors {
  from?: string;
  to?: string;
  responsible?: string;
}

export function sumRawQuantitiesV2(raws: readonly string[]): string | null {
  try {
    return raws.reduce((total, raw) => {
      const t = raw.trim();
      if (t === '') return total;
      if (!/^(?:0|[1-9]\d{0,18})$/.test(t)) throw new Error('invalid');
      return total + quantity(t);
    }, 0n).toString();
  } catch {
    return null;
  }
}

export function resolveSectionSizesV2(
  group: DictionarySizeGroup | undefined,
  rows: readonly { readonly key: string; readonly lines: readonly { readonly sizeId: string; readonly sizeName: string | null }[] }[],
  matrixQuantities: Readonly<Record<string, { readonly rowKey: string; readonly sizeId: string; readonly sizeName: string }>>,
  pendingRows: readonly { readonly sizeQuantities: Readonly<Record<string, string>> }[],
): { id: string; name: string }[] {
  const sizes: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  const add = (id: string, name: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    sizes.push({ id, name: name?.trim() || '未记录尺码' });
  };
  for (const sz of group?.sizes ?? []) add(sz.id, sz.name);
  const rowKeys = new Set(rows.map(r => r.key));
  for (const row of rows) {
    for (const line of row.lines) add(line.sizeId, line.sizeName);
  }
  for (const cell of Object.values(matrixQuantities)) {
    if (rowKeys.has(cell.rowKey)) add(cell.sizeId, cell.sizeName);
  }
  for (const prow of pendingRows) {
    for (const sizeId of Object.keys(prow.sizeQuantities)) add(sizeId, sizeId);
  }
  return sizes;
}

function ProductArchiveSidePanelV2(p: {
  target: ViewedProductTarget;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  denied: (error: HttpQueryError) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const archive = useProductArchive({
    productId: p.target.productId,
    productReader: p.productReader,
    scope: p.scope,
    denied: p.denied,
  });

  useEffect(() => { setCopied(false); }, [p.target.productId]);

  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);
  const code = archive.basics?.code || p.target.code;
  const name = archive.basics?.name || p.target.name;
  const priceRaw = archive.basics?.retailPrice;
  const price = priceRaw ? (priceRaw.startsWith('¥') ? priceRaw : `¥${priceRaw}`) : '';

  const attrs: [string, string | null | undefined][] = [
    ['系统货号', archive.basics?.systemCode],
    ['商品分类', archive.basics?.categoryLabel],
    ...(showYear ? [['年份', archive.basics?.yearLabel] as [string, string | null | undefined]] : []),
    ['季节', archive.basics?.seasonLabel],
    ['厚薄', archive.basics?.thickness],
    ['领型 / 裤型', archive.basics?.collarPantsType],
    ...(showSupplier ? [['供应商', archive.basics?.supplierLabel] as [string, string | null | undefined]] : []),
  ];

  const colors = archive.specs?.colors.map(c => c.label) ?? [];
  const fits = archive.specs?.fits.map(f => f.label) ?? [];
  const sizeGroupLabel = archive.specs?.sizeGroup?.label ?? '—';
  const sizeGroupTitle = archive.specs?.sizes.map(s => s.label).join(' / ') ?? '';
  const hasRetouched = archive.groups.some(g => g.photos.length > 0);

  return (
    <aside className="td-scan-pane is-split" aria-label="商品资料侧拉窗">
      <div className="td-scan-head">
        <div className="td-scan-head-title">
          <strong>商品资料</strong>
          <UiButton
            type="text"
            className="td-prod-copy-btn"
            title="点击复制款号"
            onClick={() => {
              void copyProductCode(code, () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {code}{copied ? ' · 已复制' : ''}
          </UiButton>
        </div>
        <UiButton type="text" className="nj-close-btn" onClick={p.onClose} aria-label="关闭商品资料">
          {CLOSE_ICON}
        </UiButton>
      </div>
      <div className="td-prod-side-body">
        {archive.loading ? (
          <div className="td-skel-side" aria-label="正在读取商品资料" aria-busy="true">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span className="nj-skel-bar" style={{ width: '58%', height: 22 }} />
              <span className="nj-skel-bar" style={{ width: 64, height: 20 }} />
            </div>
            <div className="td-prod-grid-2">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="td-prod-kv-box">
                  <span className="nj-skel-bar" style={{ width: 48, height: 12 }} />
                  <span className="nj-skel-bar" style={{ width: '74%', height: 16, marginTop: 6 }} />
                </div>
              ))}
            </div>
            <div className="td-prod-spec-block">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="td-prod-spec-group">
                  <span className="nj-skel-bar" style={{ width: 44, height: 12 }} />
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <span className="nj-skel-bar" style={{ width: 52, height: 22 }} />
                    <span className="nj-skel-bar" style={{ width: 52, height: 22 }} />
                    <span className="nj-skel-bar" style={{ width: 64, height: 22 }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : archive.error ? (
          <div className="nj-muted" style={{ padding: '20px 0' }}>
            商品资料读取失败。{' '}
            <UiButton type="text" onClick={archive.retry}>重试</UiButton>
          </div>
        ) : (
          <>
            <div className="td-prod-title-bar">
              <div className="td-prod-title-left">
                <h4>{name}</h4>
                {!hasRetouched ? <span className="td-prod-no-img">暂无精修图</span> : null}
              </div>
              {price ? <span className="td-prod-price">{price}</span> : null}
            </div>
            {hasRetouched ? (
              <div className="td-prod-photo-section">
                <UiProductPhotos
                  groups={archive.groups}
                  styleCode={code}
                  zoomPosition="left"
                  onDownloadAll={items => { void archive.downloadAll(items); }}
                />
              </div>
            ) : null}
            <dl className="td-prod-grid-2">
              {attrs.map(([k, v]) => (
                <div key={k} className="td-prod-kv-box">
                  <dt>{k}</dt>
                  <dd className={v ? undefined : 'is-empty'}>{v || '—'}</dd>
                </div>
              ))}
            </dl>
            <div className="td-prod-spec-block">
              <div className="td-prod-spec-group">
                <span>颜色</span>
                <div className="td-prod-pills">
                  {colors.length ? colors.map(c => <span key={c} className="td-prod-pill">{c}</span>) : <span className="nj-muted">未设置</span>}
                </div>
              </div>
              <div className="td-prod-spec-group">
                <span>版型</span>
                <div className="td-prod-pills">
                  {fits.length ? fits.map(f => <span key={f} className="td-prod-pill">{f}</span>) : <span className="nj-muted">未设置</span>}
                </div>
              </div>
              <div className="td-prod-spec-group">
                <span>所属尺码组</span>
                <div className="td-prod-pills">
                  <span className="td-prod-pill" title={sizeGroupTitle}>{sizeGroupLabel}</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

function TransferDetailSkeletonV2({ label }: { label: string }) {
  return (
    <div className="td-skel-root" role="status" aria-label={label} aria-busy="true">
      <div className="td-doc-meta">
        <div className="td-meta-grid-12">
          <div className="td-meta-field td-col-2">
            <span className="nj-skel-bar" style={{ width: 54, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-2">
            <span className="nj-skel-bar" style={{ width: 46, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-4">
            <span className="nj-skel-bar" style={{ width: 48, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-4">
            <span className="nj-skel-bar" style={{ width: 48, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-12">
            <span className="nj-skel-bar" style={{ width: 32, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
        </div>
      </div>

      <div className="td-section-bar">
        <div className="td-section-title">
          <span className="nj-skel-bar" style={{ width: 72, height: 18 }} />
          <span className="nj-skel-bar" style={{ width: 56, height: 14 }} />
        </div>
        <span className="nj-skel-bar" style={{ width: 96, height: 32 }} />
      </div>

      <div className="td-skel-table">
        <div className="td-skel-thead">
          <span className="nj-skel-bar" style={{ width: 92, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 34, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 34, height: 13 }} />
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i} className="nj-skel-bar" style={{ width: '64%', height: 13, margin: '0 auto' }} />
          ))}
          <span className="nj-skel-bar" style={{ width: 28, height: 13, margin: '0 auto' }} />
          <span className="nj-skel-bar" style={{ width: 36, height: 13, margin: '0 auto' }} />
        </div>
        {Array.from({ length: 6 }, (_, rowIdx) => (
          <div key={rowIdx} className="td-skel-tr">
            <span className="nj-skel-bar" style={{ width: `${72 + (rowIdx % 3) * 8}%`, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 46, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 38, height: 15 }} />
            {Array.from({ length: 7 }, (_, colIdx) => (
              <span
                key={colIdx}
                className="nj-skel-bar"
                style={{ width: (rowIdx + colIdx) % 2 === 0 ? 24 : 18, height: 14, margin: '0 auto', opacity: (rowIdx + colIdx) % 3 === 0 ? 0.45 : 0.85 }}
              />
            ))}
            <span className="nj-skel-bar" style={{ width: 24, height: 15, margin: '0 auto' }} />
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
              <span className="nj-skel-bar" style={{ width: 28, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: 28, height: 14 }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TransferProposalBodyV2(p: {
  proposal: TransferProposalSession;
  session: V2TransferSession;
  principal: AuthenticationPrincipal;
  productReader: ProductReadOnlyReader;
  denied: (error: HttpQueryError) => void;
  busy: boolean;
  docNumber?: string;
  retainedResponsible?: { id: string; name: string } | null;
  retainedToWarehouse?: { id: string; hallId: string | null } | null;
  onToHallResolved?: (hallId: string | null) => void;
  responsibleStaff?: DocumentResponsibleStaffCapability;
  onResponsibleIntent?: () => void;
  fieldErrors: FieldErrors;
  rowErrors: Record<string, UiSizeMatrixRowError>;
  onClearFieldError: (key: keyof FieldErrors) => void;
  onClearRowError: (rowKey: string) => void;
  viewProduct: ViewedProductTarget | null;
  onToggleViewProduct: (target: ViewedProductTarget) => void;
  canPrintLabels: boolean;
  onOpenRowLabel: (req: LabelModalRequest) => void;
  onFooterChange: (info: { styles: number; totalQty: string | null; sizeGroupBlocked: boolean }) => void;
  cellHints?: Readonly<Record<string, Readonly<Record<string, UiSizeMatrixCellHint>>>>;
}) {
  const s = p.proposal;
  const state = useSyncExternalStore(s.subscribe, s.getSnapshot, s.getSnapshot);
  const { draft, pendingRows } = state;

  const [fromList, setFromList] = useState<readonly CurrentTransferWarehouse[]>([]);
  const [toList, setToList] = useState<readonly CurrentTransferWarehouse[]>([]);
  const [whError, setWhError] = useState(false);
  const [whRetry, setWhRetry] = useState(0);
  const [staffList, setStaffList] = useState<readonly V2ResponsibleStaffOption[]>([]);
  const [staffError, setStaffError] = useState(false);
  const [staffRetry, setStaffRetry] = useState(0);
  const [groups, setGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(new Map());
  const [groupError, setGroupError] = useState(false);
  const [groupRetry, setGroupRetry] = useState(0);
  const [deleting, setDeleting] = useState<{ key: string; label: string; isPending?: boolean } | null>(null);
  const [mergePrompt, setMergePrompt] = useState<{
    rowKey: string;
    kind: 'color' | 'fit';
    nextId: string;
    productId: string;
    productCode: string;
    productName: string;
    nextColorName: string;
    nextFitName: string;
    movingQuantity: string;
    skus: readonly CurrentFormSku[];
    group: DictionarySizeGroup | undefined;
    expectedDraft: typeof draft;
    expectedMatrix: typeof state.matrixQuantities;
  } | null>(null);
  const [committedSkus, setCommittedSkus] = useState<ReadonlyMap<string, { phase: 'loading' | 'ready' | 'error'; skus: readonly CurrentFormSku[] }>>(() => new Map());
  const committedSkusRef = useRef(committedSkus);
  committedSkusRef.current = committedSkus;
  const viewProductRef = useRef(p.viewProduct);
  viewProductRef.current = p.viewProduct;
  const [skuRetryTick, setSkuRetryTick] = useState(0);
  useEffect(() => {
    committedSkusRef.current = new Map();
    setCommittedSkus(new Map());
    setMergePrompt(null);
  }, [s]);
  useEffect(() => {
    setMergePrompt(null);
  }, [draft, state.matrixQuantities]);
  const [focusReq, setFocusReq] = useState<{ rowKey: string; seq: number } | null>(null);
  const triggerRowFocus = useCallback((rowKey: string) => setFocusReq(prev => ({ rowKey, seq: (prev?.seq ?? 0) + 1 })), []);
  const matrixPaneRef = useRef<HTMLDivElement>(null);
  const entryInputRef = useRef<HTMLInputElement>(null);
  const [entryProductMap, setEntryProductMap] = useState<ReadonlyMap<string, CurrentFormProduct>>(() => new Map());
  const entryProductMapRef = useRef(entryProductMap);
  entryProductMapRef.current = entryProductMap;

  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setWhError(false);
    const loadDirection = async (direction: 'FROM' | 'TO') => {
      const collected: CurrentTransferWarehouse[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.session.current.readTransferWarehouses({ direction, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return null;
        for (const item of res.items) collected.push(item);
        if (BigInt(page * 20) >= res.exactTotal || res.items.length < 20) break;
      }
      return collected;
    };
    let hadErr = false;
    const handleErr = (err: unknown) => {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else hadErr = true;
      return null;
    };
    void Promise.all([
      loadDirection('FROM').catch(handleErr),
      loadDirection('TO').catch(handleErr),
    ]).then(([f, t]) => {
      if (signal.aborted) return;
      if (f) {
        setFromList(f);
        if (!p.docNumber && f.length === 1 && !s.getSnapshot().draft.from) {
          s.applyDefaultFromWarehouse(f[0]!, s.getSnapshot().draft);
        }
      }
      if (t) setToList(t);
      setWhError(hadErr);
    });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, p.denied, p.docNumber, s, whRetry]);

  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active || !p.responsibleStaff) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setStaffError(false);
    void p.session.readResponsibleStaffOptions(signal)
      .then(items => {
        if (signal.aborted) return;
        setStaffList(items);
        const empId = p.session.currentEmployee.id;
        if (!p.docNumber && empId && s.canDefaultResponsibleStaff && s.matchesIdentity(scope)) {
          const exact = items.find(st => st.id === empId);
          if (exact) {
            s.applyDefaultResponsibleStaff({ id: exact.id, name: exact.name }, empId, s.getSnapshot().draft);
          }
        }
      })
      .catch(err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setStaffError(true);
      });
    return () => ctrl.abort();
  }, [p.responsibleStaff, p.session, p.denied, p.docNumber, s, staffRetry]);

  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    void p.session.current.readProducts({ context: { kind: 'TRANSFER' }, search: '', page: 1, pageSize: 20 }, signal)
      .then(res => {
        if (signal.aborted) return;
        setEntryProductMap(prev => {
          const next = new Map(prev);
          for (const item of res.items) next.set(item.id, item);
          return next;
        });
      }).catch(err => {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, p.denied]);

  const identities = draft.lines.map(transferProposalLineIdentity);
  const committedProductTargetsKey = JSON.stringify(
    [...new Map(identities.map(id => [id.productId, id.sizeGroupId] as const)).entries()].sort((a, b) => a[0].localeCompare(b[0])),
  );

  useEffect(() => {
    if (!draft.lines.length) return;
    setEntryProductMap(prev => {
      let changed = false;
      const next = new Map(prev);
      for (const line of draft.lines) {
        const id = transferProposalLineIdentity(line);
        if (!next.has(id.productId)) {
          const typedGroupId = entityId('sizeGroup', id.sizeGroupId);
          next.set(
            id.productId,
            line.product
              ? { ...line.product, sizeGroupId: line.product.sizeGroupId ?? typedGroupId }
              : {
                  id: entityId('product', id.productId),
                  code: id.productCode,
                  name: id.productName,
                  sizeGroupId: typedGroupId,
                  retailPrice: null,
                  minimumPriceAvailability: 'UNAVAILABLE',
                },
          );
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [draft.lines]);

  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const targets = JSON.parse(committedProductTargetsKey) as [string, string][];
    const missing = targets.filter(([productId]) => committedSkusRef.current.get(productId)?.phase !== 'ready');
    if (!missing.length) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setCommittedSkus(prev => {
      const next = new Map(prev);
      for (const [productId] of missing) {
        const cur = next.get(productId);
        if (cur?.phase !== 'ready') next.set(productId, { phase: 'loading', skus: cur?.skus ?? [] });
      }
      return next;
    });
    void Promise.all(
      missing.map(async ([productId, sizeGroupId]) => {
        try {
          const skus = await s.readProductSkusComplete(productId, sizeGroupId, signal);
          if (signal.aborted || s.getSnapshot().disposed) return;
          setCommittedSkus(prev => {
            const next = new Map(prev);
            next.set(productId, { phase: 'ready', skus });
            return next;
          });
        } catch (err) {
          if (signal.aborted || s.getSnapshot().disposed) return;
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
            p.denied(err);
            return;
          }
          setCommittedSkus(prev => {
            const next = new Map(prev);
            next.set(productId, { phase: 'error', skus: prev.get(productId)?.skus ?? [] });
            return next;
          });
        }
      }),
    );
    return () => ctrl.abort();
  }, [committedProductTargetsKey, skuRetryTick, s, p.session.scope, p.denied]);

  const groupIdsWanted = JSON.stringify(
    [...new Set([
      ...identities.map(row => row.sizeGroupId),
      ...pendingRows.flatMap(row => (row.product.sizeGroupId ? [String(row.product.sizeGroupId)] : [])),
      ...(state.pending.product?.sizeGroupId ? [String(state.pending.product.sizeGroupId)] : []),
    ])].sort(),
  );

  useEffect(() => {
    const requested = JSON.parse(groupIdsWanted) as string[];
    if (!requested.length || requested.every(id => groups.has(id))) {
      setGroupError(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    setGroupError(false);
    void (async () => {
      try {
        const found = new Map(groups);
        for (let page = 1; ; page++) {
          const result = await s.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
          if (signal.aborted) return;
          for (const group of result.items) if (requested.includes(group.id)) found.set(group.id, group);
          if (requested.every(id => found.has(id))) break;
          if (page * 100 >= result.total) throw new Error('GROUP_UNAVAILABLE');
        }
        if (!signal.aborted) setGroups(found);
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
          else setGroupError(true);
        }
      }
    })();
    return () => ctrl.abort();
  }, [s, p.session.scope, groupIdsWanted, groupRetry, p.denied]);

  const fromOptions = useMemo<WarehouseOptions>(() => {
    const merged: readonly { id: string; name: string; hallId?: string; hallName?: string }[] =
      draft.from && !fromList.some(w => w.id === draft.from!.id) ? [draft.from, ...fromList] : fromList;
    const empWh = p.principal.hallId ? merged.find(w => w.hallId === p.principal.hallId) : undefined;
    const mainWarehouseId = findMainWarehouseId(merged);
    return {
      employeeWarehouseId: empWh?.id ?? '',
      ...(mainWarehouseId ? { mainWarehouseId } : {}),
      warehouses: merged.map(w => {
        const province = inferWarehouseProvince(w.name, w.hallName);
        const city = inferWarehouseCity(w.name, w.hallName);
        return {
          id: w.id,
          name: w.name,
          ...(province ? { province } : {}),
          city,
          initials: inferWarehouseInitials(w.name, city, w.hallName),
        };
      }),
    };
  }, [fromList, draft.from, p.principal.hallId]);

  const toOptions = useMemo<WarehouseOptions>(() => {
    const merged: readonly { id: string; name: string; hallId?: string; hallName?: string }[] =
      draft.to && !toList.some(w => w.id === draft.to!.id) ? [draft.to, ...toList] : toList;
    const empWh = p.principal.hallId ? merged.find(w => w.hallId === p.principal.hallId) : undefined;
    const mainWarehouseId = findMainWarehouseId(merged);
    return {
      employeeWarehouseId: empWh?.id ?? '',
      ...(mainWarehouseId ? { mainWarehouseId } : {}),
      warehouses: merged.map(w => {
        const province = inferWarehouseProvince(w.name, w.hallName);
        const city = inferWarehouseCity(w.name, w.hallName);
        return {
          id: w.id,
          name: w.name,
          ...(province ? { province } : {}),
          city,
          initials: inferWarehouseInitials(w.name, city, w.hallName),
        };
      }),
    };
  }, [toList, draft.to, p.principal.hallId]);

  const resolvedToHallId = useMemo<string | null>(() => {
    if (!draft.to) return null;
    const fromCatalog = toList.find(w => w.id === draft.to!.id)?.hallId;
    if (fromCatalog) return fromCatalog;
    if (p.retainedToWarehouse && p.retainedToWarehouse.id === draft.to.id) {
      return p.retainedToWarehouse.hallId;
    }
    return null;
  }, [draft.to, toList, p.retainedToWarehouse]);

  useEffect(() => {
    p.onToHallResolved?.(resolvedToHallId);
  }, [resolvedToHallId, p.onToHallResolved]);

  const selectedResponsible = draft.responsible === undefined ? p.retainedResponsible ?? null : draft.responsible;
  const staffChoices = useMemo(() => {
    const empId = p.session.currentEmployee.id;
    const myHallId = p.principal.hallId;
    const inStaffList = Boolean(selectedResponsible && staffList.some(st => st.id === selectedResponsible.id));
    const sorted = orderedResponsibleStaff(staffList, { currentEmployeeId: empId, currentHallId: myHallId });
    const mapped = sorted.map(st => {
      const hallText = st.hallName?.trim() || '总部';
      const recommended = isSameResponsibleHall(st, { currentEmployeeId: empId, currentHallId: myHallId });
      return {
        value: st.id,
        label: st.name,
        meta: hallText,
        search: `${st.name} ${hallText}${recommended ? ' 本厅 推荐' : ''}`,
        ...(recommended ? { badge: '本厅推荐' } : {}),
      };
    });
    if (selectedResponsible && !inStaffList) {
      return [
        {
          value: selectedResponsible.id,
          label: selectedResponsible.name,
          meta: '已留存',
          search: selectedResponsible.name,
        },
        ...mapped,
      ];
    }
    return mapped;
  }, [staffList, selectedResponsible, p.session.currentEmployee.id, p.principal.hallId]);

  const entryProductChoices = useMemo<ProductChoice[]>(() => {
    return [...entryProductMap.values()].map(prod => ({
      id: prod.id,
      styleCode: prod.code,
      name: prod.name,
      systemCode: '',
      ...(prod.retailPrice ? { retailPrice: prod.retailPrice } : {}),
    }));
  }, [entryProductMap]);

  const searchEntryProductsPage = useCallback(async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    try {
      const res = await p.session.current.readProducts({ context: { kind: 'TRANSFER' }, search: term, page, pageSize: 20 }, signal);
      if (signal.aborted) return { ids: [], hasMore: false };
      setEntryProductMap(prev => {
        const next = new Map(prev);
        for (const item of res.items) next.set(item.id, item);
        return next;
      });
      const totalNum = Number(res.exactTotal);
      return {
        ids: res.items.map(item => item.id),
        hasMore: BigInt(page) * 20n < res.exactTotal && res.items.length > 0,
        ...(Number.isSafeInteger(totalNum) ? { total: totalNum } : {}),
      };
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      throw err;
    }
  }, [p.session.current, p.session.scope, p.denied]);

  const showEntrySupplier = canViewProductSupplier(p.session.scope.identity);
  const showEntryYear = canViewProductYear(p.session.scope.identity);

  const readEntryProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    const req = { parameters: { productId: id }, signal, identity: p.session.scope.identity, routeInstanceId: p.session.scope.routeInstanceId, entityId: id };
    let accessErr: HttpQueryError | null = null;
    const safePart = async <T,>(task: Promise<T>): Promise<T | null> => {
      try { return await task; }
      catch (err) {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind) && !accessErr) accessErr = err;
        return null;
      }
    };
    const [basics, specs, images] = await Promise.all([
      safePart(p.productReader.readProductBasics(req)),
      safePart(p.productReader.readProductSpecifications(req)),
      safePart(p.productReader.readProductImages(req)),
    ]);
    if (accessErr) {
      p.denied(accessErr);
      throw accessErr;
    }
    const cached = entryProductMapRef.current.get(id);
    const code = basics?.code ?? cached?.code ?? id;
    const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
    const attrs: Record<string, string> = {};
    if (showEntryYear) attrs['年份'] = basics?.yearLabel ?? '';
    if (basics?.thickness) attrs['厚薄'] = basics.thickness;
    if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
    return {
      id,
      styleCode: code,
      name: basics?.name ?? cached?.name ?? '',
      systemCode: basics?.systemCode ?? '',
      ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
      ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : cached?.retailPrice ? { retailPrice: cached.retailPrice } : {}),
      ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
      ...(showEntrySupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
      ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
      ...(flatUrls.length ? { photos: flatUrls } : {}),
      ...(groups.length ? { photoGroups: groups } : {}),
      ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
    };
  }, [p.productReader, p.session.scope, p.denied, showEntrySupplier, showEntryYear]);

  const committedMap = new Map<string, { key: string; identity: ReturnType<typeof transferProposalLineIdentity>; lines: (typeof draft.lines)[number][] }>();
  for (let i = 0; i < draft.lines.length; i++) {
    const line = draft.lines[i]!;
    const identity = identities[i]!;
    const key = transferProposalRowKey(identity);
    const prior = committedMap.get(key);
    committedMap.set(key, { key, identity, lines: [...(prior?.lines ?? []), line] });
  }

  const sectionIds = [...new Set([
    ...[...committedMap.values()].map(r => r.identity.sizeGroupId),
    ...pendingRows.flatMap(r => (r.product.sizeGroupId ? [String(r.product.sizeGroupId)] : [])),
  ])];

  const groupedSections = sectionIds
    .map(id => ({
      id,
      group: groups.get(id),
      rows: [...committedMap.values()].filter(r => r.identity.sizeGroupId === id),
      pendingRows: pendingRows.filter(r => r.product.sizeGroupId === id),
    }))
    .sort((a, b) => compareSizeGroupRank(a.group, b.group));

  const totalQty = sumRawQuantitiesV2([
    ...draft.lines.map(r => r.quantity),
    ...Object.values(state.matrixQuantities).map(c => c.quantity),
    ...pendingRows.flatMap(r => Object.values(r.sizeQuantities)),
  ]);
  const styleCount = new Set([
    ...identities.map(r => r.productId),
    ...pendingRows.map(r => r.product.id),
  ]).size;
  const sizeGroupUnavailable = groupError || groupedSections.some(sec => !sec.group);

  useEffect(() => {
    p.onFooterChange({ styles: styleCount, totalQty, sizeGroupBlocked: sizeGroupUnavailable });
  }, [styleCount, totalQty, sizeGroupUnavailable]);

  useEffect(() => {
    if (!focusReq || p.busy || sizeGroupUnavailable) return;
    const raf = requestAnimationFrame(() => {
      const rowEl = matrixPaneRef.current?.querySelector<HTMLTableRowElement>(`tr[data-nj-mx-row="${CSS.escape(focusReq.rowKey)}"]`);
      if (!rowEl) return;
      const missingSpecInput = rowEl.querySelector<HTMLElement>('[data-nj-spec-empty="true"] input:not([disabled]), [data-nj-spec-empty="true"] .arco-select[tabindex]');
      if (missingSpecInput) { missingSpecInput.focus(); return; }
      const qtyInput = rowEl.querySelector<HTMLInputElement>('input[data-nj-mx-qty="true"]:not([disabled])');
      if (qtyInput) { qtyInput.focus(); qtyInput.select(); }
    });
    return () => cancelAnimationFrame(raf);
  }, [focusReq, p.busy, sizeGroupUnavailable]);

  const toLabelLine = (line: (typeof draft.lines)[number]): V2LabelLineInput | null => {
    if (!line.sku) return null;
    const raw = line.quantity.trim();
    if (!raw || raw === '0') return null;
    const id = transferProposalLineIdentity(line);
    return {
      skuId: line.sku.id,
      productCode: line.sourceSnapshot?.productCode ?? id.productCode,
      productName: line.sourceSnapshot?.productName ?? id.productName,
      colorName: line.sourceSnapshot?.colorName ?? id.colorName,
      fitName: line.sourceSnapshot?.fitName ?? id.fitName,
      sizeName: id.sizeName,
      quantity: raw,
    };
  };

  const hasBadLabelQty = (lines: typeof draft.lines) =>
    lines.some(l => {
      const raw = l.quantity.trim();
      if (!/^[1-9]\d{0,18}$/.test(raw)) return true;
      return BigInt(raw) > 1_000_000n;
    });
  const labelDisabled = p.busy || state.dirty || pendingRows.length > 0 || Object.keys(state.matrixQuantities).length > 0 || draft.lines.some(l => !l.sku);

  const rowLabelMeta = new Map<string, { title: string; lines: V2LabelLineInput[]; disabledReason: string | false }>();
  const pendingRowByKey = new Map(pendingRows.map(r => [r.id, r]));

  const matrixSections: UiSizeMatrixSection[] = groupedSections.map(sec => {
    const sizeList = resolveSectionSizesV2(
      sec.group,
      sec.rows.map(r => ({ key: r.key, lines: r.lines.map(transferProposalLineIdentity) })),
      state.matrixQuantities,
      sec.pendingRows,
    );
    const matrixSizes = sizeList.length ? sizeList : DEFAULT_EMPTY_SIZES;

    const committedRows: UiSizeMatrixRow[] = sec.rows.map(row => {
      const qtyRecord: Record<string, string> = {};
      for (const sz of sizeList) {
        const line = row.lines.find(l => transferProposalLineIdentity(l).sizeId === sz.id);
        if (line) {
          qtyRecord[sz.id] = line.quantity;
        } else {
          const raw = state.matrixQuantities[JSON.stringify([row.key, sz.id])]?.quantity ?? '';
          qtyRecord[sz.id] = raw === '0' ? '' : raw;
        }
      }
      const code = row.identity.productCode ?? '未记录';
      const name = row.identity.productName ?? '未记录';
      const color = row.identity.colorName ?? '未记录';
      const fit = row.identity.fitName ?? '未记录';
      if (p.docNumber) {
        const labelLines = row.lines.map(toLabelLine).filter((x): x is V2LabelLineInput => x !== null);
        const bad = hasBadLabelQty(row.lines);
        rowLabelMeta.set(row.key, {
          title: `${code} ${color}/${fit}`,
          lines: labelLines,
          disabledReason: bad ? '该行存在无效数量，请修正后再打印' : labelDisabled ? '请先保存修改后再打印吊牌' : labelLines.length === 0 ? '该行暂无可打印数量' : false,
        });
      }
      return {
        key: row.key,
        productId: row.identity.productId,
        productCode: code,
        productName: name,
        color,
        fit,
        quantities: qtyRecord,
      };
    });

    const pendingMatrixRows: UiSizeMatrixRow[] = sec.pendingRows.map((row: TransferPendingRow) => {
      const qtyRecord: Record<string, string> = {};
      for (const sz of sizeList) {
        const raw = row.sizeQuantities[sz.id] ?? '';
        qtyRecord[sz.id] = raw === '0' ? '' : raw;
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
        ...(row.phase === 'error' ? { replacementNotice: '规格读取失败，可在上方重试或删除' } : {}),
      };
    });

    return {
      sizeGroupId: sec.id,
      sizeGroupName: sec.group?.name ?? '尺码组',
      sizes: matrixSizes,
      rows: [...committedRows, ...pendingMatrixRows],
    };
  });

  const handleQtyChange = (rowKey: string, sizeId: string, raw: string) => {
    p.onClearRowError(rowKey);
    const normalized = normalizeTransferQuantityInput(raw);
    const prow = pendingRowByKey.get(rowKey);
    if (prow) {
      const grp = prow.product.sizeGroupId ? groups.get(prow.product.sizeGroupId) : undefined;
      if (grp) s.setPendingRowSizeQuantity(prow.id, grp, sizeId, normalized);
      return;
    }
    const crow = committedMap.get(rowKey);
    if (crow) {
      const grp = groups.get(crow.identity.sizeGroupId);
      if (grp) s.setMatrixSizeQuantity(rowKey, grp, sizeId, normalized);
    }
  };

  const handleDeleteRow = (row: UiSizeMatrixRow) => {
    p.onClearRowError(row.key);
    const prow = pendingRowByKey.get(row.key);
    if (prow) {
      s.removePendingRow(prow.id);
      return;
    }
    const crow = committedMap.get(row.key);
    if (crow) {
      setDeleting({
        key: row.key,
        label: [crow.identity.productCode, crow.identity.productName, crow.identity.colorName, crow.identity.fitName].filter(Boolean).join(' / '),
      });
    }
  };

  const lastSec = matrixSections[matrixSections.length - 1];
  const entrySizes = lastSec ? lastSec.sizes : DEFAULT_EMPTY_SIZES;
  const entryGroupId = lastSec ? lastSec.sizeGroupId : '__default__';

  const entryRowNode = (
    <UiProductPicker
      mode="single"
      variant="inline"
      placeholder="搜索款号 / 名称添加商品"
      inputRef={entryInputRef}
      products={entryProductChoices}
      searchPage={searchEntryProductsPage}
      readDetail={readEntryProductDetail}
      historyKey={`nj.erp.transfer.entryProducts:${p.principal.accountId}`}
      value={[]}
      onChange={ids => {
        const pickedId = ids[0];
        if (!pickedId) return;
        const found = entryProductMap.get(pickedId);
        if (found) {
          void s.addPendingRowDirect(found).then(res => {
            if (res.ok && res.rowId) triggerRowFocus(res.rowId);
          });
        }
      }}
    />
  );

  const errorBannerText = [state.notice, state.errors.join('；')].filter(Boolean).join('；');
  const ungroupedPendingRows = pendingRows.filter(r => !r.product.sizeGroupId);
  const failedSkuPendingRows = pendingRows.filter(r => r.product.sizeGroupId && r.phase === 'error');
  const committedSkuError = [...committedMap.values()].some(r => committedSkus.get(r.identity.productId)?.phase === 'error');
  const rowProductChoices = useMemo<ProductChoice[]>(() => {
    const byId = new Map<string, ProductChoice>(entryProductChoices.map(item => [item.id, item]));
    for (const row of committedMap.values()) {
      if (!byId.has(row.identity.productId)) {
        byId.set(row.identity.productId, {
          id: row.identity.productId,
          styleCode: row.identity.productCode,
          name: row.identity.productName,
          systemCode: '',
        });
      }
    }
    for (const prow of pendingRows) {
      if (!byId.has(prow.product.id)) {
        byId.set(prow.product.id, {
          id: prow.product.id,
          styleCode: prow.product.code,
          name: prow.product.name,
          systemCode: '',
        });
      }
    }
    return [...byId.values()];
  }, [entryProductChoices, committedMap, pendingRows]);

  const handleCommittedSpecChange = (row: UiSizeMatrixRow, kind: 'color' | 'fit', nextId: string) => {
    if (!nextId) return;
    p.onClearRowError(row.key);
    const crow = committedMap.get(row.key);
    const skuEntry = committedSkus.get(row.productId);
    if (!crow || skuEntry?.phase !== 'ready') return;
    const grp = groups.get(crow.identity.sizeGroupId);
    const res = s.replaceCommittedRowSpec(row.key, kind, nextId, skuEntry.skus, grp, false);
    if (res.status === 'needs-merge' && res.nextColor && res.nextFit) {
      setMergePrompt({
        rowKey: row.key,
        kind,
        nextId,
        productId: row.productId,
        productCode: row.productCode,
        productName: row.productName,
        nextColorName: res.nextColor.name,
        nextFitName: res.nextFit.name,
        movingQuantity: res.movingQuantity ?? '0',
        skus: skuEntry.skus,
        group: grp,
        expectedDraft: draft,
        expectedMatrix: state.matrixQuantities,
      });
    } else if (res.status === 'updated' && res.targetRowKey && viewProductRef.current?.rowKey === row.key) {
      p.onToggleViewProduct({ rowKey: res.targetRowKey, productId: row.productId, code: row.productCode, name: row.productName });
    }
  };

  return (
    <>
      <div className="td-doc-meta is-editable">
        <div className="td-meta-grid-12">
          <div className="td-meta-field td-col-2">
            <span className="td-meta-label">单据日期 <em className="td-req">*</em></span>
            <div className="nj-field-err-wrap">
              <UiDatePicker
                ariaLabel="单据日期"
                value={draft.businessDate}
                allowClear={false}
                disabled={p.busy}
                onChange={businessDate => s.setHeader({ businessDate })}
              />
            </div>
          </div>
          <div className="td-meta-field td-col-2">
            <span className="td-meta-label">负责人 {p.responsibleStaff ? <em className="td-req">*</em> : null}</span>
            <div className={`nj-field-err-wrap${p.fieldErrors.responsible ? ' is-field-error' : ''}`}>
              <UiSelect
                ariaLabel="负责人"
                value={selectedResponsible?.id ?? ''}
                placeholder={p.responsibleStaff ? '选择负责人' : '未指定负责人'}
                disabled={p.busy || !p.responsibleStaff}
                allowClear={false}
                showSearch
                choices={staffChoices}
                onChange={id => {
                  p.onResponsibleIntent?.();
                  p.onClearFieldError('responsible');
                  if (!id) return;
                  const hit = staffList.find(st => st.id === id) ?? (selectedResponsible?.id === id ? selectedResponsible : null);
                  if (hit) s.selectResponsibleStaff({ id: hit.id, name: hit.name });
                }}
              />
              {p.fieldErrors.responsible ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.responsible}</span> : null}
            </div>
          </div>
          <div className="td-meta-field td-col-4">
            <span className="td-meta-label">出库仓 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.from ? ' is-field-error' : ''}`}>
              <UiWarehousePicker
                {...fromOptions}
                mode="single"
                label="出库仓"
                valueKey="id"
                value={draft.from ? [draft.from.id] : []}
                excludeIds={draft.to ? [draft.to.id] : []}
                disabled={p.busy}
                placeholder="选择出库仓"
                onChange={ids => {
                  p.onClearFieldError('from');
                  const id = ids[0];
                  if (!id) { s.clearWarehouse('FROM'); return; }
                  const wh = fromList.find(w => w.id === id);
                  if (wh) s.selectWarehouseDirect('FROM', wh);
                }}
              />
              {p.fieldErrors.from ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.from}</span> : null}
            </div>
          </div>
          <div className="td-meta-field td-col-4">
            <span className="td-meta-label">入库仓 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.to ? ' is-field-error' : ''}`}>
              <UiWarehousePicker
                {...toOptions}
                mode="single"
                label="入库仓"
                valueKey="id"
                value={draft.to ? [draft.to.id] : []}
                excludeIds={draft.from ? [draft.from.id] : []}
                disabled={p.busy}
                placeholder="选择入库仓"
                onChange={ids => {
                  p.onClearFieldError('to');
                  const id = ids[0];
                  if (!id) { s.clearWarehouse('TO'); return; }
                  const wh = toList.find(w => w.id === id);
                  if (wh) s.selectWarehouseDirect('TO', wh);
                }}
              />
              {p.fieldErrors.to ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.to}</span> : null}
            </div>
          </div>
          <div className="td-meta-field td-col-12">
            <span className="td-meta-label">备注</span>
            <UiFilterInput
              aria-label="备注"
              value={draft.note}
              disabled={p.busy}
              allowClear
              placeholder="输入本单备注、物流单号或调拨说明（可选）"
              onChange={note => s.setHeader({ note })}
            />
          </div>
        </div>
      </div>

      <div className="td-alerts">
        {whError ? (
          <UiAlertBar tone="warning" label="仓库列表" actions={<UiButton onClick={() => setWhRetry(n => n + 1)}>重试</UiButton>}>
            仓库候选读取失败，可点击重试重新加载。
          </UiAlertBar>
        ) : null}
        {staffError ? (
          <UiAlertBar tone="warning" label="负责人" actions={<UiButton onClick={() => setStaffRetry(n => n + 1)}>重试</UiButton>}>
            负责人候选读取失败，可点击重试重新加载。
          </UiAlertBar>
        ) : null}
        {errorBannerText ? <UiAlertBar tone="danger" label="提示">{errorBannerText}</UiAlertBar> : null}
        {groupError ? (
          <UiAlertBar tone="warning" label="尺码组" actions={<UiButton onClick={() => setGroupRetry(n => n + 1)}>重试</UiButton>}>
            商品尺码组尚未读取完成，当前明细为只读展示，请重试加载后再编辑或审核。
          </UiAlertBar>
        ) : null}
        {committedSkuError ? (
          <UiAlertBar tone="warning" label="商品规格" actions={<UiButton onClick={() => setSkuRetryTick(n => n + 1)}>重试</UiButton>}>
            部分已有明细的可用颜色/版型读取失败，可点击重试恢复下拉切换。
          </UiAlertBar>
        ) : null}
        {ungroupedPendingRows.map(row => (
          <UiAlertBar
            key={row.id}
            tone="warning"
            label="未配尺码组"
            actions={<UiButton disabled={p.busy} onClick={() => s.removePendingRow(row.id)}>删除该商品</UiButton>}
          >
            {row.product.code} {row.product.name} 未配置尺码组，无法参与调拨，请删除后继续保存。
          </UiAlertBar>
        ))}
        {failedSkuPendingRows.map(row => (
          <UiAlertBar
            key={row.id}
            tone="warning"
            label="规格读取失败"
            actions={
              <>
                <UiButton disabled={p.busy} onClick={() => { s.removePendingRow(row.id); void s.addPendingRowDirect(row.product); }}>重试</UiButton>
                <UiButton disabled={p.busy} onClick={() => s.removePendingRow(row.id)}>删除</UiButton>
              </>
            }
          >
            {row.product.code} {row.product.name} 颜色/版型读取失败，可重试或删除重选。
          </UiAlertBar>
        ))}
      </div>

      <div className="td-stage">
        <div className="td-matrix-pane" ref={matrixPaneRef}>
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>调拨明细 <em className="td-req">*</em></strong>
              {matrixSections.length > 0 ? <span className="td-section-sub">{matrixSections.length} 个尺码组</span> : null}
            </div>
          </div>

          <UiSizeMatrix
            editable={!p.busy && !sizeGroupUnavailable}
            disabled={p.busy || sizeGroupUnavailable}
            sections={matrixSections}
            {...(p.cellHints ? { cellHints: p.cellHints } : {})}
            {...(p.viewProduct?.rowKey ? { activeRowKey: p.viewProduct.rowKey } : {})}
            rowErrors={p.rowErrors}
            entryRow={{ sizeGroupId: entryGroupId, sizes: entrySizes, productNode: entryRowNode }}
            onQuantityChange={handleQtyChange}
            onEnterAfterLastQty={() => {
              entryInputRef.current?.focus();
              entryInputRef.current?.select();
            }}
            renderProductCell={row => {
              const prow = pendingRowByKey.get(row.key);
              return (
                <UiProductPicker
                  mode="single"
                  variant="inline"
                  placeholder="搜索款号 / 名称"
                  disabled={p.busy}
                  products={rowProductChoices}
                  searchPage={searchEntryProductsPage}
                  readDetail={readEntryProductDetail}
                  historyKey={`nj.erp.transfer.entryProducts:${p.principal.accountId}`}
                  value={[row.productId]}
                  onChange={ids => {
                    const nextId = ids[0];
                    if (!nextId) {
                      if (prow) {
                        const hasQty = Object.values(prow.sizeQuantities).some(v => v.trim() !== '' && v.trim() !== '0');
                        if (hasQty) {
                          setDeleting({
                            key: prow.id,
                            label: [prow.product.code, prow.product.name, prow.color?.name, prow.fit?.name].filter(Boolean).join(' / '),
                            isPending: true,
                          });
                        } else {
                          p.onClearRowError(prow.id);
                          s.removePendingRow(prow.id);
                        }
                      } else {
                        handleDeleteRow(row);
                      }
                      return;
                    }
                    if (nextId === row.productId) return;
                    const found = entryProductMap.get(nextId);
                    if (!found) return;
                    p.onClearRowError(row.key);
                    if (prow) {
                      void s.replacePendingRowProduct(prow.id, found).then(res => {
                        if (res.ok && res.rowId) triggerRowFocus(res.rowId);
                      });
                    } else {
                      void s.replaceCommittedRowWithProduct(row.key, found).then(res => {
                        if (res.ok && res.rowId) {
                          triggerRowFocus(res.rowId);
                          if (viewProductRef.current?.rowKey === row.key) {
                            p.onToggleViewProduct({ rowKey: res.rowId, productId: found.id, code: found.code, name: found.name });
                          }
                        }
                      });
                    }
                  }}
                />
              );
            }}
            renderColorCell={row => {
              const prow = pendingRowByKey.get(row.key);
              if (!prow) {
                const crow = committedMap.get(row.key);
                const skuEntry = committedSkus.get(row.productId);
                const rawSkus = skuEntry?.phase === 'ready' ? skuEntry.skus : [];
                const optMap = new Map<string, { value: string; label: string }>();
                for (const sku of rawSkus) {
                  if (!optMap.has(sku.colorId)) optMap.set(sku.colorId, { value: sku.colorId, label: sku.colorName });
                }
                if (crow && !optMap.has(crow.identity.colorId)) {
                  optMap.set(crow.identity.colorId, { value: crow.identity.colorId, label: crow.identity.colorName });
                }
                return (
                  <UiSelect
                    variant="inline"
                    ariaLabel="颜色"
                    value={crow?.identity.colorId ?? ''}
                    placeholder="颜色"
                    disabled={p.busy || skuEntry?.phase !== 'ready'}
                    choices={[...optMap.values()]}
                    onChange={cid => handleCommittedSpecChange(row, 'color', cid)}
                  />
                );
              }
              const colorOpts = [...new Map(
                (p.docNumber ? prow.skus : documentSpecOptions(prow.skus, 'color', prow)).map(sku => [sku.colorId, { value: sku.colorId, label: sku.colorName }]),
              ).values()];
              return (
                <div data-nj-spec-empty={prow.color ? undefined : 'true'}>
                  <UiSelect
                    variant="inline"
                    ariaLabel="颜色"
                    value={prow.color?.id ?? ''}
                    placeholder="颜色"
                    disabled={p.busy || prow.phase !== 'ready'}
                    choices={colorOpts}
                    onChange={cid => { p.onClearRowError(prow.id); if (cid && s.selectPendingRowSpec(prow.id, 'color', cid)) triggerRowFocus(prow.id); }}
                  />
                </div>
              );
            }}
            renderFitCell={row => {
              const prow = pendingRowByKey.get(row.key);
              if (!prow) {
                const crow = committedMap.get(row.key);
                const skuEntry = committedSkus.get(row.productId);
                const rawSkus = skuEntry?.phase === 'ready' ? skuEntry.skus : [];
                const colorMatched = crow ? rawSkus.filter(sku => sku.colorId === crow.identity.colorId) : rawSkus;
                const fitSource = colorMatched.length ? colorMatched : rawSkus;
                const optMap = new Map<string, { value: string; label: string }>();
                for (const sku of fitSource) {
                  if (!optMap.has(sku.fitId)) optMap.set(sku.fitId, { value: sku.fitId, label: sku.fitName });
                }
                if (crow && !optMap.has(crow.identity.fitId)) {
                  optMap.set(crow.identity.fitId, { value: crow.identity.fitId, label: crow.identity.fitName });
                }
                return (
                  <UiSelect
                    variant="inline"
                    ariaLabel="版型"
                    value={crow?.identity.fitId ?? ''}
                    placeholder="版型"
                    disabled={p.busy || skuEntry?.phase !== 'ready'}
                    choices={[...optMap.values()]}
                    onChange={fid => handleCommittedSpecChange(row, 'fit', fid)}
                  />
                );
              }
              const fitOpts = [...new Map(
                (p.docNumber ? prow.skus : documentSpecOptions(prow.skus, 'fit', prow)).map(sku => [sku.fitId, { value: sku.fitId, label: sku.fitName }]),
              ).values()];
              return (
                <div data-nj-spec-empty={prow.fit ? undefined : 'true'}>
                  <UiSelect
                    variant="inline"
                    ariaLabel="版型"
                    value={prow.fit?.id ?? ''}
                    placeholder="版型"
                    disabled={p.busy || prow.phase !== 'ready'}
                    choices={fitOpts}
                    onChange={fid => { p.onClearRowError(prow.id); if (fid && s.selectPendingRowSpec(prow.id, 'fit', fid)) triggerRowFocus(prow.id); }}
                  />
                </div>
              );
            }}
            printRowLabelText="吊牌"
            {...(p.docNumber && p.canPrintLabels
              ? {
                  onPrintRowLabel: row => {
                    const meta = rowLabelMeta.get(row.key);
                    if (meta && !meta.disabledReason) {
                      p.onOpenRowLabel({ kind: 'row', title: meta.title, sessionScope: row.key, lines: meta.lines });
                    }
                  },
                  printRowDisabled: row => {
                    const meta = rowLabelMeta.get(row.key);
                    return meta ? meta.disabledReason : '请先保存修改后再打印吊牌';
                  },
                }
              : {})}
            onViewProduct={row => p.onToggleViewProduct({ rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName })}
            onDeleteRow={handleDeleteRow}
          />
        </div>
      </div>

      <UiModal
        visible={deleting !== null}
        title="删掉这组明细吗？"
        width={420}
        onCancel={() => setDeleting(null)}
        footer={
          <>
            <UiButton onClick={() => setDeleting(null)}>取消</UiButton>
            <UiButton
              type="primary"
              status="danger"
              disabled={p.busy}
              onClick={() => {
                if (deleting) {
                  p.onClearRowError(deleting.key);
                  if (deleting.isPending) s.removePendingRow(deleting.key);
                  else s.removeGroup(deleting.key);
                }
                setDeleting(null);
              }}
            >
              确认删除
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{deleting?.label}：只从这张单里删，不会删除商品资料。</p>
      </UiModal>

      <UiModal
        visible={mergePrompt !== null}
        title="合并到已有明细吗？"
        width={440}
        onCancel={() => setMergePrompt(null)}
        footer={
          <>
            <UiButton onClick={() => setMergePrompt(null)}>取消</UiButton>
            <UiButton
              type="primary"
              disabled={p.busy}
              onClick={() => {
                if (!mergePrompt) return;
                const snap = s.getSnapshot();
                if (snap.draft !== mergePrompt.expectedDraft || snap.matrixQuantities !== mergePrompt.expectedMatrix) {
                  setMergePrompt(null);
                  return;
                }
                const res = s.replaceCommittedRowSpec(
                  mergePrompt.rowKey,
                  mergePrompt.kind,
                  mergePrompt.nextId,
                  mergePrompt.skus,
                  mergePrompt.group,
                  true,
                );
                if (res.status === 'updated' && res.targetRowKey && viewProductRef.current?.rowKey === mergePrompt.rowKey) {
                  p.onToggleViewProduct({
                    rowKey: res.targetRowKey,
                    productId: mergePrompt.productId,
                    code: mergePrompt.productCode,
                    name: mergePrompt.productName,
                  });
                }
                setMergePrompt(null);
              }}
            >
              确认合并
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          {mergePrompt?.productCode} {mergePrompt?.productName} · {mergePrompt?.nextColorName} / {mergePrompt?.nextFitName}：
          原行 {mergePrompt?.movingQuantity ?? ''} 件将按尺码合并到本单已有的同款同色同版型明细中。
        </p>
      </UiModal>
    </>
  );
}

function TransferReadBodyV2(p: {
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

export function TransferDetailDrawerV2(p: {
  visible: boolean;
  mode: 'create' | 'view';
  documentId: string | null;
  session: V2TransferSession;
  principal: AuthenticationPrincipal;
  http: HttpQueryOptions;
  productReader: ProductReadOnlyReader;
  existingEdit: boolean;
  onClose: () => void;
  onOpenDocument: (id: string) => void;
  onListChanged: (resetFilters?: boolean) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const { session, principal, http, productReader, denied } = p;
  const { workspace, scope } = session;
  const onListChangedRef = useRef(p.onListChanged);
  const onOpenDocumentRef = useRef(p.onOpenDocument);
  const onCloseRef = useRef(p.onClose);
  onListChangedRef.current = p.onListChanged;
  onOpenDocumentRef.current = p.onOpenDocument;
  onCloseRef.current = p.onClose;
  const exportCtrlRef = useRef<AbortController | null>(null);
  const writeState = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
  const createState = useSyncExternalStore(session.create.subscribe, session.create.getSnapshot, session.create.getSnapshot);
  const isCreate = p.mode === 'create';
  const docId = p.documentId;

  const detailQuery = useMemo(
    () => new LatestQuery({ scope, execute: session.readViewedDetail, versionOf: detail => BigInt(detail.document.header.version) }),
    [scope, session.readViewedDetail, docId],
  );
  useEffect(() => () => detailQuery.dispose(), [detailQuery]);
  useEffect(() => () => {
    exportCtrlRef.current?.abort();
    exportCtrlRef.current = null;
    setScanController(prev => { prev?.dispose(); return null; });
    if (!workspace.hasUnresolvedWrite) workspace.discardEditor();
  }, [workspace]);
  const detailState = useSyncExternalStore(detailQuery.subscribe, detailQuery.getSnapshot, detailQuery.getSnapshot);

  const yintaiReader = useMemo(() => createProductFullPageHttpReader(http, ['barcodes']), [http]);
  const responsibleStaffCreate = session.newTransferResponsibleStaff;

  const [editing, setEditing] = useState(false);
  const [unsupportedEdit, setUnsupportedEdit] = useState(false);
  const [autoEditLoading, setAutoEditLoading] = useState(false);
  const [autoEditRetryEpoch, setAutoEditRetryEpoch] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<'APPROVE' | 'UNAPPROVE' | 'VOID' | null>(null);
  const [negativeStockModal, setNegativeStockModal] = useState<{
    readonly allowNegativeStock: boolean;
    readonly warehouseName: string;
    readonly transferId: string;
    readonly version: number;
    readonly wasCreate: boolean;
    readonly items: readonly {
      readonly skuId: string;
      readonly code: string;
      readonly name: string;
      readonly spec: string;
      readonly currentQuantity: string;
      readonly outQuantity: string;
      readonly afterQuantity: string;
    }[];
  } | null>(null);
  const [stockSnap, setStockSnap] = useState<{
    readonly warehouseId: string;
    readonly allowNegativeStock: boolean;
    readonly balances: Readonly<Record<string, string>>;
  } | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelModal, setLabelModal] = useState<LabelModalRequest | null>(null);
  const [recovery, setRecovery] = useState(true);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanController, setScanController] = useState<import('../../../components/document-scan-controller.ts').DocumentScanController | null>(null);
  const scanPendingRef = useRef(0);
  const [scanPendingCount, setScanPendingCount] = useState(0);
  const [viewProduct, setViewProduct] = useState<ViewedProductTarget | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [rowErrors, setRowErrors] = useState<Record<string, UiSizeMatrixRowError>>({});
  const [footerInfo, setFooterInfo] = useState<{ styles: number; totalQty: string | null; sizeGroupBlocked: boolean }>({ styles: 0, totalQty: '0', sizeGroupBlocked: false });
  const [editingToHallId, setEditingToHallId] = useState<string | null>(null);

  const autoEditVersion = useRef<number | null>(null);
  const autoChecked = useRef<string | null>(null);
  const approveAfterSavePending = useRef(false);
  const pendingApproveVersion = useRef<number | null>(null);
  const defaultRequest = useRef<AbortController | null>(null);

  const role = effectiveOperationalRole(principal) ?? principal.role;
  const rawDetailData = detailState.success?.data;
  const data = rawDetailData && docId && rawDetailData.document.header.id === docId ? rawDetailData : undefined;

  const stopScan = useCallback(() => {
    setScanController(prev => { prev?.dispose(); return null; });
    setScanOpen(false);
    scanPendingRef.current = 0;
    setScanPendingCount(0);
  }, []);

  useEffect(() => {
    if (!p.visible) return;
    stopScan();
    setViewProduct(null);
    setFieldErrors({});
    setRowErrors({});
    setNotice('');
    setConfirm(null);
    setNegativeStockModal(null);
    setStockSnap(null);
    setDiscardOpen(false);
    setHistoryOpen(false);
    setPrintOpen(false);
    setLabelModal(null);
    setEditing(false);
    setUnsupportedEdit(false);
    setAutoEditLoading(false);
    autoEditVersion.current = null;
    autoChecked.current = null;
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
  }, [p.visible, p.mode, p.documentId, stopScan]);

  const invalidDocId = useMemo(() => {
    if (isCreate || !docId) return false;
    try {
      entityId('transfer', docId);
      return false;
    } catch {
      return true;
    }
  }, [isCreate, docId]);

  const runDetail = useCallback(() => {
    if (!docId || isCreate || invalidDocId) return Promise.resolve();
    return detailQuery.run({ transferId: entityId('transfer', docId) });
  }, [docId, isCreate, invalidDocId, detailQuery]);

  useEffect(() => {
    if (!p.visible || isCreate || !docId || invalidDocId) return;
    void runDetail();
    return () => detailQuery.cancel();
  }, [p.visible, isCreate, docId, invalidDocId, runDetail, detailQuery]);

  useEffect(() => {
    if (!p.visible || !isCreate) return;
    session.proposal.reset(true);
    session.create.reset();
    if (!session.proposal.getSnapshot().draft.businessDate) {
      const today = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      session.proposal.setHeader({ businessDate: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}` });
    }
  }, [p.visible, isCreate, session.proposal, session.create]);

  useEffect(() => {
    if (detailState.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(detailState.error.kind)) {
      denied(detailState.error);
    }
  }, [detailState.error, denied]);

  const beginEditExisting = useCallback(async (detail: TransferDetailDto) => {
    setUnsupportedEdit(false);
    setNotice('');
    if (
      workspace.getSnapshot().editor?.phase === 'ready'
      && workspace.getSnapshot().editor?.transferId === detail.document.header.id
      && workspace.existingDocument?.getSnapshot().phase === 'ready'
    ) {
      setEditing(true);
      return;
    }
    setPreparing(true);
    setAutoEditLoading(true);
    try {
      if (!(await workspace.openExisting(detail.document.header.id))) {
        if (scope.active) setNotice('单据尚未读取完成，请重试。');
        return;
      }
      if (!scope.active) return;
      const current = workspace.getSnapshot().editor;
      if (current?.detail?.document.header.version !== detail.document.header.version) {
        workspace.discardEditor();
        onListChangedRef.current();
        await runDetail();
        setNotice('单据已更新，请核对最新内容。');
        return;
      }
      if (!current.draft || !current.input) {
        setUnsupportedEdit(true);
        setNotice('这张历史调拨单暂不支持直接修改。');
        return;
      }
      const full = workspace.prepareExistingDocument();
      await (full ? full.initialize() : Promise.resolve());
      if (!scope.active) return;
      const ready = full?.getSnapshot();
      if (ready?.phase !== 'ready' || !ready.proposal) {
        setEditing(false);
        setUnsupportedEdit(ready?.phase === 'unavailable');
        setNotice(ready?.notice ?? '编辑资料读取未完成，已保留原单据，请重试。');
        return;
      }
      setUnsupportedEdit(false);
      setEditing(true);
    } catch (err) {
      if (!scope.active) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else setNotice('编辑资料读取失败，已保留原单据，请重试。');
    } finally {
      if (scope.active) {
        setPreparing(false);
        setAutoEditLoading(false);
      }
    }
  }, [workspace, scope, runDetail, denied]);

  const hasUnresolvedWrite = workspace.hasUnresolvedWrite;
  useEffect(() => {
    if (!p.visible || isCreate || !data) return;
    const h = data.document.header;
    const editable = p.existingEdit && (session.ordinary || data.stockBasis === 'RUNTIME_LEDGER');
    if (editable && h.status === 'DRAFT' && ownsTransferDraft(data, principal) && !editing && !unsupportedEdit && !hasUnresolvedWrite && autoEditVersion.current !== h.version) {
      autoEditVersion.current = h.version;
      void beginEditExisting(data);
    }
  }, [p.visible, isCreate, data, p.existingEdit, session.ordinary, principal, editing, unsupportedEdit, hasUnresolvedWrite, autoEditRetryEpoch, beginEditExisting]);

  const busy = ['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(writeState.write.phase)
    || preparing
    || approving
    || createState.preparing
    || writeState.editor?.phase === 'loading'
    || workspace.existingDocument?.getSnapshot().preparing === true;
  const activeProposal = isCreate ? session.proposal : (editing ? (workspace.existingDocument?.getSnapshot().proposal ?? null) : null);
  const observedProposal = activeProposal ?? session.proposal;
  const activeProposalSnap = useSyncExternalStore(observedProposal.subscribe, observedProposal.getSnapshot, observedProposal.getSnapshot);
  const sizeGroupBlocked = Boolean(activeProposal && footerInfo.sizeGroupBlocked);

  // Live stock lookup for outbound warehouse + SKUs so detail rows show current stock bubbles before approval
  const stockLookupTarget = useMemo(() => {
    if (!p.visible) return null;
    if (activeProposal) {
      const whId = activeProposalSnap.draft.from?.id ?? null;
      if (!whId) return null;
      const skuSet = new Set<string>();
      for (const line of activeProposalSnap.draft.lines) {
        if (line.sku?.id) skuSet.add(line.sku.id);
      }
      for (const row of activeProposalSnap.pendingRows) {
        if (!row.color || !row.fit) continue;
        for (const [sizeId, rawQty] of Object.entries(row.sizeQuantities)) {
          if (!/^[1-9]\d*$/.test(rawQty.trim())) continue;
          const match = row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === sizeId);
          if (match) skuSet.add(match.id);
        }
      }
      const skuIds = [...skuSet].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    if (data && data.document.header.status === 'DRAFT') {
      const whId = data.document.header.fromWarehouseId;
      const skuIds = [...new Set(data.document.lines.map(l => l.skuId))].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    return null;
  }, [p.visible, activeProposal, activeProposalSnap.draft.from?.id, activeProposalSnap.draft.lines, activeProposalSnap.pendingRows, data]);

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

  const stockCellHints = useMemo(() => {
    if (activeProposal) {
      const whId = activeProposalSnap.draft.from?.id ?? null;
      if (!stockSnap || !whId || stockSnap.warehouseId !== whId) return undefined;
      const totalOutBySku = new Map<string, bigint>();
      const cellEntries: { readonly rowKey: string; readonly sizeId: string; readonly sizeName: string; readonly skuId: string }[] = [];
      for (const line of activeProposalSnap.draft.lines) {
        if (!line.sku?.id) continue;
        const raw = line.quantity.trim();
        if (!/^[1-9]\d*$/.test(raw)) continue;
        const qty = BigInt(raw);
        totalOutBySku.set(line.sku.id, (totalOutBySku.get(line.sku.id) ?? 0n) + qty);
        const ident = transferProposalLineIdentity(line);
        cellEntries.push({ rowKey: transferProposalRowKey(ident), sizeId: ident.sizeId, sizeName: ident.sizeName, skuId: line.sku.id });
      }
      for (const row of activeProposalSnap.pendingRows) {
        if (!row.color || !row.fit) continue;
        for (const [sizeId, raw] of Object.entries(row.sizeQuantities)) {
          if (!/^[1-9]\d*$/.test(raw.trim())) continue;
          const match = row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === sizeId);
          if (!match) continue;
          const qty = BigInt(raw.trim());
          totalOutBySku.set(match.id, (totalOutBySku.get(match.id) ?? 0n) + qty);
          cellEntries.push({ rowKey: row.id, sizeId, sizeName: match.sizeName, skuId: match.id });
        }
      }
      const result: Record<string, Record<string, UiSizeMatrixCellHint>> = {};
      for (const entry of cellEntries) {
        const out = totalOutBySku.get(entry.skuId) ?? 0n;
        const curStr = stockSnap.balances[entry.skuId];
        if (curStr === undefined || out <= 0n) continue;
        const after = BigInt(curStr) - out;
        if (after < 0n) {
          (result[entry.rowKey] ??= {})[entry.sizeId] = {
            text: `当前库存 ${curStr} 件`,
            tone: stockSnap.allowNegativeStock ? 'warning' : 'danger',
            title: `${entry.sizeName} 当前库存 ${curStr} 件，审核后预计 ${after.toString()} 件`,
          };
        }
      }
      return Object.keys(result).length > 0 ? result : undefined;
    }
    if (data && data.document.header.status === 'DRAFT' && stockSnap && stockSnap.warehouseId === data.document.header.fromWarehouseId) {
      const totalOutBySku = new Map<string, bigint>();
      for (const line of data.document.lines) {
        const qty = BigInt(line.quantity);
        if (qty > 0n) totalOutBySku.set(line.skuId, (totalOutBySku.get(line.skuId) ?? 0n) + qty);
      }
      const result: Record<string, Record<string, UiSizeMatrixCellHint>> = {};
      const sections = transferMatrix(data);
      for (const sec of sections) {
        for (const row of sec.rows) {
          for (const member of sec.group.members) {
            const sku = row.skus.get(member.sizeId);
            if (!sku) continue;
            const out = totalOutBySku.get(sku.skuId) ?? 0n;
            const curStr = stockSnap.balances[sku.skuId];
            if (curStr === undefined || out <= 0n) continue;
            const after = BigInt(curStr) - out;
            if (after < 0n) {
              (result[row.key] ??= {})[member.sizeId] = {
                text: `当前库存 ${curStr} 件`,
                tone: stockSnap.allowNegativeStock ? 'warning' : 'danger',
                title: `${member.name} 当前库存 ${curStr} 件，审核后预计 ${after.toString()} 件`,
              };
            }
          }
        }
      }
      return Object.keys(result).length > 0 ? result : undefined;
    }
    return undefined;
  }, [activeProposal, activeProposalSnap.draft.from?.id, activeProposalSnap.draft.lines, activeProposalSnap.pendingRows, data, stockSnap]);

  const finishCreatedToView = useCallback((transferId: string) => {
    stopScan();
    workspace.discardEditor();
    session.proposal.reset(true);
    session.create.reset();
    onListChangedRef.current(true);
    onOpenDocumentRef.current(transferId);
  }, [stopScan, workspace, session.proposal, session.create]);

  const refreshCommitted = useCallback(async (suppressAutoEdit = false): Promise<boolean> => {
    if (!docId) return false;
    const write = workspace.getSnapshot().write;
    const isActive = () => workspace.matchesIdentity(scope) && detailQuery.getSnapshot().phase !== 'disposed';
    if (!isActive() || write.phase !== 'committed' || write.result?.transferId !== docId || workspace.getSnapshot().editor?.phase === 'loading') {
      return false;
    }
    const ok = await workspace.readCommittedDetail(scope, docId, session.readViewedDetail);
    if (ok && isActive() && workspace.getSnapshot().write === write) {
      const current = workspace.getSnapshot().editor?.current;
      const shown = detailQuery.getSnapshot().success?.data;
      if (current?.document.header.id === docId && (!shown || current.document.header.version >= shown.document.header.version) && workspace.adoptCurrent() && isActive()) {
        if (suppressAutoEdit) autoEditVersion.current = current.document.header.version;
        detailQuery.acceptAuthoritative({ transferId: entityId('transfer', docId) }, current);
        setEditing(false);
        onListChangedRef.current();
        return true;
      }
    }
    if (isActive() && workspace.getSnapshot().write === write) {
      setNotice('已保存成功，请点「刷新单据」查看最新内容。');
    }
    return false;
  }, [docId, workspace, scope, session.readViewedDetail, detailQuery]);

  const submitDisplayedAction = useCallback(async (
    shown: TransferDetailDto,
    action: 'APPROVE' | 'UNAPPROVE' | 'VOID',
    options?: { readonly confirmNegativeStock?: true },
  ): Promise<'committed' | 'changed' | 'failed'> => {
    if ((!session.ordinary && shown.stockBasis !== 'RUNTIME_LEDGER') || !scope.active) return 'failed';
    if (!(await workspace.openExisting(shown.document.header.id))) return 'failed';
    const current = workspace.getSnapshot().editor?.detail?.document.header;
    const expected = shown.document.header;
    if (!current || current.id !== expected.id || current.version !== expected.version || current.status !== expected.status) {
      workspace.discardEditor();
      return 'changed';
    }
    await workspace.submit(action, options);
    return workspace.getSnapshot().write.phase === 'committed' ? 'committed' : 'failed';
  }, [session.ordinary, scope.active, workspace]);

  const tryHandleNegativeStockError = useCallback((
    err: unknown,
    target: { readonly transferId: string; readonly version: number; readonly wasCreate: boolean },
    detailForLabels: TransferDetailDto | null,
  ): boolean => {
    if (!(err instanceof TransferCommandError)) return false;
    if (err.code !== 'INSUFFICIENT_STOCK' && err.code !== 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') return false;
    const diag = err.negativeStock;
    const allowNegativeStock = diag ? diag.allowNegativeStock : err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED';
    const infoBySku = new Map<string, { readonly code: string; readonly name: string; readonly spec: string }>();
    const detailRef = detailForLabels ?? workspace.getSnapshot().editor?.detail ?? null;
    const lines = detailRef?.document.lines ?? [];
    for (const line of lines) {
      infoBySku.set(line.skuId, {
        code: line.snapshot.productCode ?? '',
        name: line.snapshot.productName ?? '',
        spec: [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · '),
      });
    }
    const shortages = diag?.shortages ?? [];
    if (shortages.length > 0) {
      const whId = shortages[0]!.warehouseId;
      setStockSnap(prev => {
        const nextBalances: Record<string, string> = prev && prev.warehouseId === whId ? { ...prev.balances } : {};
        for (const s of shortages) nextBalances[s.skuId] = s.currentQuantity;
        return { warehouseId: whId, allowNegativeStock, balances: nextBalances };
      });
    }
    const warehouseName = detailRef?.references.fromWarehouseName ?? activeProposal?.getSnapshot().draft.from?.name ?? '当前调出仓';
    setNegativeStockModal({
      allowNegativeStock,
      warehouseName,
      transferId: target.transferId,
      version: target.version,
      wasCreate: target.wasCreate,
      items: shortages.map(s => {
        const info = infoBySku.get(s.skuId);
        return {
          skuId: s.skuId,
          code: info?.code || s.skuId,
          name: info?.name ?? '',
          spec: info?.spec ?? '',
          currentQuantity: s.currentQuantity,
          outQuantity: s.deltaQuantity.startsWith('-') ? s.deltaQuantity.slice(1) : s.deltaQuantity,
          afterQuantity: s.afterQuantity,
        };
      }),
    });
    return true;
  }, [workspace]);

  const continueSavedApprove = useCallback(async (savedVersion: number, confirmNegativeStock = false) => {
    if (!docId) return;
    pendingApproveVersion.current = savedVersion;
    const refreshedOk = await refreshCommitted(true);
    if (!refreshedOk || !scope.active) return;
    pendingApproveVersion.current = null;
    const refreshed = detailQuery.getSnapshot().success?.data;
    if (!refreshed) return;
    if (refreshed.document.header.version !== savedVersion || refreshed.document.header.status !== 'DRAFT') {
      autoEditVersion.current = null;
      setAutoEditRetryEpoch(n => n + 1);
      setNotice('单据已保存，但期间已被其他人修改，请核对最新内容后再审核。');
      return;
    }
    const result = await submitDisplayedAction(refreshed, 'APPROVE', confirmNegativeStock ? { confirmNegativeStock: true } : undefined);
    if (!scope.active) return;
    if (result === 'committed') {
      await refreshCommitted();
    } else if (result === 'changed') {
      autoEditVersion.current = null;
      setAutoEditRetryEpoch(n => n + 1);
      onListChangedRef.current();
      await runDetail();
      setNotice('单据已更新，请核对最新内容后再操作。');
    } else {
      const writeErr = workspace.getSnapshot().write.error;
      if (!['submitting', 'checking', 'replaying', 'uncertain'].includes(workspace.getSnapshot().write.phase)) {
        autoEditVersion.current = null;
        setAutoEditRetryEpoch(n => n + 1);
      }
      if (tryHandleNegativeStockError(writeErr, { transferId: refreshed.document.header.id, version: refreshed.document.header.version, wasCreate: false }, refreshed)) {
        return;
      }
      setNotice(workspace.getSnapshot().notice ?? '单据已保存，但审核尚未完成，请核对后重试。');
    }
  }, [docId, refreshCommitted, scope.active, detailQuery, submitDisplayedAction, runDetail, workspace, tryHandleNegativeStockError]);

  const approveNewlyCreated = useCallback(async (transferId: string, version: number, confirmNegativeStock = false) => {
    setApproving(true);
    try {
      workspace.discardEditor();
      const opened = await workspace.openExisting(transferId);
      if (!scope.active) return;
      const reopenedDetail = workspace.getSnapshot().editor?.detail ?? null;
      const reopened = reopenedDetail?.document.header;
      if (opened && reopened && reopened.version === version && reopened.status === 'DRAFT') {
        await workspace.submit('APPROVE', confirmNegativeStock ? { confirmNegativeStock: true } : undefined);
        if (!scope.active) return;
        const after = workspace.getSnapshot().write;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(after.phase)) return;
        if (after.phase === 'rejected' && tryHandleNegativeStockError(after.error, { transferId, version, wasCreate: true }, reopenedDetail)) {
          return;
        }
      }
      if (scope.active) finishCreatedToView(transferId);
    } finally {
      if (scope.active) setApproving(false);
    }
  }, [workspace, scope.active, finishCreatedToView, tryHandleNegativeStockError]);

  const handleConfirmNegativeStockApprove = async () => {
    const target = negativeStockModal;
    if (!target || !target.allowNegativeStock) return;
    setNegativeStockModal(null);
    if (target.wasCreate) {
      await approveNewlyCreated(target.transferId, target.version, true);
      return;
    }
    setPreparing(true);
    try {
      const currentData = detailQuery.getSnapshot().success?.data;
      if (currentData && currentData.document.header.id === target.transferId && currentData.document.header.version === target.version) {
        const result = await submitDisplayedAction(currentData, 'APPROVE', { confirmNegativeStock: true });
        if (!scope.active) return;
        if (result === 'committed') {
          await refreshCommitted();
        } else if (result === 'changed') {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
          onListChangedRef.current();
          await runDetail();
          setNotice('单据已更新，请核对最新内容后再操作。');
        } else {
          const failWrite = workspace.getSnapshot().write;
          if (!['submitting', 'checking', 'replaying', 'uncertain'].includes(failWrite.phase)) {
            autoEditVersion.current = null;
            setAutoEditRetryEpoch(n => n + 1);
          }
          if (!tryHandleNegativeStockError(failWrite.error, target, currentData)) {
            setNotice(workspace.getSnapshot().notice ?? '负库存审核未能完成，请重试。');
          }
        }
      } else {
        await continueSavedApprove(target.version, true);
      }
    } finally {
      if (scope.active) setPreparing(false);
    }
  };

  const recover = useCallback(async (work: Promise<boolean>) => {
    await work;
    if (!scope.active) return;
    const after = workspace.getSnapshot().write;
    if (after.phase === 'rejected') {
      approveAfterSavePending.current = false;
      return;
    }
    if (after.phase === 'committed' && after.result) {
      setRecovery(false);
      if (isCreate) {
        if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
          approveAfterSavePending.current = false;
          await approveNewlyCreated(after.result.transferId, after.result.version);
        } else {
          approveAfterSavePending.current = false;
          finishCreatedToView(after.result.transferId);
        }
      } else if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
        approveAfterSavePending.current = false;
        setPreparing(true);
        try {
          await continueSavedApprove(after.result.version);
        } finally {
          if (scope.active) setPreparing(false);
        }
      } else {
        approveAfterSavePending.current = false;
        await refreshCommitted();
      }
    }
  }, [scope, workspace, isCreate, approveNewlyCreated, finishCreatedToView, continueSavedApprove, refreshCommitted]);

  const recoverRef = useRef(recover);
  recoverRef.current = recover;
  useEffect(() => {
    const key = writeState.write.command?.requestKey ?? null;
    if (writeState.write.phase !== 'uncertain' || !key) {
      if (writeState.write.phase === 'idle' || writeState.write.phase === 'committed') autoChecked.current = null;
      if (writeState.write.phase === 'rejected') approveAfterSavePending.current = false;
      return;
    }
    if (autoChecked.current !== key) {
      autoChecked.current = key;
      setRecovery(true);
      void recoverRef.current(workspace.checkReceipt());
    }
  }, [writeState.write.phase, writeState.write.command?.requestKey, workspace]);

  const validateActiveProposal = (): boolean => {
    if (!activeProposal) return true;
    const snap = activeProposal.getSnapshot();
    const fErr: FieldErrors = {};
    const rErr: Record<string, UiSizeMatrixRowError> = {};
    if (!snap.draft.from) fErr.from = '请选择出库仓';
    if (!snap.draft.to) fErr.to = '请选择入库仓';
    if (snap.draft.from && snap.draft.to && snap.draft.from.id === snap.draft.to.id) fErr.to = '入库仓不能与出库仓相同';
    const canEditResponsible = Boolean(isCreate ? responsibleStaffCreate : workspace.responsibleStaff);
    const chosenResponsible = snap.draft.responsible === undefined ? (data?.document.header.responsibleStaffId ?? null) : snap.draft.responsible;
    if (canEditResponsible && !chosenResponsible) fErr.responsible = '请选择负责人';

    for (const row of snap.pendingRows) {
      if (!row.product.sizeGroupId) {
        setNotice(`商品「${row.product.code} ${row.product.name}」未配置尺码组，请先在上方提示条点击删除后再保存。`);
        return false;
      }
      const err: UiSizeMatrixRowError = {};
      if (!row.color) err.color = '请选择颜色';
      if (!row.fit) err.fit = '请选择版型';
      const hasPositiveQty = Object.values(row.sizeQuantities).some(v => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v.trim()));
      if (!hasPositiveQty) err.qty = '请填写数量';
      if (Object.keys(err).length > 0) rErr[row.id] = err;
    }

    setFieldErrors(fErr);
    setRowErrors(rErr);
    if (Object.keys(fErr).length > 0 || Object.keys(rErr).length > 0) return false;
    if (snap.draft.lines.length === 0 && snap.pendingRows.length === 0) {
      setNotice('请至少添加一款调拨商品并填写数量。');
      return false;
    }
    return true;
  };

  const handleSaveCreate = async (andApprove: boolean) => {
    const effectiveApprove = andApprove && canApprove;
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再操作。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateActiveProposal()) return;
    stopScan();
    setNotice('');
    approveAfterSavePending.current = effectiveApprove;
    if (effectiveApprove) setApproving(true);
    try {
      await session.create.save();
      const current = workspace.getSnapshot().write;
      if (['submitting', 'checking', 'replaying', 'uncertain'].includes(current.phase)) return;
      if (current.phase !== 'committed' || !current.result) { approveAfterSavePending.current = false; return; }
      if (!approveAfterSavePending.current) {
        finishCreatedToView(current.result.transferId);
        return;
      }
      approveAfterSavePending.current = false;
      await approveNewlyCreated(current.result.transferId, current.result.version);
    } catch {
      approveAfterSavePending.current = false;
      if (scope.active) setNotice('保存尚未完成，已填内容已保留。');
    } finally {
      if (scope.active) setApproving(false);
    }
  };

  const handleSaveExisting = async () => {
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再保存。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateActiveProposal()) return;
    stopScan();
    setNotice('');
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
    await workspace.submit('SAVE');
    if (workspace.getSnapshot().write.phase === 'committed') await refreshCommitted();
  };

  useEffect(() => {
    setEditingToHallId(null);
  }, [isCreate, docId]);

  const handleStatusConfirm = async () => {
    const action = confirm;
    setConfirm(null);
    if (!action || !data) return;
    if (action === 'APPROVE' && !canApprove) return;
    if (action === 'UNAPPROVE' && !canUnapprove) return;
    if (editing && (action === 'APPROVE' || action === 'VOID') && scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再操作。');
      return;
    }
    if (action === 'APPROVE' && sizeGroupBlocked) {
      setNotice('商品尺码组尚未读取完成，请重试加载后再审核。');
      return;
    }
    setNotice('');
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
    setPreparing(true);
    try {
      if (editing && action === 'APPROVE' && workspace.hasDirtyDraft) {
        if (!validateActiveProposal()) return;
        stopScan();
        approveAfterSavePending.current = true;
        await workspace.submit('SAVE');
        const saveWrite = workspace.getSnapshot().write;
        if (!scope.active) return;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(saveWrite.phase)) return;
        if (saveWrite.phase !== 'committed' || !saveWrite.result) { approveAfterSavePending.current = false; return; }
        if (approveAfterSavePending.current) {
          approveAfterSavePending.current = false;
          await continueSavedApprove(saveWrite.result.version);
        }
        return;
      }
      const wasEditing = editing;
      if (editing && (action === 'VOID' || action === 'APPROVE')) {
        stopScan();
        workspace.discardEditor();
        setEditing(false);
      }
      const result = await submitDisplayedAction(data, action);
      if (!scope.active) return;
      if (result === 'committed') await refreshCommitted();
      else if (result === 'changed') {
        if (wasEditing) {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        p.onListChanged();
        await runDetail();
        setNotice('单据已更新，请核对最新内容后再操作。');
      } else {
        const failWrite = workspace.getSnapshot().write;
        if ((wasEditing || action === 'APPROVE') && !['submitting', 'checking', 'replaying', 'uncertain'].includes(failWrite.phase)) {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        if (action === 'APPROVE' && tryHandleNegativeStockError(failWrite.error, { transferId: data.document.header.id, version: data.document.header.version, wasCreate: false }, data)) {
          return;
        }
        setNotice(workspace.getSnapshot().notice ?? '状态操作尚未完成，请检查后重试。');
      }
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else if (scope.active) {
        if (editing || action === 'APPROVE') {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        setNotice('状态操作尚未完成，请检查后重试。');
      }
    } finally {
      if (scope.active) setPreparing(false);
    }
  };

  const handleExportSingleYintai = async () => {
    if (!data || exporting || !scope.active) return;
    const h = data.document.header;
    if (h.status === 'VOID') return;
    exportCtrlRef.current?.abort();
    const ctrl = new AbortController();
    exportCtrlRef.current = ctrl;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setExporting(true);
    setNotice('');
    try {
      const readOne = () => session.readViewedDetail({
        parameters: { transferId: entityId('transfer', h.id) },
        signal,
        identity: scope.identity,
        routeInstanceId: scope.routeInstanceId,
        entityId: h.id,
      });
      const verify = (d: TransferDetailDto) => {
        try { assertTransferDetailsUnchanged([{ documentId: h.id, version: h.version, number: h.number }], [d]); }
        catch (stale) { onListChangedRef.current(); void runDetail(); throw stale; }
      };
      const latest = await readOne();
      if (signal.aborted) return;
      verify(latest);
      const workbook = await createTransferYintaiWorkbook([latest], scope, yintaiReader, signal);
      if (signal.aborted) return;
      verify(await readOne());
      if (signal.aborted) return;
      triggerXlsxDownload(workbook.bytes, workbook.filename);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else if (scope.active) setNotice(err instanceof Error ? err.message : '银泰模版导出失败，请重试。');
    } finally {
      if (exportCtrlRef.current === ctrl) exportCtrlRef.current = null;
      if (scope.active && !ctrl.signal.aborted) setExporting(false);
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再关闭窗口。');
      return;
    }
    if (isCreate ? !canLeaveV2Transfer(session) : (editing && workspace.hasDirtyDraft)) {
      setDiscardOpen(true);
      return;
    }
    exportCtrlRef.current?.abort();
    stopScan();
    if (!workspace.discardEditor()) return;
    if (isCreate) {
      session.proposal.reset(true);
      session.create.reset();
    }
    onCloseRef.current();
  };

  const confirmDiscard = () => {
    if (busy) return;
    exportCtrlRef.current?.abort();
    stopScan();
    if (isCreate) {
      if (!session.create.getSnapshot().preparing && !workspace.hasUnresolvedWrite && workspace.discardEditor() && session.proposal.reset(true) && session.create.reset()) {
        setDiscardOpen(false);
        setEditing(false);
        onCloseRef.current();
      }
      return;
    }
    if (!workspace.discardEditor()) return;
    setDiscardOpen(false);
    setEditing(false);
    onCloseRef.current();
  };

  const toggleScan = () => {
    if (scanOpen) {
      if (scanPendingRef.current > 0) {
        setNotice('还有扫码未处理，请等待核对完成后再收起扫码录入。');
        return;
      }
      stopScan();
      return;
    }
    setViewProduct(null);
    if (activeProposal) {
      const ctrl = activeProposal.createScanner();
      setScanController(prev => { prev?.dispose(); return ctrl; });
    }
    setScanOpen(true);
  };

  const toggleViewProduct = (target: ViewedProductTarget) => {
    if (viewProduct?.rowKey === target.rowKey) {
      setViewProduct(null);
      return;
    }
    if (scanOpen && scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再查看商品资料。');
      return;
    }
    stopScan();
    setViewProduct(target);
  };

  const h = data?.document.header;
  const isHistoryDoc = !isCreate && !!data && !session.ordinary && data.stockBasis !== 'RUNTIME_LEDGER';
  const editable = !isCreate && !!data && p.existingEdit && (session.ordinary || data.stockBasis === 'RUNTIME_LEDGER');
  const canEditDraft = editable && !!data && ownsTransferDraft(data, principal);
  const effectiveToHallId = (isCreate || editing) ? editingToHallId : (data?.references.toHallId ?? null);
  const canApprove = canApproveTransfer(principal, effectiveToHallId);
  const canUnapprove = canUnapproveTransfer(principal);
  const canPrintLabels = role === 'ADMIN' || role === 'WAREHOUSE';
  const autoEditPending = Boolean(
    !isCreate
    && data
    && canEditDraft
    && data.document.header.status === 'DRAFT'
    && !editing
    && !unsupportedEdit
    && !hasUnresolvedWrite
    && (autoEditLoading || autoEditVersion.current !== data.document.header.version),
  );
  const splitActive = Boolean(viewProduct || scanOpen);
  const existingDirty = Boolean(editing && workspace.hasDirtyDraft);
  const canOutput = !isCreate && !busy && !autoEditPending && !!data && detailState.phase === 'success' && scope.active && !existingDirty;

  const docLabelLines: V2LabelLineInput[] = useMemo(() => {
    if (!data || data.document.header.status === 'VOID') return [];
    return data.document.lines.map(ln => ({
      skuId: ln.skuId,
      productCode: ln.snapshot.productCode ?? '',
      productName: ln.snapshot.productName ?? '',
      colorName: ln.snapshot.colorName ?? '',
      fitName: ln.snapshot.fitName ?? '',
      sizeName: ln.snapshot.sizeName ?? '',
      quantity: ln.quantity,
    }));
  }, [data]);

  const openWholeDocLabels = () => {
    if (!canPrintLabels || !h || !canOutput || docLabelLines.length === 0) return;
    setLabelModal({ kind: 'whole', title: `${h.number} · 整单打印吊牌`, lines: docLabelLines });
  };

  const drawerTitle = (
    <div className="td-head-left">
      <span className="td-doc-no">{isCreate ? '新增调拨单' : (h?.number ?? '调拨单详情')}</span>
      <UiDocumentStatus status={isCreate ? 'DRAFT' : (h?.status ?? 'DRAFT')} />
      {existingDirty ? (
        <span className="td-save-state is-dirty">· 有未保存修改</span>
      ) : !isCreate && h?.status === 'APPROVED' && !splitActive && canUnapprove ? (
        <span className="td-save-state">修改前请先弃审</span>
      ) : !isCreate && isHistoryDoc && !splitActive ? (
        <span className="td-save-state">历史归档单据</span>
      ) : null}
    </div>
  );

  const collapseOutputIntoMore = Boolean(!isCreate && h && splitActive && h.status !== 'VOID');
  const moreMenuItems = [
    ...(collapseOutputIntoMore
      ? [
          { key: 'export', label: '导出银泰模版', disabled: !canOutput || exporting },
          ...(canPrintLabels ? [{ key: 'labels', label: '打印吊牌', disabled: !canOutput || docLabelLines.length === 0 }] : []),
        ]
      : []),
    ...(!isCreate && session.reader.readHistory ? [{ key: 'history', label: '操作历史', dividerBefore: collapseOutputIntoMore }] : []),
    ...(!isCreate && h?.status === 'DRAFT' && canEditDraft ? [{ key: 'void', label: '作废调拨单', danger: true, dividerBefore: true }] : []),
  ];

  const hasRightPrimaryAction = isCreate
    || editing
    || (editable && h?.status === 'DRAFT' && ((canEditDraft && !unsupportedEdit) || canApprove))
    || (editable && h?.status === 'APPROVED' && canUnapprove);
  const outputDisabledTitle = existingDirty ? '请先保存当前修改后再导出或打印' : undefined;

  const drawerExtra = isCreate ? (
    <div className="td-head-actions">
      <UiScanToggleButton
        mode="edit"
        open={scanOpen}
        disabled={busy || !activeProposal?.canScan}
        onClick={toggleScan}
      />
      <span className="td-head-sep" aria-hidden="true" />
      <UiButton
        type={canApprove ? 'secondary' : 'primary'}
        disabled={busy || scanPendingCount > 0 || sizeGroupBlocked}
        onClick={() => void handleSaveCreate(false)}
      >
        {busy && !approving ? '保存中…' : '保存'}
      </UiButton>
      {canApprove ? (
        <UiButton type="primary" disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => void handleSaveCreate(true)}>
          {approving ? '保存并审核中…' : '保存并审核'}
        </UiButton>
      ) : null}
    </div>
  ) : h && !autoEditPending ? (
    <div className="td-head-actions">
      <UiButton disabled={!canOutput} title={outputDisabledTitle} onClick={() => setPrintOpen(true)}>
        打印
      </UiButton>
      {!splitActive && h.status !== 'VOID' ? (
        <>
          <UiButton disabled={!canOutput || exporting} loading={exporting} title={outputDisabledTitle} onClick={() => void handleExportSingleYintai()}>
            导出银泰模版
          </UiButton>
          {canPrintLabels ? (
            <UiButton disabled={!canOutput || docLabelLines.length === 0} title={outputDisabledTitle} onClick={openWholeDocLabels}>
              打印吊牌
            </UiButton>
          ) : null}
        </>
      ) : null}
      {!editing ? (
        <UiScanToggleButton mode="readonly" open={scanOpen} onClick={toggleScan} />
      ) : null}
      {moreMenuItems.length > 0 ? (
        <UiActionMenu
          label="更多"
          buttonType="secondary"
          items={moreMenuItems}
          disabled={busy}
          onSelect={key => {
            if (key === 'export') void handleExportSingleYintai();
            else if (key === 'labels') openWholeDocLabels();
            else if (key === 'history') setHistoryOpen(true);
            else if (key === 'void') setConfirm('VOID');
          }}
        />
      ) : null}
      {hasRightPrimaryAction ? <span className="td-head-sep" aria-hidden="true" /> : null}
      {editing ? (
        <>
          <UiScanToggleButton
            mode="edit"
            open={scanOpen}
            disabled={busy || !activeProposal?.canScan}
            onClick={toggleScan}
          />
          <UiButton
            type={canApprove ? 'secondary' : 'primary'}
            disabled={busy || !existingDirty || scanPendingCount > 0 || sizeGroupBlocked}
            title={!existingDirty ? '暂无未保存修改' : undefined}
            onClick={() => void handleSaveExisting()}
          >
            {busy && !preparing ? '保存中…' : '保存'}
          </UiButton>
          {canApprove ? (
            <UiButton type="primary" disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => setConfirm('APPROVE')}>
              {preparing ? '处理中…' : existingDirty ? '保存并审核' : '审核'}
            </UiButton>
          ) : null}
        </>
      ) : editable && h.status === 'DRAFT' && (canEditDraft || canApprove) ? (
        <>
          {canEditDraft && !unsupportedEdit ? (
            <UiButton disabled={busy} onClick={() => { if (data) void beginEditExisting(data); }}>重试编辑</UiButton>
          ) : null}
          {canApprove ? (
            <UiButton type="primary" disabled={busy} onClick={() => setConfirm('APPROVE')}>审核</UiButton>
          ) : null}
        </>
      ) : editable && h.status === 'APPROVED' && canUnapprove ? (
        <UiButton disabled={busy} onClick={() => setConfirm('UNAPPROVE')}>弃审</UiButton>
      ) : null}
    </div>
  ) : null;

  const readOnlyTotals = useMemo<{ styles: number; totalQty: string | null }>(() => {
    if (!data) return { styles: 0, totalQty: '0' };
    const sections = transferMatrix(data);
    const styles = new Set(sections.flatMap(sec => sec.rows.map(r => r.current.productId))).size;
    const totalQty = sumRawQuantitiesV2(data.document.lines.map(l => l.quantity));
    return { styles, totalQty };
  }, [data]);

  const sidePanelNode: ReactNode = viewProduct ? (
    <ProductArchiveSidePanelV2
      key={viewProduct.productId}
      target={viewProduct}
      productReader={productReader}
      scope={scope}
      denied={denied}
      onClose={() => setViewProduct(null)}
    />
  ) : scanOpen ? (
    activeProposal && scanController ? (
      <TransferScanEditablePaneV2
        controller={scanController}
        session={activeProposal}
        {...(h?.number ? { number: h.number } : {})}
        busy={busy}
        onClose={stopScan}
        onPendingChange={count => { scanPendingRef.current = count; setScanPendingCount(count); }}
      />
    ) : data ? (
      <TransferScanReadOnlyPaneV2 detail={data} onClose={stopScan} />
    ) : null
  ) : undefined;

  const drawerFooter = (
    <div className="td-footer">
      <div className="td-footer-left">
        <strong className="td-footer-total">
          共 {activeProposal ? footerInfo.styles : readOnlyTotals.styles} 款 · 合计 {(activeProposal ? footerInfo.totalQty : readOnlyTotals.totalQty) ?? '—'} 件
        </strong>
        {!activeProposal && data ? <TransferDetailCategoryFooter summary={data.categorySummary} /> : null}
      </div>
      {autoEditPending ? (
        <div className="td-footer-right">
          <span className="td-kbd-hint">正在准备编辑…</span>
        </div>
      ) : null}
    </div>
  );

  const confirmMeta = confirm === 'APPROVE'
    ? {
        title: existingDirty ? '保存并审核调拨单' : '确认审核调拨单',
        body: existingDirty
          ? `将先保存「${h?.number}」的最新修改，随后立即扣减出库仓库存并增加入库仓库存，确认继续吗？`
          : `审核后「${h?.number}」将立即扣减出库仓库存、增加入库仓库存，确认继续吗？`,
        confirmText: existingDirty ? '保存并审核' : '确认审核',
        danger: false,
      }
    : confirm === 'UNAPPROVE'
      ? { title: '确认弃审调拨单', body: `弃审后「${h?.number}」将回滚双方库存变动并回到未审核状态，确认继续吗？`, confirmText: '确认弃审', danger: false }
      : confirm === 'VOID'
        ? { title: '确认作废调拨单', body: `作废后「${h?.number}」不可恢复，也不可再修改或审核，确认继续吗？`, confirmText: '确认作废', danger: true }
        : null;

  return (
    <>
      <UiDrawer
        visible={p.visible}
        title={drawerTitle}
        extra={drawerExtra}
        footer={drawerFooter}
        closeLabel="返回列表"
        sidePanel={sidePanelNode}
        sidePanelWidth={viewProduct ? 380 : 580}
        maskClosable={!activeProposal}
        escToExit={!splitActive}
        bodyClassName="td-drawer-body"
        onClose={requestClose}
      >
        <div className="td-alerts">
          {(() => {
            const prepNotice = isCreate ? createState.notice : (workspace.existingDocument?.getSnapshot().notice ?? null);
            const displayNotice = negativeStockModal ? null : (notice || prepNotice || writeState.notice);
            return displayNotice ? (
              <UiAlertBar tone="info" label="提示" onClose={() => setNotice('')}>
                {displayNotice}
              </UiAlertBar>
            ) : null;
          })()}

          {['submitting', 'checking', 'replaying'].includes(writeState.write.phase) ? (
            <UiAlertBar tone="info" label="提交中" actions={<UiButton onClick={() => workspace.cancelWaiting()}>取消等待</UiButton>}>
              正在处理请求，请稍候…
            </UiAlertBar>
          ) : null}

          {writeState.write.phase === 'uncertain' && !recovery ? (
            <UiAlertBar tone="warning" label="待确认" actions={<UiButton type="primary" onClick={() => setRecovery(true)}>查看保存进度</UiButton>}>
              {writeState.notice ?? '刚才网络波动，暂不确定是否已存好。可点右侧按钮查一下结果。'}
            </UiAlertBar>
          ) : null}

          {!isCreate && docId && writeState.write.phase === 'committed' && writeState.write.result?.transferId === docId && writeState.editor?.phase !== 'loading' ? (
            <UiAlertBar
              tone="warning"
              label="待同步"
              actions={
                <UiButton
                  type="primary"
                  onClick={() => {
                    const v = pendingApproveVersion.current;
                    if (v !== null) {
                      setPreparing(true);
                      void continueSavedApprove(v).finally(() => { if (scope.active) setPreparing(false); });
                    } else {
                      void refreshCommitted();
                    }
                  }}
                >
                  刷新单据
                </UiButton>
              }
            >
              {notice || '已保存成功，请点「刷新单据」查看最新内容。'}
            </UiAlertBar>
          ) : null}

          {isCreate && writeState.write.phase === 'committed' && writeState.write.result ? (
            <UiAlertBar
              tone="success"
              label="已保存"
              actions={<UiButton type="primary" onClick={() => finishCreatedToView(writeState.write.result!.transferId)}>查看已保存单据</UiButton>}
            >
              单据已保存成功。
            </UiAlertBar>
          ) : null}
        </div>

        {activeProposal ? (
          <TransferProposalBodyV2
            proposal={activeProposal}
            session={session}
            principal={principal}
            productReader={productReader}
            denied={denied}
            busy={busy}
            {...(h?.number ? { docNumber: h.number } : {})}
            {...(h?.responsibleStaffId ? { retainedResponsible: { id: h.responsibleStaffId, name: data?.references.responsibleName ?? '—' } } : {})}
            {...(h ? { retainedToWarehouse: { id: h.toWarehouseId, hallId: data?.references.toHallId ?? null } } : {})}
            onToHallResolved={setEditingToHallId}
            {...((isCreate ? responsibleStaffCreate : workspace.responsibleStaff) ? { responsibleStaff: (isCreate ? responsibleStaffCreate : workspace.responsibleStaff)! } : {})}
            {...(isCreate ? { onResponsibleIntent: () => { session.proposal.touchResponsibleStaff(); defaultRequest.current?.abort(); } } : {})}
            fieldErrors={fieldErrors}
            rowErrors={rowErrors}
            onClearFieldError={k => setFieldErrors(prev => { const next = { ...prev }; delete next[k]; return next; })}
            onClearRowError={rk => setRowErrors(prev => { const next = { ...prev }; delete next[rk]; return next; })}
            viewProduct={viewProduct}
            onToggleViewProduct={toggleViewProduct}
            canPrintLabels={canPrintLabels}
            onOpenRowLabel={req => { if (canPrintLabels) setLabelModal(req); }}
            onFooterChange={setFooterInfo}
            {...(stockCellHints ? { cellHints: stockCellHints } : {})}
          />
        ) : invalidDocId ? (
          <UiAlertBar tone="danger" label="地址无效" actions={<UiButton type="primary" onClick={() => onCloseRef.current()}>返回列表</UiButton>}>
            调拨单地址无效，请返回列表重新打开。
          </UiAlertBar>
        ) : !data || autoEditPending ? (
          !data && detailState.error ? (
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => void runDetail()}>重试</UiButton>}>
              调拨单读取失败，请重试。
            </UiAlertBar>
          ) : (
            <TransferDetailSkeletonV2 label={autoEditPending ? '正在准备调拨单…' : '正在读取调拨单…'} />
          )
        ) : (
          <TransferReadBodyV2
            data={data}
            activeRowKey={viewProduct?.rowKey ?? null}
            canPrintLabels={canPrintLabels}
            {...(stockCellHints ? { cellHints: stockCellHints } : {})}
            onViewProduct={toggleViewProduct}
            onOpenRowLabel={req => { if (canPrintLabels) setLabelModal(req); }}
          />
        )}
      </UiDrawer>

      <UiModal
        visible={writeState.write.phase === 'uncertain' && recovery}
        title="正在确认保存结果"
        width={460}
        onCancel={() => setRecovery(false)}
        footer={
          <>
            <UiButton onClick={() => void recover(workspace.checkReceipt())}>查一下结果</UiButton>
            <UiButton type="primary" onClick={() => void recover(workspace.replayOriginal())}>重新发送</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{writeState.notice ?? '刚才网络波动，暂不确定是否已存好。可先查一下保存结果，确认未保存再重发。'}</p>
      </UiModal>

      <UiModal
        visible={negativeStockModal !== null}
        title={negativeStockModal?.allowNegativeStock ? '审核后将产生负库存，确认继续审核吗？' : '当前库存不足，无法审核'}
        width={600}
        onCancel={() => {
          const target = negativeStockModal;
          setNegativeStockModal(null);
          if (target?.wasCreate) finishCreatedToView(target.transferId);
        }}
        footer={
          negativeStockModal?.allowNegativeStock ? (
            <>
              <UiButton
                onClick={() => {
                  const target = negativeStockModal;
                  setNegativeStockModal(null);
                  if (target?.wasCreate) finishCreatedToView(target.transferId);
                }}
              >
                返回修改
              </UiButton>
              <UiButton
                type="primary"
                status="danger"
                disabled={busy}
                onClick={() => void handleConfirmNegativeStockApprove()}
              >
                确认负库存审核
              </UiButton>
            </>
          ) : (
            <UiButton
              type="primary"
              onClick={() => {
                const target = negativeStockModal;
                setNegativeStockModal(null);
                if (target?.wasCreate) finishCreatedToView(target.transferId);
              }}
            >
              我知道了
            </UiButton>
          )
        }
      >
        <p className="td-confirm-lead">
          {negativeStockModal?.allowNegativeStock
            ? <>「<strong>{negativeStockModal.warehouseName}</strong>」共 <strong>{negativeStockModal.items.length}</strong> 款商品审核后将变为负库存，请核对后确认：</>
            : <>「<strong>{negativeStockModal?.warehouseName ?? '当前调出仓'}</strong>」不允许负库存审核，调拨单已存为草稿，请补货或调整数量：</>}
        </p>
        <div className="td-confirm-table-wrap">
          <table className="td-confirm-table">
            <thead>
              <tr>
                <th>商品 / 规格</th>
                <th className="is-num">当前库存</th>
                <th className="is-num">本次调出</th>
                <th className="is-num">审核后</th>
              </tr>
            </thead>
            <tbody>
              {(negativeStockModal?.items ?? []).map(item => (
                <tr key={item.skuId}>
                  <td>
                    <div className="td-confirm-prod">
                      <div className="td-confirm-prod-main">
                        <span className="td-confirm-code">{item.code}</span>
                        {item.name ? <span className="td-confirm-name" title={item.name}>{item.name}</span> : null}
                      </div>
                      {item.spec ? <span className="td-confirm-spec">{item.spec}</span> : null}
                    </div>
                  </td>
                  <td className="is-num">
                    <span className="td-confirm-num-strong">{item.currentQuantity} 件</span>
                  </td>
                  <td className="is-num">{item.outQuantity} 件</td>
                  <td className="is-num">
                    <span className="td-confirm-pill-danger">{item.afterQuantity} 件</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </UiModal>

      <UiModal
        visible={confirmMeta !== null}
        title={confirmMeta?.title ?? ''}
        width={440}
        onCancel={() => setConfirm(null)}
        footer={
          <>
            <UiButton onClick={() => setConfirm(null)}>取消</UiButton>
            <UiButton
              type="primary"
              {...(confirmMeta?.danger ? { status: 'danger' as const } : {})}
              disabled={busy}
              onClick={() => void handleStatusConfirm()}
            >
              {confirmMeta?.confirmText ?? '确定'}
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{confirmMeta?.body}</p>
      </UiModal>

      <UiModal
        visible={discardOpen}
        title="这张调拨单还没保存"
        width={420}
        onCancel={() => setDiscardOpen(false)}
        footer={
          <>
            <UiButton onClick={() => setDiscardOpen(false)}>继续编辑</UiButton>
            <UiButton type="primary" status="danger" disabled={busy} onClick={confirmDiscard}>放弃修改</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才改的内容还没存，直接离开会丢失，要继续吗？</p>
      </UiModal>

      <UiDocumentHistoryModal
        visible={historyOpen}
        documentId={docId}
        title={h?.number ? `操作历史 · ${h.number}` : '调拨单操作历史'}
        scope={scope}
        {...(session.reader.readHistory && docId
          ? {
              readPage: (page, pageSize, signal) =>
                session.reader.readHistory!({
                  parameters: { transferId: entityId('transfer', docId), page, pageSize },
                  signal,
                  identity: scope.identity,
                  routeInstanceId: scope.routeInstanceId,
                  entityId: docId,
                }),
            }
          : {})}
        onClose={() => setHistoryOpen(false)}
        denied={denied}
      />

      <TransferSlipPrintModalV2
        visible={printOpen}
        detail={data ?? null}
        onClose={() => setPrintOpen(false)}
      />

      <DocumentLabelModalHostV2
        request={labelModal}
        onClose={() => setLabelModal(null)}
      />
    </>
  );
}
