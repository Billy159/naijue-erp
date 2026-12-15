import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Select } from '@arco-design/web-react';
import type { CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton } from '../../ui/index.ts';
import type { V2SalesSession } from './session.ts';

/**
 * V2-native remote customer selector matching online ProposalReference behavior 1:1:
 * - Loads page 1 on open (or hall change) with backend recommendation flag
 * - Pins recommended customers (recommendationAvailability === 'AVAILABLE' && isRecommended) in a top OptGroup
 * - Supports server-side remote search (no 400-row cap) & scroll pagination
 * - Shows hallName on the right when no hall is selected
 * - Uses identical Arco Select + nj-theme/nj-select/nj-popup classes as UiSelect
 */
export function SalesCustomerSelectV2(p: {
  session: V2SalesSession;
  hallId: string | null;
  useListReferences?: boolean;
  value: CurrentSalesReferenceItem | null;
  disabled?: boolean;
  refreshing?: boolean;
  placeholder?: string;
  onSelect: (customer: CurrentSalesReferenceItem) => void;
  onClear?: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [recAvailable, setRecAvailable] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const reqSeqRef = useRef(0);
  const ctrlRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const itemByIdRef = useRef<Map<string, CurrentSalesReferenceItem>>(new Map());

  const fetchPage = useCallback(async (term: string, nextPage: number, append: boolean) => {
    const scope = p.session.scope;
    if (!scope.active) return;
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const seq = ++reqSeqRef.current;

    setLoading(true);
    setError(false);
    try {
      let nextItems: readonly CurrentSalesReferenceItem[];
      let exactTotal: bigint;
      let nextRecAvailable = false;
      if (p.useListReferences) {
        const res = await p.session.references.readReferences({
          parameters: { kind: 'customer', search: term, page: nextPage, pageSize: 20 },
          signal,
          identity: scope.identity,
          routeInstanceId: scope.routeInstanceId,
          entityId: null,
        });
        nextItems = res.items.map(row => ({
          id: row.id,
          name: row.label,
          code: null,
          hallId: null,
          hallName: null,
          paymentMethodId: null,
          paymentMethodName: null,
        }));
        exactTotal = BigInt(res.exactTotal);
      } else {
        const res = await p.session.current.readSalesReferences({
          kind: 'customer',
          hallId: p.hallId ? entityId('hall', p.hallId) : null,
          search: term,
          page: nextPage,
          pageSize: 20,
        }, signal);
        nextItems = res.items;
        exactTotal = res.exactTotal;
        nextRecAvailable = res.recommendationAvailability === 'AVAILABLE';
      }
      if (signal.aborted || seq !== reqSeqRef.current) return;
      setRecAvailable(nextRecAvailable);
      setPage(nextPage);
      setHasMore(BigInt(nextPage) * 20n < exactTotal && nextItems.length > 0);
      setItems(prev => {
        const merged = append ? [...prev, ...nextItems] : [...nextItems];
        const deduped = [...new Map(merged.map(row => [row.id, row])).values()];
        const map = new Map(itemByIdRef.current);
        for (const row of deduped) map.set(row.id, row);
        itemByIdRef.current = map;
        return deduped;
      });
    } catch (err) {
      if (signal.aborted || seq !== reqSeqRef.current) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        p.denied(err);
      } else {
        setError(true);
      }
    } finally {
      if (!signal.aborted && seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [p.session, p.hallId, p.useListReferences, p.denied]);

  // Reset cached list whenever hall or source changes; abort any in-flight request or debounce timer
  useEffect(() => {
    ctrlRef.current?.abort();
    ctrlRef.current = null;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    reqSeqRef.current++;
    setLoading(false);
    setItems([]);
    setRecAvailable(false);
    setPage(1);
    setHasMore(false);
    setError(false);
    if (open) void fetchPage(search, 1, false);
  }, [p.hallId, p.useListReferences]);

  useEffect(() => () => {
    ctrlRef.current?.abort();
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handleVisibleChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setSearch('');
      void fetchPage('', 1, false);
    } else {
      ctrlRef.current?.abort();
      ctrlRef.current = null;
      reqSeqRef.current++;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setLoading(false);
      setSearch('');
    }
  };

  const handleSearch = (nextTerm: string, reason?: string) => {
    if (reason && reason !== 'manual') return;
    setSearch(nextTerm);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void fetchPage(nextTerm, 1, false);
    }, 160);
  };

  const handleScroll = (el: Element) => {
    if (loading || !hasMore) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36) {
      void fetchPage(search, page + 1, true);
    }
  };

  const recommended = useMemo(
    () => (recAvailable ? items.filter(row => row.isRecommended === true) : []),
    [items, recAvailable],
  );
  const others = useMemo(
    () => (recommended.length > 0 ? items.filter(row => row.isRecommended !== true) : items),
    [items, recommended.length],
  );

  // Keep selected customer renderable even before opening dropdown
  if (p.value) itemByIdRef.current.set(p.value.id, p.value);

  const renderOption = (row: CurrentSalesReferenceItem) => {
    const meta = !p.hallId && row.hallName ? row.hallName : undefined;
    return (
      <Select.Option key={row.id} value={row.id}>
        <span className="nj-choice">
          <span title={row.name}>{row.name}</span>
          {recAvailable && row.isRecommended === true ? <span className="nj-choice-badge">推荐</span> : null}
          {meta ? <small>{meta}</small> : null}
        </span>
      </Select.Option>
    );
  };

  return (
    <Select
      value={(p.value?.id || undefined) as any}
      placeholder={p.placeholder ?? '选择客户'}
      disabled={Boolean(p.disabled)}
      allowClear={Boolean(p.onClear && !p.disabled)}
      showSearch
      filterOption={false}
      loading={Boolean(p.refreshing || (open && loading && items.length === 0))}
      animation={false}
      aria-label="客户"
      className="nj-theme nj-select"
      suffixIcon={
        <svg
          className={`nj-original-caret${open ? ' is-open' : ''}`}
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      }
      onVisibleChange={handleVisibleChange}
      onSearch={handleSearch}
      onPopupScroll={handleScroll}
      onChange={val => {
        if (!val) {
          p.onClear?.();
          return;
        }
        const hit = itemByIdRef.current.get(String(val));
        if (hit) p.onSelect(hit);
      }}
      renderFormat={(_option, val) => {
        const key = String(val ?? '');
        if (p.value?.id === key) return p.value.name;
        return itemByIdRef.current.get(key)?.name ?? key;
      }}
      notFoundContent={
        loading ? '正在查找客户…' : error ? '读取失败，请重试' : '没有匹配的客户'
      }
      triggerProps={{
        className: 'nj-popup',
        classNames: 'nj-instant',
        duration: 0,
        position: 'bl',
        autoAlignPopupWidth: false,
        autoAlignPopupMinWidth: true,
      }}
      dropdownMenuClassName="nj-select-menu"
      dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)', minWidth: 280 }}
      dropdownRender={menu => (
        <div className="nj-select-panel nj-select-panel--single">
          {menu}
          {error ? (
            <div className="sales-remote-select-foot">
              <span className="nj-muted">读取失败</span>
              <UiButton type="text" onMouseDown={e => e.preventDefault()} onClick={() => void fetchPage(search, 1, false)}>重试</UiButton>
            </div>
          ) : loading && items.length > 0 ? (
            <div className="sales-remote-select-foot"><span className="nj-muted">正在加载更多…</span></div>
          ) : null}
        </div>
      )}
    >
      {recommended.length > 0 ? (
        [
          <Select.OptGroup key="recommended" label="推荐客户">
            {recommended.map(renderOption)}
          </Select.OptGroup>,
          ...(others.length > 0
            ? [
                <Select.OptGroup key="all" label="全部客户">
                  {others.map(renderOption)}
                </Select.OptGroup>,
              ]
            : []),
        ]
      ) : (
        others.map(renderOption)
      )}
    </Select>
  );
}
