import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Select, Tag, type SelectProps } from '@arco-design/web-react';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { CatalogueSettingsCategory } from '../../../product-settings/colors/contracts.ts';
import type { ProductMaintenanceCandidateKind, ProductMaintenanceReader } from '../../../products/product-editor-contracts.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton } from '../../ui/index.ts';
import { isAccessDeniedError } from './adapters.ts';
import { PRODUCT_PRICE_FIELDS, resolveColorSwatchHex } from './routes-core.ts';

export type DrawerTab = 'main' | 'specs' | 'prices' | 'images';
export type MediaSubTab = 'retouched' | 'mobile';
export function ProductCodeCopy({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), generation = useRef(0);
  useEffect(() => () => { generation.current++; if (timer.current) clearTimeout(timer.current); }, []);
  return <button type="button" className={`nj-prod-copy-icon${copied ? ' is-copied' : ''}`} aria-label={copied ? '已复制款号' : '复制款号'} title={copied ? '已复制款号' : '复制款号'} onClick={() => {
    const gen = ++generation.current;
    void copyProductCode(code, (_msg, ok) => { if (!ok || gen !== generation.current) return; if (timer.current) clearTimeout(timer.current); setCopied(true); timer.current = setTimeout(() => setCopied(false), 1600); });
  }}>{copied ? <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg> : <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" /></svg>}</button>;
}
export function ProductField({ className, error, children }: { className: string; error: boolean; children: ReactNode }) {
  return <div className={`${className} nj-field-err-wrap${error ? ' is-field-error' : ''}`}>{children}{error ? <span role="alert" className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left">此项为必填，请补齐</span> : null}</div>;
}
export const PRICE_COLUMNS = [
  PRODUCT_PRICE_FIELDS.slice(0, 5).map((pf, i) => ({ ...pf, index: i + 1 })),
  PRODUCT_PRICE_FIELDS.slice(5).map((pf, i) => ({ ...pf, index: i + 6 })),
] as const;
export const POPUP_ALIGN = { bottom: 4, top: 4 } as const;

interface CascaderNode {
  value: string;
  label: string;
  children?: CascaderNode[];
}

export function buildCategoryCascaderOptions(rows: readonly CatalogueSettingsCategory[]): CascaderNode[] {
  const byId = new Map<string, CascaderNode>();
  for (const row of rows) byId.set(row.id, { value: row.id, label: row.name });
  const roots: CascaderNode[] = [];
  for (const row of rows) {
    const node = byId.get(row.id)!;
    if (row.parentId && byId.has(row.parentId)) {
      const parent = byId.get(row.parentId)!;
      (parent.children ??= []).push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export function resolveCategoryIdPath(rows: readonly CatalogueSettingsCategory[], targetId: string): string[] {
  if (!targetId) return [];
  const byId = new Map(rows.map(r => [r.id, r]));
  const path: string[] = [];
  let cur: string | null = targetId;
  while (cur && !path.includes(cur)) {
    path.unshift(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return path;
}

export function resolveCategoryNamePath(rows: readonly CatalogueSettingsCategory[], targetId: string): string[] {
  if (!targetId) return [];
  const byId = new Map(rows.map(r => [r.id, r]));
  const names: string[] = [];
  let cur: string | null = targetId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const hit = byId.get(cur);
    if (!hit) break;
    names.unshift(hit.name);
    cur = hit.parentId;
  }
  return names;
}

/* =========================================================
 * 远程搜索 + 滚动加载更多下拉（用于供应商单选 & 颜色/版型/季节多选）
 * 100% 复用 /v2/ nj-select 视觉与 nj-select-panel 弹层
 * ========================================================= */
export function RemoteCandidateSelect(p: {
  scope: ReadScope;
  reader: ProductMaintenanceReader;
  kind: ProductMaintenanceCandidateKind;
  mode: 'single' | 'multiple';
  ariaLabel: string;
  placeholder: string;
  value: string | readonly string[];
  labels: ReadonlyMap<string, string>;
  disabled?: boolean;
  refreshTick?: number;
  showColorSwatch?: boolean;
  showCode?: boolean;
  popupPosition?: 'bl' | 'br';
  onLabels: (pairs: readonly (readonly [string, string])[]) => void;
  onCodes?: (pairs: readonly (readonly [string, string | null])[]) => void;
  onChange: (next: string[]) => void;
  denied: (err: HttpQueryError) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<readonly { id: string; name: string; code: string | null }[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef('');

  const load = useCallback((q: string, nextPage: number, append: boolean) => {
    if (!p.scope.active) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    if (append) setLoadingMore(true);
    else setLoading(true);
    void p.reader.readCandidates({
      parameters: { kind: p.kind, search: q.trim(), page: nextPage, pageSize: 100 },
      signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: null,
    }).then(res => {
      if (signal.aborted) return;
      queryRef.current = q.trim();
      setPage(nextPage);
      setTotal(res.total);
      p.onLabels(res.items.map(it => [it.id, it.name] as const));
      p.onCodes?.(res.items.map(it => [it.id, it.code ?? null] as const));
      setItems(prev => {
        const mapped = res.items.map(it => ({ id: it.id, name: it.name, code: it.code ?? null }));
        if (!append) return mapped;
        const seen = new Set(prev.map(x => x.id));
        return [...prev, ...mapped.filter(x => !seen.has(x.id))];
      });
    }).catch(err => {
      if (!signal.aborted && isAccessDeniedError(err)) p.denied(err);
    }).finally(() => {
      if (abortRef.current === ac) {
        setLoading(false);
        setLoadingMore(false);
      }
    });
  }, [p.scope, p.reader, p.kind, p.onLabels, p.onCodes, p.denied]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
      return;
    }
    load('', 1, false);
    return () => {
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [open, load, p.refreshTick]);

  const hasMore = items.length < total;
  const optionMap = useMemo(() => {
    const map = new Map<string, string>();
    const selectedIds = Array.isArray(p.value) ? p.value : (p.value ? [p.value] : []);
    for (const id of selectedIds) map.set(id, p.labels.get(id) ?? id);
    for (const it of items) map.set(it.id, it.name);
    return map;
  }, [items, p.value, p.labels]);

  const isMulti = p.mode === 'multiple';
  return (
    <div className={`nj-theme nj-filter-control${p.showColorSwatch ? ' nj-prod-color-select' : ''}`}>
      <Select
        className={`nj-theme nj-select${isMulti ? ' nj-prod-multiselect' : ''}`}
        {...(isMulti ? { mode: 'multiple' as const } : {})}
        suffixIcon={
          <svg className={`nj-original-caret${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
          </svg>
        }
        {...(p.showColorSwatch ? { renderTag: (tag: Parameters<NonNullable<SelectProps['renderTag']>>[0]) => {
          const key = String(tag.value);
          if (key === '__arco_value_tag_placeholder' || !optionMap.has(key)) {
            return <Tag className="arco-select-tag" closable={false}>{tag.label}</Tag>;
          }
          const label = optionMap.get(key) ?? key;
          return <Tag className="arco-select-tag" closable={tag.closable} onClose={tag.onClose}><span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(label) }} aria-hidden="true" /><span>{label}</span></span></Tag>;
        } } : {})}
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
        disabled={Boolean(p.disabled)}
        allowClear
        showSearch={isMulti ? { retainInputValueWhileSelect: false } : true}
        filterOption={false}
        animation={false}
        loading={loading}
        value={(isMulti ? (p.value as readonly string[]) : ((p.value as string) || undefined)) as any}
        onVisibleChange={setOpen}
        onInputValueChange={(_val, reason) => {
          if (reason === 'optionChecked' && queryRef.current) {
            if (timerRef.current) clearTimeout(timerRef.current);
            load('', 1, false);
          }
        }}
        onSearch={(q, reason) => {
          if (reason && reason !== 'manual') return;
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => load(q, 1, false), 150);
        }}
        onPopupScroll={el => {
          if (!el || !hasMore || loading || loadingMore) return;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36) {
            load(queryRef.current, page + 1, true);
          }
        }}
        triggerProps={{
          className: 'nj-popup',
          classNames: 'nj-instant',
          duration: 0,
          popupAlign: POPUP_ALIGN,
          position: p.popupPosition ?? 'bl',
          autoAlignPopupWidth: true,
          autoAlignPopupMinWidth: true,
        }}
        dropdownMenuClassName="nj-select-menu"
        dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)' }}
        dropdownRender={menu => (
          <div className={isMulti ? 'nj-select-panel' : 'nj-select-panel nj-select-panel--single'}>
            {menu}
            {!loading && items.length > 0 && (hasMore || loadingMore) ? (
              <div className="nj-prod-select-foot">
                <span>{loadingMore ? '正在加载更多…' : `已显示 ${items.length} / ${total} 项`}</span>
                {hasMore && !loadingMore ? (
                  <UiButton type="text" onMouseDown={e => e.preventDefault()} onClick={() => load(queryRef.current, page + 1, true)}>
                    加载更多
                  </UiButton>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        renderFormat={(_opt, val) => optionMap.get(String(val ?? '')) ?? p.labels.get(String(val ?? '')) ?? String(val ?? '')}
        onChange={raw => {
          if (isMulti) {
            p.onChange(Array.isArray(raw) ? raw.map(String) : []);
          } else {
            p.onChange(raw ? [String(raw)] : []);
          }
        }}
      >
        {items.map(it => (
          <Select.Option key={it.id} value={it.id}>
            {p.showCode && it.code ? (
              <span className="nj-choice">
                {p.showColorSwatch ? (
                  <span className="nj-prod-color-cell">
                    <span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(it.name) }} aria-hidden="true" />
                    <span title={it.name}>{it.name}</span>
                  </span>
                ) : (
                  <span title={it.name}>{it.name}</span>
                )}
                <small>{it.code}</small>
              </span>
            ) : p.showColorSwatch ? (
              <span className="nj-prod-color-cell">
                <span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(it.name) }} aria-hidden="true" />
                <span title={it.name}>{it.name}</span>
              </span>
            ) : (
              it.name
            )}
          </Select.Option>
        ))}
      </Select>
    </div>
  );
}
