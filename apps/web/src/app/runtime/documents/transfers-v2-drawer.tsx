import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { CurrentFormProduct, CurrentTransferWarehouse } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import { entityId, quantity } from '../../../../../../packages/domain/src/values.ts';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import { transferDocumentOutput } from '../../../components/document-output-contracts.ts';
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
import { transferMatrix } from '../../../transfers/matrix.ts';
import { assertTransferDetailsUnchanged, createTransferYintaiWorkbook } from '../../../transfers/yintai-export.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { AsyncLeaf } from '../common/async-leaf.tsx';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { uncertainOperation, unsavedChanges } from '../common/dialog-copy.ts';
import {
  DocumentLabelHeaderActions,
  DocumentRowLabelTrigger,
  type DocumentLabelLineInput,
} from '../labels/document-label-actions.tsx';
import {
  UiActionMenu,
  UiAlertBar,
  UiButton,
  UiDatePicker,
  UiDocumentStatus,
  UiDrawer,
  UiFilterInput,
  UiProductPhotos,
  UiProductPicker,
  UiSelect,
  UiSizeMatrix,
  UiWarehousePicker,
  type ProductChoice,
  type UiSizeMatrixRow,
  type UiSizeMatrixRowError,
  type UiSizeMatrixSection,
  type WarehouseOptions,
} from '../ui-assets/index.ts';
import { useUiAssetsStyle } from '../ui-assets/use-ui-assets-style.ts';
import { FullCategoryTags } from './category-tags.tsx';
import { submitDisplayedTransferAction } from './displayed-action.ts';
import { SaleDialog } from './native-dialog.tsx';
import { TransferScanReadOnly } from './transfer-scan-readonly.tsx';
import type { Options } from './transfers-page-contracts.ts';
import { transferCanLeave } from './transfers-session.ts';
import { useProductArchive } from './transfers-v2-adapters.ts';

const loadDocumentOutputActions = () => import('../../../components/document-output.tsx').then(m => ({ default: m.DocumentOutputActions }));
const loadScanner = () => import('./transfer-scanner.tsx');
const loadHistory = () => import('./transfers-history.tsx');

const DEFAULT_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'].map(name => ({ id: name, name }));

const SCAN_BTN_ICON = (
  <svg className="td-scan-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    <path d="M7 12h10" />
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

export function sumRawQuantities(raws: readonly string[]): string | null {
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

export function resolveSectionSizes(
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

export function ProductArchiveSidePanel(p: {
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
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </UiButton>
      </div>
      <div className="td-prod-side-body">
        {archive.loading ? (
          <div className="nj-muted" style={{ padding: '20px 0' }}>正在读取商品资料…</div>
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
                {!hasRetouched && !archive.loading ? <span className="td-prod-no-img">暂无精修图</span> : null}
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

function TransferV2ProposalBody(p: {
  proposal: TransferProposalSession;
  options: Options;
  busy: boolean;
  docNumber?: string;
  retainedResponsible?: { id: string; name: string } | null;
  responsibleStaff?: DocumentResponsibleStaffCapability;
  onResponsibleIntent?: () => void;
  fieldErrors: FieldErrors;
  rowErrors: Record<string, UiSizeMatrixRowError>;
  onClearFieldError: (key: keyof FieldErrors) => void;
  onClearRowError: (rowKey: string) => void;
  viewProduct: ViewedProductTarget | null;
  onToggleViewProduct: (target: ViewedProductTarget) => void;
  scanOpen: boolean;
  onToggleScan: () => void;
  onFooterChange?: (info: { styles: number; totalQty: string | null; sizeGroupBlocked: boolean }) => void;
}) {
  const s = p.proposal;
  const state = useSyncExternalStore(s.subscribe, s.getSnapshot, s.getSnapshot);
  const { draft, pendingRows } = state;

  // Load FROM & TO allowed warehouses for current transfer form
  const [fromList, setFromList] = useState<readonly CurrentTransferWarehouse[]>([]);
  const [toList, setToList] = useState<readonly CurrentTransferWarehouse[]>([]);
  const [staffList, setStaffList] = useState<readonly { id: string; name: string }[]>([]);
  const [groups, setGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(new Map());
  const [groupError, setGroupError] = useState(false);
  const [groupRetry, setGroupRetry] = useState(0);
  const [deleting, setDeleting] = useState<{ key: string; label: string } | null>(null);

  // Entry-row remote product search cache
  const [entryProductMap, setEntryProductMap] = useState<ReadonlyMap<string, CurrentFormProduct>>(() => new Map());

  useEffect(() => {
    if (!p.options.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.options.scope.signal, ctrl.signal]);
    const loadDir = async (direction: 'FROM' | 'TO') => {
      const all: CurrentTransferWarehouse[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.options.session.current.readTransferWarehouses({ direction, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return [];
        all.push(...res.items);
        if (BigInt(all.length) >= res.exactTotal || res.items.length === 0) break;
      }
      return [...new Map(all.map(w => [w.id, w])).values()];
    };
    void Promise.all([loadDir('FROM'), loadDir('TO')]).then(([f, t]) => {
      if (!signal.aborted) {
        setFromList(f);
        setToList(t);
      }
    }).catch(err => {
      if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.options.denied(err);
    });
    return () => ctrl.abort();
  }, [p.options.session.current, p.options.scope]);

  useEffect(() => {
    if (!p.responsibleStaff || !p.options.scope.active) return;
    const cap = p.responsibleStaff;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.options.scope.signal, ctrl.signal]);
    void (async () => {
      try {
        const all: { id: string; name: string }[] = [];
        for (let page = 1; page <= 20; page++) {
          const res = await cap.readCandidates({
            parameters: { search: '', page, pageSize: 20 },
            signal,
            identity: p.options.scope.identity,
            routeInstanceId: p.options.scope.routeInstanceId,
            entityId: null,
          });
          if (signal.aborted) return;
          all.push(...res.items);
          if (all.length >= res.total || res.items.length === 0) break;
        }
        if (!signal.aborted) setStaffList([...new Map(all.map(st => [st.id, st])).values()]);
      } catch (err) {
        if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.options.denied(err);
      }
    })();
    return () => ctrl.abort();
  }, [p.responsibleStaff, p.options.scope]);

  // Preload initial product candidates for instant entry row dropdown
  useEffect(() => {
    if (!p.options.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.options.scope.signal, ctrl.signal]);
    void p.options.session.current.readProducts({ context: { kind: 'TRANSFER' }, search: '', page: 1, pageSize: 20 }, signal).then(res => {
      if (signal.aborted) return;
      setEntryProductMap(prev => {
        const next = new Map(prev);
        for (const item of res.items) next.set(item.id, item);
        return next;
      });
    }).catch(() => {});
    return () => ctrl.abort();
  }, [p.options.session.current, p.options.scope]);

  const identities = draft.lines.map(transferProposalLineIdentity);
  const groupIdsWanted = JSON.stringify(
    [...new Set([
      ...identities.map(row => row.sizeGroupId),
      ...pendingRows.flatMap(row => (row.product.sizeGroupId ? [String(row.product.sizeGroupId)] : [])),
    ])].sort(),
  );

  useEffect(() => {
    const requested = JSON.parse(groupIdsWanted) as string[];
    if (!requested.length || requested.every(id => groups.has(id))) {
      setGroupError(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.options.scope.signal, ctrl.signal]);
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
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.options.denied(err);
          else setGroupError(true);
        }
      }
    })();
    return () => ctrl.abort();
  }, [s, p.options.scope, groupIdsWanted, groupRetry]);

  const fromOptions = useMemo<WarehouseOptions>(() => {
    const merged: readonly { id: string; name: string; hallId?: string; hallName?: string }[] = draft.from && !fromList.some(w => w.id === draft.from!.id) ? [draft.from, ...fromList] : fromList;
    const empWh = p.options.principal.hallId ? merged.find(w => w.hallId === p.options.principal.hallId) : undefined;
    return {
      employeeWarehouseId: empWh?.id ?? '',
      warehouses: merged.map(w => ({ id: w.id, name: w.name, city: w.hallName || '', initials: `${w.name} ${w.hallName || ''}`.toLowerCase() })),
    };
  }, [fromList, draft.from, p.options.principal.hallId]);

  const toOptions = useMemo<WarehouseOptions>(() => {
    const merged: readonly { id: string; name: string; hallId?: string; hallName?: string }[] = draft.to && !toList.some(w => w.id === draft.to!.id) ? [draft.to, ...toList] : toList;
    const empWh = p.options.principal.hallId ? merged.find(w => w.hallId === p.options.principal.hallId) : undefined;
    return {
      employeeWarehouseId: empWh?.id ?? '',
      warehouses: merged.map(w => ({ id: w.id, name: w.name, city: w.hallName || '', initials: `${w.name} ${w.hallName || ''}`.toLowerCase() })),
    };
  }, [toList, draft.to, p.options.principal.hallId]);

  const selectedResponsible = draft.responsible === undefined ? p.retainedResponsible ?? null : draft.responsible;
  const staffChoices = useMemo(() => {
    const empId = p.options.session.currentEmployee.id;
    const merged = selectedResponsible && !staffList.some(st => st.id === selectedResponsible.id) ? [selectedResponsible, ...staffList] : staffList;
    const sorted = [...merged].sort((a, b) => (a.id === empId ? -1 : b.id === empId ? 1 : 0));
    return sorted.map(st => ({
      value: st.id,
      label: st.name,
      ...(st.id === empId ? { badge: '本厅推荐' } : {}),
    }));
  }, [staffList, selectedResponsible, p.options.session.currentEmployee.id]);

  const entryProductChoices = useMemo<ProductChoice[]>(() => {
    return [...entryProductMap.values()].map(prod => ({
      id: prod.id,
      styleCode: prod.code,
      name: prod.name,
      systemCode: '',
      ...(prod.retailPrice ? { retailPrice: prod.retailPrice } : {}),
    }));
  }, [entryProductMap]);

  const searchEntryProducts = useCallback(async (term: string, abortSignal: AbortSignal): Promise<readonly string[]> => {
    const signal = AbortSignal.any([p.options.scope.signal, abortSignal]);
    const res = await p.options.session.current.readProducts({ context: { kind: 'TRANSFER' }, search: term, page: 1, pageSize: 20 }, signal);
    if (signal.aborted) return [];
    setEntryProductMap(prev => {
      const next = new Map(prev);
      for (const item of res.items) next.set(item.id, item);
      return next;
    });
    return res.items.map(item => item.id);
  }, [p.options.session.current, p.options.scope]);

  const readEntryProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.options.scope.signal, abortSignal]);
    const req = { parameters: { productId: id }, signal, identity: p.options.scope.identity, routeInstanceId: p.options.scope.routeInstanceId, entityId: id };
    const [basics, specs] = await Promise.all([
      p.options.productReader.readProductBasics(req),
      p.options.productReader.readProductSpecifications(req).catch(() => null),
    ]);
    const showSupplier = canViewProductSupplier(p.options.scope.identity);
    return {
      id,
      styleCode: basics?.code ?? '',
      name: basics?.name ?? '',
      systemCode: basics?.systemCode ?? '',
      ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
      ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : {}),
      ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
      ...(showSupplier && basics?.supplierLabel ? { supplier: basics.supplierLabel } : {}),
      ...(specs?.colors.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
    };
  }, [p.options.productReader, p.options.scope]);

  // Build UiSizeMatrix sections
  type DisplayIdentity = Omit<ReturnType<typeof transferProposalLineIdentity>, 'productCode' | 'productName' | 'colorName' | 'fitName'> & {
    readonly productCode: string | null;
    readonly productName: string | null;
    readonly colorName: string | null;
    readonly fitName: string | null;
  };
  const committedMap = new Map<string, { key: string; identity: DisplayIdentity; lines: typeof draft.lines }>();
  for (const line of draft.lines) {
    const actual = transferProposalLineIdentity(line);
    const identity: DisplayIdentity = line.sourceSnapshot
      ? {
          ...actual,
          productCode: line.sourceSnapshot.productCode ?? actual.productCode,
          productName: line.sourceSnapshot.productName ?? actual.productName,
          colorName: line.sourceSnapshot.colorName,
          fitName: line.sourceSnapshot.fitName,
        }
      : actual;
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

  const totalQty = sumRawQuantities([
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
    p.onFooterChange?.({ styles: styleCount, totalQty, sizeGroupBlocked: sizeGroupUnavailable });
  }, [styleCount, totalQty, sizeGroupUnavailable]);

  const toLabelLine = (line: (typeof draft.lines)[number]): DocumentLabelLineInput | null => {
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

  const rowLabelActionMap = new Map<string, ReactNode>();
  const pendingRowByKey = new Map(pendingRows.map(r => [r.id, r]));

  const matrixSections: UiSizeMatrixSection[] = groupedSections.map(sec => {
    const sizeList = resolveSectionSizes(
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
        const raw = line?.quantity ?? state.matrixQuantities[JSON.stringify([row.key, sz.id])]?.quantity ?? '';
        qtyRecord[sz.id] = raw === '0' ? '' : raw;
      }
      const code = row.identity.productCode ?? '未记录';
      const name = row.identity.productName ?? '未记录';
      const color = row.identity.colorName ?? '未记录';
      const fit = row.identity.fitName ?? '未记录';
      const labelLines = row.lines.map(toLabelLine).filter((x): x is DocumentLabelLineInput => x !== null);
      if (p.docNumber) {
        rowLabelActionMap.set(row.key, (
          <DocumentRowLabelTrigger
            mode="PRICE_ONLY"
            priceTagLabel="吊牌"
            rowTitle={`${code} ${color}/${fit}`}
            sessionScope={row.key}
            lines={labelLines}
            disabled={labelDisabled || hasBadLabelQty(row.lines)}
            disabledReason={hasBadLabelQty(row.lines) ? '该行存在无效数量，请修正后再打印' : '请先保存修改后再打印吊牌'}
          />
        ));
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
        ...(row.phase === 'error' ? { replacementNotice: '规格读取失败，请删除重选' } : {}),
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
    const prow = pendingRowByKey.get(rowKey);
    if (prow) {
      const grp = prow.product.sizeGroupId ? groups.get(prow.product.sizeGroupId) : undefined;
      if (grp) s.setPendingRowSizeQuantity(prow.id, grp, sizeId, raw);
      return;
    }
    const crow = committedMap.get(rowKey);
    if (crow) {
      const grp = groups.get(crow.identity.sizeGroupId);
      if (grp) s.setMatrixSizeQuantity(rowKey, grp, sizeId, raw);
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
      products={entryProductChoices}
      searchIds={searchEntryProducts}
      readDetail={readEntryProductDetail}
      historyKey="nj.erp.transfer.entryProducts"
      value={[]}
      onChange={ids => {
        const pickedId = ids[0];
        if (!pickedId) return;
        const found = entryProductMap.get(pickedId);
        if (found) void s.addPendingRowDirect(found);
      }}
    />
  );

  const errorBannerText = [state.notice, state.errors.join('；')].filter(Boolean).join('；');
  const ungroupedPendingRows = pendingRows.filter(r => !r.product.sizeGroupId);
  const failedSkuPendingRows = pendingRows.filter(r => r.product.sizeGroupId && r.phase === 'error');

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
                allowClear
                showSearch
                choices={staffChoices}
                onChange={id => {
                  p.onResponsibleIntent?.();
                  p.onClearFieldError('responsible');
                  if (!id) { s.clearResponsibleStaff(); return; }
                  const hit = staffList.find(st => st.id === id) ?? (selectedResponsible?.id === id ? selectedResponsible : null);
                  if (hit) s.selectResponsibleStaff(hit);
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
                disabled={p.busy || !!p.docNumber}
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
                disabled={p.busy || !!p.docNumber}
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
        {errorBannerText ? <UiAlertBar tone="danger" label="提示">{errorBannerText}</UiAlertBar> : null}
        {groupError ? (
          <UiAlertBar
            tone="warning"
            label="尺码组"
            actions={<UiButton onClick={() => setGroupRetry(n => n + 1)}>重试</UiButton>}
          >
            商品尺码组尚未读取完成，当前明细为只读展示，请重试加载后再编辑或审核。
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
        <div className="td-matrix-pane">
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>调拨明细</strong>
              {matrixSections.length > 0 ? <span className="td-section-sub">{matrixSections.length} 个尺码组</span> : null}
            </div>
            <div className="td-section-actions">
              <UiButton
                type={p.scanOpen ? 'secondary' : 'primary'}
                className={p.scanOpen ? 'td-scan-trigger' : 'td-scan-primary-btn'}
                disabled={p.busy || !s.canScan}
                onClick={p.onToggleScan}
              >
                {SCAN_BTN_ICON}
                <span>{p.scanOpen ? '收起扫码录入' : '扫码录入'}</span>
              </UiButton>
            </div>
          </div>

          <UiSizeMatrix
            editable={!p.busy && !sizeGroupUnavailable}
            disabled={p.busy || sizeGroupUnavailable}
            sections={matrixSections}
            {...(p.viewProduct?.rowKey ? { activeRowKey: p.viewProduct.rowKey } : {})}
            rowErrors={p.rowErrors}
            entryRow={{ sizeGroupId: entryGroupId, sizes: entrySizes, productNode: entryRowNode }}
            onQuantityChange={handleQtyChange}
            renderColorCell={row => {
              const prow = pendingRowByKey.get(row.key);
              if (!prow) return <span>{row.color}</span>;
              const colorOpts = [...new Map(
                (p.docNumber ? prow.skus : documentSpecOptions(prow.skus, 'color', prow)).map(sku => [sku.colorId, { value: sku.colorId, label: sku.colorName }]),
              ).values()];
              return (
                <UiSelect
                  variant="inline"
                  ariaLabel="颜色"
                  value={prow.color?.id ?? ''}
                  placeholder="颜色"
                  disabled={p.busy || prow.phase !== 'ready'}
                  choices={colorOpts}
                  onChange={cid => { p.onClearRowError(prow.id); if (cid) s.selectPendingRowSpec(prow.id, 'color', cid); }}
                />
              );
            }}
            renderFitCell={row => {
              const prow = pendingRowByKey.get(row.key);
              if (!prow) return <span>{row.fit}</span>;
              const fitOpts = [...new Map(
                (p.docNumber ? prow.skus : documentSpecOptions(prow.skus, 'fit', prow)).map(sku => [sku.fitId, { value: sku.fitId, label: sku.fitName }]),
              ).values()];
              return (
                <UiSelect
                  variant="inline"
                  ariaLabel="版型"
                  value={prow.fit?.id ?? ''}
                  placeholder="版型"
                  disabled={p.busy || prow.phase !== 'ready'}
                  choices={fitOpts}
                  onChange={fid => { p.onClearRowError(prow.id); if (fid) s.selectPendingRowSpec(prow.id, 'fit', fid); }}
                />
              );
            }}
            renderRowLabelAction={row => rowLabelActionMap.get(row.key) ?? null}
            onViewProduct={row => p.onToggleViewProduct({ rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName })}
            onDeleteRow={handleDeleteRow}
          />
        </div>
      </div>

      {deleting && (
        <ConfirmDialog
          variant="transfer"
          tone="danger"
          title="删掉这组明细吗？"
          onCancel={() => setDeleting(null)}
          onConfirm={() => { s.removeGroup(deleting.key); setDeleting(null); }}
          confirmDisabled={p.busy}
        >
          <p>{deleting.label}：只从这张单里删，不会删除商品资料。</p>
        </ConfirmDialog>
      )}
    </>
  );
}

export function TransferReadBody(p: {
  data: TransferDetailDto;
  actions?: ReactNode;
  activeRowKey?: string | null;
  scanOpen?: boolean;
  onToggleScan?: () => void;
  onViewProduct?: (target: ViewedProductTarget) => void;
}) {
  const [localScan, setLocalScan] = useState<{ id: string; anchor: HTMLButtonElement } | null>(null);
  const { readOnlySections, readOnlyLabelMap } = useMemo(() => {
    const labelMap = new Map<string, ReactNode>();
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
          labelMap.set(row.key, (
            <DocumentRowLabelTrigger
              mode="PRICE_ONLY"
              priceTagLabel="吊牌"
              rowTitle={`${code} ${color}/${fit}`}
              sessionScope={row.key}
              lines={row.lines.map(ln => ({
                skuId: ln.skuId,
                productCode: ln.snapshot.productCode ?? code,
                productName: ln.snapshot.productName ?? name,
                colorName: ln.snapshot.colorName ?? color,
                fitName: ln.snapshot.fitName ?? fit,
                sizeName: ln.snapshot.sizeName ?? '',
                quantity: ln.quantity,
              }))}
            />
          ));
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
    return { readOnlySections: mapped, readOnlyLabelMap: labelMap };
  }, [p.data]);

  const controlledScan = p.onToggleScan !== undefined;
  const isScanOpen = controlledScan ? Boolean(p.scanOpen) : localScan?.id === p.data.document.header.id;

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
        {p.data.document.header.status === 'VOID' ? (
          <UiAlertBar tone="warning" label="已作废">此单已作废，仅可查看与打印，不支持修改、审核、导出银泰模版或打印吊牌。</UiAlertBar>
        ) : null}
      </div>

      <div className="td-stage">
        <div className="td-matrix-pane">
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>调拨明细</strong>
              {readOnlySections.length > 0 ? <span className="td-section-sub">{readOnlySections.length} 个尺码组</span> : null}
            </div>
            <div className="td-section-actions">
              <UiButton
                type={isScanOpen ? 'secondary' : 'primary'}
                className={isScanOpen ? 'td-scan-trigger' : 'td-scan-primary-btn'}
                onClick={event => {
                  if (p.onToggleScan) p.onToggleScan();
                  else setLocalScan({ id: p.data.document.header.id, anchor: event.currentTarget as unknown as HTMLButtonElement });
                }}
              >
                {SCAN_BTN_ICON}
                <span>{isScanOpen ? '收起扫码记录' : '查看扫码记录'}</span>
              </UiButton>
            </div>
          </div>

          <UiSizeMatrix
            editable={false}
            sections={readOnlySections}
            {...(p.activeRowKey ? { activeRowKey: p.activeRowKey } : {})}
            renderRowLabelAction={row => readOnlyLabelMap.get(row.key) ?? null}
            {...(p.onViewProduct ? { onViewProduct: row => p.onViewProduct?.({ rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName }) } : {})}
          />
        </div>
      </div>

      {!controlledScan && localScan?.id === p.data.document.header.id && (
        <TransferScanReadOnly detail={p.data} anchor={localScan.anchor} close={() => setLocalScan(null)} />
      )}
    </>
  );
}

export interface TransfersV2DrawerProps {
  visible: boolean;
  mode: 'create' | 'view';
  documentId: string | null;
  options: Options;
  onClose: () => void;
  onOpenDocument: (id: string) => void;
  onListChanged: () => void;
}

export function TransfersV2Drawer(p: TransfersV2DrawerProps) {
  useUiAssetsStyle();

  const { session, scope, principal, productReader, http, denied } = p.options;
  const workspace = session.workspace;
  const writeState = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
  const createState = useSyncExternalStore(session.create.subscribe, session.create.getSnapshot, session.create.getSnapshot);

  const isCreate = p.mode === 'create';
  const docId = !isCreate ? p.documentId : null;
  const detailQuery = useMemo(() => new LatestQuery({
    scope,
    execute: session.readViewedDetail,
    versionOf: detail => BigInt(detail.document.header.version),
  }), [scope, session.readViewedDetail, docId]);
  useEffect(() => () => detailQuery.dispose(), [detailQuery]);
  const detailState = useSyncExternalStore(detailQuery.subscribe, detailQuery.getSnapshot, detailQuery.getSnapshot);
  const yintaiReader = useMemo(() => createProductFullPageHttpReader(http, ['barcodes']), [http]);

  const [editing, setEditing] = useState(false);
  const [unsupportedEdit, setUnsupportedEdit] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<'APPROVE' | 'UNAPPROVE' | 'VOID' | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [recovery, setRecovery] = useState(true);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanController, setScanController] = useState<import('../../../components/document-scan-controller.ts').DocumentScanController | null>(null);
  const scanPendingRef = useRef(0);
  const [scanPendingCount, setScanPendingCount] = useState(0);
  const [viewProduct, setViewProduct] = useState<ViewedProductTarget | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [rowErrors, setRowErrors] = useState<Record<string, UiSizeMatrixRowError>>({});
  const [footerInfo, setFooterInfo] = useState<{ styles: number; totalQty: string | null; sizeGroupBlocked: boolean }>({ styles: 0, totalQty: '0', sizeGroupBlocked: false });

  const autoEditVersion = useRef<number | null>(null);
  const autoChecked = useRef<string | null>(null);
  const approveAfterSavePending = useRef(false);
  const pendingApproveVersion = useRef<number | null>(null);
  const defaultRequest = useRef<AbortController | null>(null);
  const exportActionRef = useRef<(() => void) | null>(null);
  const openPriceTagRef = useRef<(() => void) | null>(null);

  const role = effectiveOperationalRole(principal) ?? principal.role;
  const rawDetailData = detailState.success?.data;
  const data = rawDetailData && docId && rawDetailData.document.header.id === docId ? rawDetailData : undefined;

  const stopScan = useCallback(() => {
    setScanController(prev => { prev?.dispose(); return null; });
    setScanOpen(false);
    scanPendingRef.current = 0;
    setScanPendingCount(0);
  }, []);

  // Reset UI states whenever drawer opens / switches document
  useEffect(() => {
    stopScan();
    setViewProduct(null);
    setFieldErrors({});
    setRowErrors({});
    setNotice('');
    setConfirm(null);
    setDiscardOpen(false);
    setHistoryOpen(false);
    setEditing(false);
    setUnsupportedEdit(false);
    autoEditVersion.current = null;
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
  }, [p.visible, p.mode, p.documentId, stopScan]);

  // Fetch existing detail in view mode
  const runDetail = useCallback(() => {
    if (!docId) return Promise.resolve();
    return detailQuery.run({ transferId: entityId('transfer', docId) });
  }, [detailQuery, docId]);

  useEffect(() => {
    if (!p.visible || isCreate || !docId) return;
    const write = workspace.getSnapshot().write;
    if (write.phase === 'committed' && write.result?.transferId === docId) {
      void refreshCommitted();
    } else {
      void runDetail();
    }
    return () => detailQuery.cancel();
  }, [p.visible, isCreate, docId]);

  useEffect(() => {
    if (detailState.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(detailState.error.kind)) {
      denied(detailState.error);
    }
  }, [detailState.error, denied]);

  // Auto-default responsible & single FROM warehouse in create mode
  const responsibleStaffCreate = session.newTransferResponsibleStaff ?? workspace.responsibleStaff;
  useEffect(() => {
    if (!p.visible || !isCreate) return;
    const writableNew = () => !workspace.hasUnresolvedWrite && workspace.getSnapshot().write.phase === 'idle'
      && !session.create.getSnapshot().preparing && !workspace.getSnapshot().editor;
    if (!responsibleStaffCreate || !session.proposal.canDefaultResponsibleStaff || !session.currentEmployee.id || !session.proposal.matchesIdentity(scope) || !writableNew()) return;
    let active = true;
    const ctrl = new AbortController();
    defaultRequest.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, scope.signal, session.scope.signal]);
    const mayDefault = () => active && !signal.aborted && session.proposal.canDefaultResponsibleStaff && session.proposal.matchesIdentity(scope) && writableNew();
    void (async () => {
      try {
        for (let page = 1; ; page++) {
          const result = await responsibleStaffCreate.readCandidates({ parameters: { search: '', page, pageSize: 20 }, signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: null });
          if (!mayDefault()) return;
          const exact = result.items.find(item => item.id === session.currentEmployee.id);
          if (exact) { session.proposal.applyDefaultResponsibleStaff(exact, session.currentEmployee.id, session.proposal.getSnapshot().draft); break; }
          if (page * 20 >= result.total) break;
        }
        if (!active || signal.aborted || !session.proposal.matchesIdentity(scope) || !writableNew() || session.proposal.getSnapshot().draft.from) return;
        const beforeFrom = session.proposal.getSnapshot().draft;
        const fromPage = await session.current.readTransferWarehouses({ direction: 'FROM', search: '', page: 1, pageSize: 20 }, signal).catch(() => null);
        if (active && !signal.aborted && fromPage && fromPage.exactTotal === 1n && fromPage.items.length === 1 && writableNew()) {
          session.proposal.applyDefaultFromWarehouse(fromPage.items[0]!, beforeFrom);
        }
      } catch (err) {
        if (mayDefault() && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      }
    })();
    return () => { active = false; ctrl.abort(); if (defaultRequest.current === ctrl) defaultRequest.current = null; };
  }, [p.visible, isCreate, session, scope, responsibleStaffCreate]);

  const busy = approving || preparing || createState.preparing || workspace.existingDocument?.getSnapshot().preparing === true
    || ['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(writeState.write.phase);

  const ownsTransferDraft = useCallback((detail: TransferDetailDto) => {
    if (effectiveOperationalRole(principal) !== 'SALESPERSON') return true;
    const header = detail.document.header, refs = detail.references;
    if (principal.hallId === null || header.createdRole !== 'SALESPERSON' || header.createdHallId !== principal.hallId || header.createdByAccountId !== principal.accountId) return false;
    if (refs.fromHallId !== undefined || refs.toHallId !== undefined) return refs.fromHallId === principal.hallId || refs.toHallId === principal.hallId;
    return true;
  }, [principal]);

  const refreshCommitted = async (suppressAutoEdit = false): Promise<boolean> => {
    if (!docId) return false;
    const write = workspace.getSnapshot().write;
    const active = () => workspace.matchesIdentity(scope) && detailQuery.getSnapshot().phase !== 'disposed';
    if (!active() || write.phase !== 'committed' || write.result?.transferId !== docId || workspace.getSnapshot().editor?.phase === 'loading') return false;
    const ok = await workspace.readCommittedDetail(scope, docId, session.readViewedDetail);
    if (ok && active() && workspace.getSnapshot().write === write) {
      const current = workspace.getSnapshot().editor?.current, shown = detailQuery.getSnapshot().success?.data;
      if (current?.document.header.id === docId && (!shown || current.document.header.version >= shown.document.header.version) && workspace.adoptCurrent() && active()) {
        if (suppressAutoEdit) autoEditVersion.current = current.document.header.version;
        detailQuery.acceptAuthoritative({ transferId: entityId('transfer', docId) }, current);
        setEditing(false);
        p.onListChanged();
        return true;
      }
    }
    if (active() && workspace.getSnapshot().write === write) setNotice('原操作已确认，请重新读取单据。');
    return false;
  };

  const continueSavedApprove = async (savedVersion: number) => {
    if (!docId) return;
    pendingApproveVersion.current = savedVersion;
    const ok = await refreshCommitted(true);
    if (!ok || !scope.active) return;
    pendingApproveVersion.current = null;
    const refreshed = detailQuery.getSnapshot().success?.data;
    if (!refreshed) return;
    if (refreshed.document.header.version !== savedVersion || refreshed.document.header.status !== 'DRAFT') {
      autoEditVersion.current = null;
      setNotice('单据已保存，但期间已被其他人修改，请核对最新内容后再审核。');
      return;
    }
    const result = await submitDisplayedTransferAction(session, refreshed, 'APPROVE');
    if (result === 'committed') await refreshCommitted();
    else if (result === 'changed') { autoEditVersion.current = null; p.onListChanged(); await runDetail(); setNotice('单据已更新，请核对最新内容后再操作。'); }
    else { if (!['submitting', 'checking', 'replaying', 'uncertain'].includes(workspace.getSnapshot().write.phase)) autoEditVersion.current = null; setNotice(workspace.getSnapshot().notice ?? '审核尚未完成，已保存草稿。'); }
  };

  const finishCreatedToView = useCallback((savedId: string) => {
    session.create.reset();
    session.proposal.reset(true);
    p.onListChanged();
    p.onOpenDocument(savedId);
  }, [session, p.onListChanged, p.onOpenDocument]);

  const approveNewlyCreated = async (savedId: string, savedVersion: number) => {
    setApproving(true);
    try {
      workspace.discardEditor();
      const opened = await workspace.openExisting(savedId);
      if (!scope.active) return;
      const reopened = workspace.getSnapshot().editor?.detail?.document.header;
      if (opened && reopened && reopened.version === savedVersion && reopened.status === 'DRAFT') {
        await workspace.submit('APPROVE');
        if (!scope.active) return;
        const after = workspace.getSnapshot().write;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(after.phase)) return;
        if (after.phase !== 'committed') workspace.discardEditor();
      }
      if (scope.active) finishCreatedToView(savedId);
    } finally {
      if (scope.active) setApproving(false);
    }
  };

  const recover = async (task: Promise<boolean>) => {
    await task;
    const after = workspace.getSnapshot().write;
    if (after.phase === 'rejected') { approveAfterSavePending.current = false; return; }
    if (after.phase === 'committed' && after.result) {
      if (isCreate) {
        if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
          approveAfterSavePending.current = false;
          void approveNewlyCreated(after.result.transferId, after.result.version);
        } else {
          approveAfterSavePending.current = false;
          finishCreatedToView(after.result.transferId);
        }
        return;
      }
      if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
        approveAfterSavePending.current = false;
        setPreparing(true);
        try { await continueSavedApprove(after.result.version); }
        finally { if (scope.active) setPreparing(false); }
      } else {
        approveAfterSavePending.current = false;
        await refreshCommitted();
      }
    }
  };

  useEffect(() => {
    if (!p.visible) return;
    const key = writeState.write.command?.requestKey ?? null;
    if (writeState.write.phase !== 'uncertain' || !key) {
      if (writeState.write.phase === 'idle' || writeState.write.phase === 'committed') autoChecked.current = null;
      if (writeState.write.phase === 'rejected') approveAfterSavePending.current = false;
      return;
    }
    setRecovery(true);
    if (autoChecked.current !== key) {
      autoChecked.current = key;
      void recover(workspace.checkReceipt());
    }
  }, [p.visible, writeState.write.phase, writeState.write.command?.requestKey]);

  const beginEditExisting = useCallback(async (shown: TransferDetailDto) => {
    if (!docId) return;
    setPreparing(true);
    try {
      if (!await workspace.openExisting(docId)) { setNotice('单据尚未读取完成，请重试。'); return; }
      const current = workspace.getSnapshot().editor;
      if (current?.detail?.document.header.version !== shown.document.header.version) {
        workspace.discardEditor(); p.onListChanged(); await runDetail();
        setNotice('单据已更新，请核对最新内容。'); return;
      }
      if (!current.draft || !current.input) {
        setUnsupportedEdit(true); setNotice('这张历史调拨单暂不支持直接修改。'); return;
      }
      const full = workspace.prepareExistingDocument();
      if (full) await full.initialize();
      if (!scope.active) return;
      const ready = full?.getSnapshot();
      if (ready?.phase !== 'ready' || !ready.proposal) {
        setEditing(false); setNotice(ready?.notice ?? '编辑资料读取未完成，已保留原单据，请重试。'); return;
      }
      setUnsupportedEdit(false); setEditing(true); setNotice('');
    } catch (err) {
      if (scope.active) {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
        else setNotice('编辑资料读取失败，已保留原单据，请重试。');
      }
    } finally {
      if (scope.active) setPreparing(false);
    }
  }, [docId, workspace, scope, denied, runDetail, p.onListChanged]);

  // Auto-open editable draft in view mode
  useEffect(() => {
    if (!p.visible || isCreate || !data || !scope.active || !p.options.existingEdit) return;
    if ((!session.ordinary && data.stockBasis !== 'RUNTIME_LEDGER') || data.document.header.status !== 'DRAFT' || !ownsTransferDraft(data) || editing || busy) return;
    if (autoEditVersion.current === data.document.header.version) return;
    autoEditVersion.current = data.document.header.version;
    void beginEditExisting(data);
  }, [p.visible, isCreate, data, docId, p.options.existingEdit, editing, busy, ownsTransferDraft, beginEditExisting]);

  const activeProposal: TransferProposalSession | null = isCreate
    ? session.proposal
    : editing && workspace.existingDocument?.getSnapshot().phase === 'ready'
      ? workspace.existingDocument.getSnapshot().proposal
      : null;

  // Pre-save in-place red validation bubbles
  const validateActiveProposal = (): boolean => {
    if (!activeProposal) return true;
    const snap = activeProposal.getSnapshot();
    const fErr: FieldErrors = {};
    const rErr: Record<string, UiSizeMatrixRowError> = {};
    const selectedResp = snap.draft.responsible === undefined
      ? (data?.document.header.responsibleStaffId ? { id: data.document.header.responsibleStaffId } : null)
      : snap.draft.responsible;
    const canEditResponsible = Boolean(isCreate ? responsibleStaffCreate : workspace.responsibleStaff);
    if (!snap.draft.from) fErr.from = '请选择出库仓';
    if (!snap.draft.to) fErr.to = '请选择入库仓';
    if (canEditResponsible && !selectedResp) fErr.responsible = '请选择负责人';
    for (const row of snap.pendingRows) {
      const re: UiSizeMatrixRowError = {};
      if (!row.color) re.color = '请选择颜色';
      if (!row.fit) re.fit = '请选择版型';
      const hasPositiveQty = Object.values(row.sizeQuantities).some(v => /^[1-9]\d{0,18}$/.test(v.trim()));
      if (!hasPositiveQty) re.qty = '请填写数量';
      if (Object.keys(re).length > 0) rErr[row.id] = re;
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

  const sizeGroupBlocked = Boolean(activeProposal && footerInfo.sizeGroupBlocked);

  const handleSaveCreate = async (andApprove: boolean) => {
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再操作。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateActiveProposal()) return;
    stopScan(); setNotice(''); approveAfterSavePending.current = andApprove;
    if (andApprove) setApproving(true);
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
    stopScan(); setNotice(''); approveAfterSavePending.current = false; pendingApproveVersion.current = null;
    await workspace.submit('SAVE');
    if (workspace.getSnapshot().write.phase === 'committed') await refreshCommitted();
  };

  const handleStatusConfirm = async () => {
    const action = confirm;
    setConfirm(null);
    if (!action || !data) return;
    if (editing && (action === 'APPROVE' || action === 'VOID') && scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再操作。');
      return;
    }
    if (action === 'APPROVE' && sizeGroupBlocked) {
      setNotice('商品尺码组尚未读取完成，请重试加载后再审核。');
      return;
    }
    setNotice(''); approveAfterSavePending.current = false; pendingApproveVersion.current = null;
    setPreparing(true);
    try {
      if (editing && action === 'APPROVE' && workspace.hasDirtyDraft) {
        if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再审核。'); return; }
        if (!validateActiveProposal()) return;
        stopScan();
        approveAfterSavePending.current = true;
        await workspace.submit('SAVE');
        const saveWrite = workspace.getSnapshot().write;
        if (!scope.active) return;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(saveWrite.phase)) return;
        if (saveWrite.phase !== 'committed' || !saveWrite.result) { approveAfterSavePending.current = false; return; }
        if (approveAfterSavePending.current) { approveAfterSavePending.current = false; await continueSavedApprove(saveWrite.result.version); }
        return;
      }
      if (editing && (action === 'VOID' || action === 'APPROVE')) { stopScan(); workspace.discardEditor(); setEditing(false); }
      const result = await submitDisplayedTransferAction(session, data, action);
      if (result === 'committed') await refreshCommitted();
      else if (result === 'changed') { p.onListChanged(); await runDetail(); setNotice('单据已更新，请核对最新内容后再操作。'); }
      else setNotice(workspace.getSnapshot().notice ?? '状态操作尚未完成，请检查后重试。');
    } finally {
      if (scope.active) setPreparing(false);
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再关闭窗口。');
      return;
    }
    if (isCreate ? !transferCanLeave(session) : (editing && workspace.hasDirtyDraft)) {
      setDiscardOpen(true);
      return;
    }
    stopScan();
    workspace.discardEditor();
    if (isCreate) {
      session.proposal.reset(true);
      session.create.reset();
    }
    p.onClose();
  };

  const confirmDiscard = () => {
    if (busy) return;
    stopScan();
    if (isCreate) {
      if (!session.create.getSnapshot().preparing && !workspace.hasUnresolvedWrite && workspace.discardEditor() && session.proposal.reset(true) && session.create.reset()) {
        setDiscardOpen(false);
        setEditing(false);
        p.onClose();
      }
      return;
    }
    workspace.discardEditor();
    setDiscardOpen(false);
    setEditing(false);
    p.onClose();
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

  // Build header title & actions
  const h = data?.document.header;
  const isHistoryDoc = !isCreate && !!data && !session.ordinary && data.stockBasis !== 'RUNTIME_LEDGER';
  const editable = !isCreate && !!data && p.options.existingEdit && (session.ordinary || data.stockBasis === 'RUNTIME_LEDGER');
  const canEditDraft = editable && !!data && ownsTransferDraft(data);
  const splitActive = Boolean(viewProduct || scanOpen);
  const canOutput = !isCreate && !busy && !!data && detailState.phase === 'success' && scope.active && !workspace.hasDirtyDraft;
  const existingDirty = Boolean(editing && workspace.hasDirtyDraft);

  const docLabelLines: DocumentLabelLineInput[] = useMemo(() => {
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

  const drawerTitle = (
    <div className="td-head-left">
      <span className="td-doc-no">{isCreate ? '新增调拨单' : (h?.number ?? '调拨单详情')}</span>
      <UiDocumentStatus status={isCreate ? 'DRAFT' : (h?.status ?? 'DRAFT')} />
      {existingDirty ? (
        <span className="td-save-state is-dirty">· 有未保存修改</span>
      ) : !isCreate && h?.status === 'APPROVED' && !splitActive ? (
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
          { key: 'export', label: '导出银泰模版', disabled: !canOutput },
          { key: 'labels', label: '打印吊牌', disabled: busy || existingDirty || docLabelLines.length === 0 },
        ]
      : []),
    ...(!isCreate && session.reader.readHistory ? [{ key: 'history', label: '操作历史', dividerBefore: collapseOutputIntoMore }] : []),
    ...(!isCreate && h?.status === 'DRAFT' && canEditDraft ? [{ key: 'void', label: '作废调拨单', danger: true, dividerBefore: true }] : []),
  ];

  const hasRightPrimaryAction = isCreate || editing || (canEditDraft && h?.status === 'DRAFT') || (editable && h?.status === 'APPROVED' && role !== 'SALESPERSON');

  const drawerExtra = isCreate ? (
    <div className="td-head-actions">
      <UiButton disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => void handleSaveCreate(false)}>
        {busy && !approving ? '保存中…' : '保存'}
      </UiButton>
      <UiButton type="primary" disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => void handleSaveCreate(true)}>
        {approving ? '保存并审核中…' : '保存并审核'}
      </UiButton>
    </div>
  ) : h ? (
    <div className="td-head-actions">
      <span className="td-v2-inline-actions">
        <AsyncLeaf
          load={loadDocumentOutputActions}
          scope={scope}
          label="输出功能"
          pending={<><UiButton disabled>打印</UiButton>{!splitActive && h.status !== 'VOID' ? <UiButton disabled>导出银泰模版</UiButton> : null}</>}
        >
          {DocumentOutputActions => (
            <DocumentOutputActions
              sourceKey={`${h.id}:${h.version}`}
              printFirst
              hideExport={splitActive || h.status === 'VOID'}
              exportActionRef={exportActionRef}
              exportLabel="导出银泰模版"
              exportDisabled={h.status === 'VOID'}
              exportDisabledReason="已作废单据不支持导出银泰模版"
              {...(canOutput && data ? {
                getDocument: () => transferDocumentOutput(data),
                exportWorkbook: async signal => {
                  const sig = AbortSignal.any([scope.signal, signal]);
                  const readOne = () => session.readViewedDetail({ parameters: { transferId: entityId('transfer', h.id) }, signal: sig, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: h.id });
                  const verify = (d: TransferDetailDto) => {
                    try { assertTransferDetailsUnchanged([{ documentId: h.id, version: h.version, number: h.number }], [d]); }
                    catch (stale) { p.onListChanged(); void runDetail(); throw stale; }
                  };
                  const latest = await readOne();
                  verify(latest);
                  const workbook = await createTransferYintaiWorkbook([latest], scope, yintaiReader, sig);
                  verify(await readOne());
                  return workbook;
                },
                onExportError: err => { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err); },
              } : {})}
              unavailableReason="请先保存当前修改后再导出或打印"
            />
          )}
        </AsyncLeaf>
        {h.status !== 'VOID' && (
          <DocumentLabelHeaderActions
            mode="PRICE_ONLY"
            priceTagLabel="打印吊牌"
            hideButtons={splitActive}
            openPriceTagRef={openPriceTagRef}
            documentNumber={h.number}
            lines={docLabelLines}
            disabled={busy || existingDirty}
            disabledReason="请先保存修改后再打印吊牌"
          />
        )}
      </span>
      {moreMenuItems.length > 0 && (
        <UiActionMenu
          label="更多"
          buttonType="secondary"
          items={moreMenuItems}
          disabled={busy}
          onSelect={key => {
            if (key === 'export') exportActionRef.current?.();
            else if (key === 'labels') openPriceTagRef.current?.();
            else if (key === 'history') setHistoryOpen(true);
            else if (key === 'void') setConfirm('VOID');
          }}
        />
      )}
      {hasRightPrimaryAction ? <span className="td-head-sep" aria-hidden="true" /> : null}
      {editing ? (
        <>
          {existingDirty ? (
            <UiButton disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => void handleSaveExisting()}>
              {busy && !preparing ? '保存中…' : '保存'}
            </UiButton>
          ) : null}
          <UiButton type="primary" disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => setConfirm('APPROVE')}>
            {preparing ? '处理中…' : existingDirty ? '保存并审核' : '审核'}
          </UiButton>
        </>
      ) : canEditDraft && h.status === 'DRAFT' ? (
        <>
          {!unsupportedEdit && <UiButton disabled={busy} onClick={() => { if (data) void beginEditExisting(data); }}>重试编辑</UiButton>}
          <UiButton type="primary" disabled={busy} onClick={() => setConfirm('APPROVE')}>审核</UiButton>
        </>
      ) : editable && h.status === 'APPROVED' && role !== 'SALESPERSON' ? (
        <UiButton disabled={busy} onClick={() => setConfirm('UNAPPROVE')}>弃审</UiButton>
      ) : null}
    </div>
  ) : null;

  const readOnlyTotals = useMemo<{ styles: number; totalQty: string | null }>(() => {
    if (!data) return { styles: 0, totalQty: '0' };
    const sections = transferMatrix(data);
    const styles = new Set(sections.flatMap(sec => sec.rows.map(r => r.current.productId))).size;
    const totalQty = sumRawQuantities(data.document.lines.map(l => l.quantity));
    return { styles, totalQty };
  }, [data]);

  const sidePanelNode: ReactNode = viewProduct ? (
    <ProductArchiveSidePanel
      key={viewProduct.productId}
      target={viewProduct}
      productReader={productReader}
      scope={scope}
      denied={denied}
      onClose={() => setViewProduct(null)}
    />
  ) : scanOpen ? (
    activeProposal && scanController ? (
      <AsyncLeaf load={loadScanner} scope={scope} label="扫码录入" close={stopScan}>
        {Scanner => (
          <Scanner
            inline
            controller={scanController}
            session={activeProposal}
            {...(h?.number ? { number: h.number } : {})}
            busy={busy}
            close={stopScan}
            onPendingChange={count => { scanPendingRef.current = count; setScanPendingCount(count); }}
          />
        )}
      </AsyncLeaf>
    ) : data ? (
      <TransferScanReadOnly inline detail={data} close={stopScan} />
    ) : null
  ) : undefined;

  const drawerFooter = (
    <div className="td-footer">
      <div className="td-footer-left">
        <strong className="td-footer-total">
          共 {activeProposal ? footerInfo.styles : readOnlyTotals.styles} 款 · 合计 {(activeProposal ? footerInfo.totalQty : readOnlyTotals.totalQty) ?? '—'} 件
        </strong>
        {!activeProposal && data ? <FullCategoryTags summary={data.categorySummary} /> : null}
      </div>
      <div className="td-footer-right">
        <span className="td-kbd-hint">
          {activeProposal ? 'Enter / Tab 跨码跳格 · Esc 逐层关闭' : '只读查看 · Esc 返回列表'}
        </span>
      </div>
    </div>
  );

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
          {notice || writeState.notice ? (
            <UiAlertBar tone="info" label="提示" onClose={() => setNotice('')}>
              {notice || writeState.notice}
            </UiAlertBar>
          ) : null}

          {['submitting', 'checking', 'replaying'].includes(writeState.write.phase) ? (
            <UiAlertBar
              tone="info"
              label="提交中"
              actions={<UiButton onClick={() => workspace.cancelWaiting()}>取消等待</UiButton>}
            >
              正在处理请求，请稍候…
            </UiAlertBar>
          ) : null}

          {writeState.write.phase === 'uncertain' && !recovery ? (
            <UiAlertBar
              tone="warning"
              label="待确认"
              actions={<UiButton type="primary" onClick={() => setRecovery(true)}>查看保存进度</UiButton>}
            >
              {writeState.notice ?? uncertainOperation.body}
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
                  重新读取单据
                </UiButton>
              }
            >
              {notice || '原操作已确认，当前单据尚需重新读取。'}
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
          <TransferV2ProposalBody
            proposal={activeProposal}
            options={p.options}
            busy={busy}
            {...(h?.number ? { docNumber: h.number } : {})}
            {...(h?.responsibleStaffId ? { retainedResponsible: { id: h.responsibleStaffId, name: data?.references.responsibleName ?? '—' } } : {})}
            {...((isCreate ? responsibleStaffCreate : workspace.responsibleStaff) ? { responsibleStaff: (isCreate ? responsibleStaffCreate : workspace.responsibleStaff)! } : {})}
            {...(isCreate ? { onResponsibleIntent: () => { session.proposal.touchResponsibleStaff(); defaultRequest.current?.abort(); } } : {})}
            fieldErrors={fieldErrors}
            rowErrors={rowErrors}
            onClearFieldError={k => setFieldErrors(prev => { const next = { ...prev }; delete next[k]; return next; })}
            onClearRowError={rk => setRowErrors(prev => { const next = { ...prev }; delete next[rk]; return next; })}
            viewProduct={viewProduct}
            onToggleViewProduct={toggleViewProduct}
            scanOpen={scanOpen}
            onToggleScan={toggleScan}
            onFooterChange={setFooterInfo}
          />
        ) : !data ? (
          detailState.error ? (
            <div style={{ padding: '24px 0' }}>
              <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => void runDetail()}>重试</UiButton>}>
                调拨单读取失败，请重试。
              </UiAlertBar>
            </div>
          ) : (
            <div className="nj-muted" style={{ padding: '32px 0', textAlign: 'center' }}>正在读取调拨单…</div>
          )
        ) : (
          <TransferReadBody
            data={data}
            activeRowKey={viewProduct?.rowKey ?? null}
            scanOpen={scanOpen}
            onToggleScan={toggleScan}
            onViewProduct={toggleViewProduct}
          />
        )}
      </UiDrawer>

      {writeState.write.phase === 'uncertain' && (
        recovery ? (
          <SaleDialog
            variant="transfer"
            title={uncertainOperation.title}
            close={() => setRecovery(false)}
            footer={
              <>
                <button type="button" className="btn" onClick={() => void recover(workspace.checkReceipt())}>{uncertainOperation.check}</button>
                <button type="button" className="btn primary" onClick={() => void recover(workspace.replayOriginal())}>{uncertainOperation.retry}</button>
              </>
            }
          >
            <p>{writeState.notice ?? uncertainOperation.body}</p>
          </SaleDialog>
        ) : null
      )}

      {confirm && h && (
        <ConfirmDialog
          variant="transfer"
          tone={confirm === 'VOID' ? 'danger' : 'normal'}
          title={{ APPROVE: '审核这张调拨单吗？', UNAPPROVE: '确认弃审这张调拨单吗？', VOID: '作废这张单吗？' }[confirm]}
          confirmLabel={{ APPROVE: editing && workspace.hasDirtyDraft ? '保存并审核' : '确认审核', UNAPPROVE: '确认弃审', VOID: '确认作废' }[confirm]}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void handleStatusConfirm()}
        >
          <p>{{
            APPROVE: editing && workspace.hasDirtyDraft ? '将先保存当前修改，随后库存会从调出仓转到调入仓。' : '审核后，库存会从调出仓转到调入仓。',
            UNAPPROVE: '弃审后两仓库存会撤回本次变动，单据将恢复为未审核并可直接修改。',
            VOID: `作废后，单据 ${h.number} 不能再修改或审核，但仍可查看。`,
          }[confirm]}</p>
        </ConfirmDialog>
      )}

      {discardOpen && (
        <ConfirmDialog
          variant="transfer"
          tone="danger"
          title={isCreate ? unsavedChanges.leaveTitle : unsavedChanges.discardTitle}
          cancelLabel="继续编辑"
          confirmLabel={isCreate ? '放弃并返回' : '放弃修改'}
          confirmDisabled={busy}
          onCancel={() => setDiscardOpen(false)}
          onConfirm={confirmDiscard}
        >
          <p>{isCreate ? unsavedChanges.leaveBody : unsavedChanges.discardBody}</p>
        </ConfirmDialog>
      )}

      {historyOpen && docId && session.reader.readHistory && (
        <AsyncLeaf load={loadHistory} scope={scope} label="操作历史" layout="modal" close={() => setHistoryOpen(false)}>
          {History => <History scope={scope} reader={{ readHistory: session.reader.readHistory! }} id={docId} close={() => setHistoryOpen(false)} denied={denied} />}
        </AsyncLeaf>
      )}
    </>
  );
}
