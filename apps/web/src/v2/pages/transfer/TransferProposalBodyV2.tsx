import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CurrentFormProduct, CurrentFormSku, CurrentTransferWarehouse } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { isSalespersonOnly } from '../../../../../../packages/domain/src/roles.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import { entityId, quantity } from '../../../../../../packages/domain/src/values.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { DocumentResponsibleStaffCapability } from '../../../documents/responsible-capability.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { documentSpecOptions } from '../../../current-form/document-fit-default.ts';
import { transferProposalLineIdentity, transferProposalRowKey, type TransferPendingRow, type TransferProposalSession } from '../../../current-form/transfer-proposal.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar, UiButton, UiDatePicker, UiFilterInput, UiModal, UiProductPicker, UiSelect, UiSizeMatrix, UiWarehousePicker,
  type ProductChoice, type UiProductSearchPageResult, type UiSizeMatrixCellHint, type UiSizeMatrixRow, type UiSizeMatrixRowError, type UiSizeMatrixSection, type WarehouseOptions,
} from '../../ui/index.ts';
import {
  findMainWarehouseId, groupRetouchedImages, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince,
  isSameResponsibleHall, normalizeTransferQuantityInput, orderedResponsibleStaff,
} from './adapters.ts';
import { readCatalogProductDetailFast, useCatalogBootstrapSnapshot } from '../../ui/use-catalog-bootstrap.ts';
import type { V2ResponsibleStaffOption, V2TransferSession } from './session.ts';
import type {
  DocumentLabelLineInput as V2LabelLineInput,
  DocumentLabelModalRequest as LabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import type { ViewedProductTarget } from './TransferProductSidePanelV2.tsx';

const DEFAULT_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'].map(name => ({ id: name, name }));

export interface FieldErrors {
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


export function TransferProposalBodyV2(p: {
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
  const isSalesOnly = isSalespersonOnly(p.principal);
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
  const [undoRow, setUndoRow] = useState<{
    label: string;
    restore: () => boolean;
    identity?: ReturnType<typeof transferProposalLineIdentity> | undefined;
    groupId?: string | null | undefined;
  } | null>(null);
  const [restoreError, setRestoreError] = useState(false);
  useEffect(() => {
    setUndoRow(null);
    setRestoreError(false);
  }, [s, p.docNumber, p.busy]);
  useEffect(() => {
    if (!undoRow) return;
    const timer = window.setTimeout(() => setUndoRow(null), 5000);
    return () => window.clearTimeout(timer);
  }, [undoRow]);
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
      if (signal.aborted) return null;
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
        const scoped = isSalesOnly && p.principal.hallId ? f.filter(w => w.hallId === p.principal.hallId) : f;
        setFromList(scoped);
        const curDraft = s.getSnapshot().draft;
        if (!p.docNumber && scoped.length === 1 && !curDraft.from && curDraft.to?.id !== scoped[0]!.id) s.applyDefaultFromWarehouse(scoped[0]!, curDraft);
      }
      if (t) setToList(t);
      setWhError(hadErr);
    });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, p.denied, p.docNumber, p.principal.hallId, isSalesOnly, s, whRetry]);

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
    void p.session.current.readProducts({ context: { kind: 'TRANSFER' }, search: '', page: 1, pageSize: 20 }, signal, true)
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
  // Keep the deleted row's lookup targets stable until undo expires.
  const lookupIdentities = undoRow?.identity ? [...identities, undoRow.identity] : identities;
  const committedProductTargetsKey = JSON.stringify(
    [...new Map(lookupIdentities.map(id => [id.productId, id.sizeGroupId] as const)).entries()].sort((a, b) => a[0].localeCompare(b[0])),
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
      ...lookupIdentities.map(row => row.sizeGroupId),
      ...(undoRow?.groupId ? [undoRow.groupId] : []),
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

  const scopedFromList = isSalesOnly && p.principal.hallId ? fromList.filter(w => w.hallId === p.principal.hallId) : fromList;
  const fromOptions = useMemo<WarehouseOptions>(() => {
    const merged: readonly { id: string; name: string; hallId?: string; hallName?: string }[] =
      draft.from && !scopedFromList.some(w => w.id === draft.from!.id) ? [draft.from, ...scopedFromList] : scopedFromList;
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
  }, [fromList, draft.from, p.principal.hallId, isSalesOnly]);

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
  const staffScope = useMemo(() => (isSalesOnly && p.principal.hallId ? staffList.filter(st => st.hallId === p.principal.hallId) : staffList), [staffList, isSalesOnly, p.principal.hallId]);
  const staffChoices = useMemo(() => {
    const empId = p.session.currentEmployee.id, myHallId = p.principal.hallId;
    const inStaffList = Boolean(selectedResponsible && staffScope.some(st => st.id === selectedResponsible.id));
    const mapped = orderedResponsibleStaff(staffScope, { currentEmployeeId: empId, currentHallId: myHallId }).map(st => {
      const hallText = st.hallName?.trim() || '总部', recommended = isSameResponsibleHall(st, { currentEmployeeId: empId, currentHallId: myHallId });
      return { value: st.id, label: st.name, meta: hallText, search: `${st.name} ${hallText}${recommended ? ' 本厅 推荐' : ''}`, ...(recommended ? { badge: '本厅推荐' } : {}) };
    });
    return selectedResponsible && !inStaffList ? [{ value: selectedResponsible.id, label: selectedResponsible.name, meta: '已留存', search: selectedResponsible.name }, ...mapped] : mapped;
  }, [staffScope, selectedResponsible, p.session.currentEmployee.id, p.principal.hallId]);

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
      const res = await p.session.current.readProducts({ context: { kind: 'TRANSFER' }, search: term, page, pageSize: 20 }, signal, true);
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

  const catalogSnap = useCatalogBootstrapSnapshot(p.session.scope.identity.accountId);
  const showEntrySupplier = canViewProductSupplier(p.session.scope.identity);
  const showEntryYear = canViewProductYear(p.session.scope.identity);

  const readEntryProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    if (catalogSnap) {
      const fast = await readCatalogProductDetailFast(catalogSnap, id, p.productReader, p.session.scope, signal, showEntrySupplier, showEntryYear, groupRetouchedImages);
      if (fast) return fast;
    }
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
  }, [catalogSnap, p.productReader, p.session.scope, p.denied, showEntrySupplier, showEntryYear]);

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

  const deletePending = (row: TransferPendingRow) => {
    const restore = s.deleteRowWithUndo({ pendingId: row.id });
    if (!restore) return;
    setRestoreError(false);
    setUndoRow({ groupId: row.product.sizeGroupId, label: [row.product.code, row.product.name, row.color?.name, row.fit?.name].filter(Boolean).join(' / '), restore });
  };

  const deleteGroup = (key: string, label: string) => {
    const restore = s.deleteRowWithUndo({ group: key });
    if (!restore) return;
    setRestoreError(false);
    setUndoRow({ label, restore, identity: committedMap.get(key)?.identity });
  };

  const handleDeleteRow = (row: UiSizeMatrixRow) => {
    p.onClearRowError(row.key);
    const prow = pendingRowByKey.get(row.key);
    if (prow) {
      deletePending(prow);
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
                  const hit = staffScope.find(st => st.id === id) ?? (selectedResponsible?.id === id ? selectedResponsible : null);
                  if (hit) s.selectResponsibleStaff({ id: hit.id, name: hit.name });
                }}
              />
              {p.fieldErrors.responsible ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.responsible}</span> : null}
            </div>
          </div>
          <div className="td-meta-field td-col-4">
            <span className="td-meta-label">出库仓 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.from ? ' is-field-error' : ''}`}>
              {isSalesOnly && scopedFromList.length === 1 && draft.to?.id !== scopedFromList[0]!.id && (!draft.from || draft.from.id === scopedFromList[0]!.id) ? (
                <div className="td-ro-val" style={{ minHeight: 32, display: 'flex', alignItems: 'center' }} aria-label="出库仓">{(draft.from ?? scopedFromList[0])?.name ?? '—'}</div>
              ) : (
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
                  const wh = scopedFromList.find(w => w.id === id);
                  if (wh) s.selectWarehouseDirect('FROM', wh);
                }}
              />
              )}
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
        {undoRow && !p.busy ? (
          <UiAlertBar tone="info" actions={<UiButton style={{ height: 26 }} onClick={() => {
            if (undoRow.restore()) { setUndoRow(null); setRestoreError(false); } else setRestoreError(true);
          }}>撤回</UiButton>}>
            已删除「{undoRow.label}」（5 秒内可撤回）
          </UiAlertBar>
        ) : null}
        {restoreError ? <UiAlertBar tone="warning" onClose={() => setRestoreError(false)}>无法安全合并，请核对规格和数量。</UiAlertBar> : null}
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
            actions={<UiButton disabled={p.busy} onClick={() => deletePending(row)}>删除该商品</UiButton>}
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
                <UiButton disabled={p.busy} onClick={() => { void s.retryPendingRow(row.id); }}>重试</UiButton>
                <UiButton disabled={p.busy} onClick={() => deletePending(row)}>删除</UiButton>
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
                          deletePending(prow);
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
                  if (deleting.isPending) {
                    const row = pendingRowByKey.get(deleting.key);
                    if (row) deletePending(row);
                  } else deleteGroup(deleting.key, deleting.label);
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
