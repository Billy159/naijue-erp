import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, Trigger } from '@arco-design/web-react';
import { UiCheckbox } from '../../ui/index.ts';
import {
  computeVisibleTagCount,
  INVENTORY_POPUP_ALIGN,
  isAllCategoryTreeSelected,
  normalizeCategoryTreeIds,
  toggleCategoryTreeChild,
  toggleCategoryTreeParent,
  type CategoryTreeNode,
} from './preferences.ts';

export interface InventoryCategorySelectV2Props {
  readonly id?: string;
  readonly tree: readonly CategoryTreeNode[];
  readonly value: readonly string[];
  readonly onChange: (ids: readonly string[]) => void;
  readonly placeholder?: string;
}

function Caret({ open }: { open: boolean }) {
  return (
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
  );
}

function TreeCaret({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {expanded ? <path d="M2.5 4.25 6 7.75 9.5 4.25" /> : <path d="M4.25 2.5 7.75 6 4.25 9.5" />}
    </svg>
  );
}

export function InventoryCategorySelectV2({
  id: providedId,
  tree,
  value,
  onChange,
  placeholder = '全部分类',
}: InventoryCategorySelectV2Props) {
  const generatedId = useId();
  const id = providedId || `inv-cat-tree-${generatedId}`;
  const triggerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [triggerWidth, setTriggerWidth] = useState(220);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setTriggerWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const selectedSet = useMemo(() => new Set(value), [value]);
  const labelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const root of tree) {
      map.set(root.id, root.label);
      for (const child of root.children) map.set(child.id, child.label);
    }
    return map;
  }, [tree]);

  const term = search.trim().toLowerCase();
  const filteredTree = useMemo(() => {
    if (!term) return tree;
    const out: CategoryTreeNode[] = [];
    for (const root of tree) {
      const rootHit = root.label.toLowerCase().includes(term);
      const matchedChildren = rootHit
        ? root.children
        : root.children.filter(child => child.label.toLowerCase().includes(term));
      if (rootHit || matchedChildren.length > 0) {
        out.push({ ...root, children: matchedChildren });
      }
    }
    return out;
  }, [tree, term]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      const nextExpanded = new Set<string>();
      for (const root of tree) {
        if (root.children.some(child => selectedSet.has(child.id))) nextExpanded.add(root.id);
      }
      setExpanded(nextExpanded);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setSearch('');
    }
  };

  const toggleExpand = (rootId: string) => {
    setExpanded(old => {
      const next = new Set(old);
      if (next.has(rootId)) next.delete(rootId);
      else next.add(rootId);
      return next;
    });
  };

  const matchingTargetIds = useMemo(() => {
    if (!term) return tree.map(r => r.id);
    const ids: string[] = [];
    for (const root of filteredTree) {
      if (root.label.toLowerCase().includes(term)) ids.push(root.id);
      else for (const child of root.children) ids.push(child.id);
    }
    return ids;
  }, [term, tree, filteredTree]);

  const isFull = useMemo(() => isAllCategoryTreeSelected(value, tree), [value, tree]);

  const allMatchingCovered = useMemo(() => {
    if (!matchingTargetIds.length) return false;
    if (!term) return isFull;
    return filteredTree.every(root =>
      root.label.toLowerCase().includes(term)
        ? selectedSet.has(root.id)
        : root.children.every(child => selectedSet.has(root.id) || selectedSet.has(child.id)),
    );
  }, [matchingTargetIds, term, isFull, filteredTree, selectedSet]);

  const handleToggleAll = () => {
    if (!term) {
      onChange(isFull ? [] : tree.map(r => r.id));
      return;
    }
    if (allMatchingCovered) {
      let next = [...value];
      for (const root of filteredTree) {
        if (root.label.toLowerCase().includes(term)) {
          if (new Set(next).has(root.id)) next = [...toggleCategoryTreeParent(next, root.id, tree, false)];
        } else {
          for (const child of root.children) {
            const set = new Set(next);
            if (set.has(root.id) || set.has(child.id)) next = [...toggleCategoryTreeChild(next, root.id, child.id, tree, false)];
          }
        }
      }
      onChange(next);
      setSearch('');
      inputRef.current?.focus();
      return;
    }
    const merged = new Set(value);
    for (const targetId of matchingTargetIds) merged.add(targetId);
    onChange(normalizeCategoryTreeIds([...merged], tree, false));
    setSearch('');
    inputRef.current?.focus();
  };

  const selectedLabels = useMemo(() => value.map(idKey => labelMap.get(idKey) ?? idKey), [value, labelMap]);
  const visibleTagCount = useMemo(
    () => computeVisibleTagCount(selectedLabels, triggerWidth),
    [selectedLabels, triggerWidth],
  );
  const shownLabels = selectedLabels.slice(0, visibleTagCount);
  const hiddenCount = selectedLabels.length - shownLabels.length;

  const panel = (
    <div
      className="nj-select-panel inv-cat-panel"
      role="dialog"
      aria-label="商品分类选择"
      onMouseDown={e => e.preventDefault()}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          handleOpenChange(false);
          inputRef.current?.focus();
        }
      }}
    >
      <div className="nj-select-heading">
        <span>{term ? `匹配 ${filteredTree.length} 项` : `共 ${tree.length} 项`}</span>
        {filteredTree.length > 0 && (
          <Button type="text" size="mini" onClick={handleToggleAll}>
            {allMatchingCovered ? '取消全选' : '全选'}
          </Button>
        )}
      </div>
      <div className="nj-select-menu inv-cat-menu" role="tree" aria-label="商品分类列表">
        {filteredTree.length === 0 ? (
          <div className="inv-cat-empty">没有匹配的商品分类</div>
        ) : (
          filteredTree.map(root => {
            const hasChildren = root.children.length > 0;
            const isExpanded = Boolean(term) || expanded.has(root.id);
            const rootChecked = selectedSet.has(root.id);
            const rootIndeterminate = !rootChecked && root.children.some(child => selectedSet.has(child.id));
            return (
              <div key={root.id} className="inv-cat-group">
                <div className={`inv-cat-row${rootChecked ? ' is-selected' : ''}`}>
                  {hasChildren ? (
                    <button
                      type="button"
                      className="inv-cat-expand"
                      aria-label={(isExpanded ? '收起' : '展开') + root.label}
                      aria-expanded={isExpanded}
                      onClick={e => {
                        e.stopPropagation();
                        toggleExpand(root.id);
                      }}
                    >
                      <TreeCaret expanded={isExpanded} />
                    </button>
                  ) : (
                    <span className="inv-cat-expand-spacer" aria-hidden="true" />
                  )}
                  <UiCheckbox
                    checked={rootChecked}
                    indeterminate={rootIndeterminate}
                    onChange={() => {
                      onChange(toggleCategoryTreeParent(value, root.id, tree, false));
                      if (search) setSearch('');
                      inputRef.current?.focus();
                    }}
                  >
                    <span className="nj-choice">
                      <span title={root.label}>{root.label}</span>
                      {hasChildren ? <small>{root.children.length}</small> : null}
                    </span>
                  </UiCheckbox>
                </div>
                {hasChildren && isExpanded ? (
                  <div className="inv-cat-children" role="group">
                    {root.children.map(child => {
                      const inherited = rootChecked;
                      const childChecked = inherited || selectedSet.has(child.id);
                      return (
                        <div
                          key={child.id}
                          className={`inv-cat-row inv-cat-row--child${childChecked ? ' is-selected' : ''}`}
                        >
                          <UiCheckbox
                            checked={childChecked}
                            onChange={() => {
                              onChange(toggleCategoryTreeChild(value, root.id, child.id, tree, false));
                              if (search) setSearch('');
                              inputRef.current?.focus();
                            }}
                          >
                            <span className="nj-choice">
                              <span title={child.label}>{child.label}</span>
                              {inherited ? <small>随大类</small> : null}
                            </span>
                          </UiCheckbox>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <Trigger
      trigger="click"
      position="bl"
      className="nj-popup"
      classNames="nj-instant"
      duration={0}
      popupAlign={INVENTORY_POPUP_ALIGN}
      autoAlignPopupWidth
      escToClose
      popupVisible={open}
      onVisibleChange={handleOpenChange}
      popup={() => panel}
    >
      <div
        className={`nj-theme nj-filter-control inv-cat-control${open ? ' is-open' : ''}${search ? ' is-typing' : ''}${isFull && !search ? ' is-full' : ''}`}
        onMouseDown={e => {
          if (e.target !== inputRef.current) e.preventDefault();
        }}
      >
        <div ref={triggerRef} className="inv-cat-trigger">
          {!isFull && shownLabels.length > 0 ? (
            <div className="inv-cat-tags">
              {shownLabels.map((lbl, idx) => (
                <span key={value[idx]} className="inv-cat-tag" title={lbl}>
                  {lbl}
                </span>
              ))}
              {hiddenCount > 0 ? (
                <span className="nj-select-more" title={selectedLabels.join('、')}>
                  +{hiddenCount}
                </span>
              ) : null}
            </div>
          ) : null}
          <input
            id={id}
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="商品分类"
            aria-expanded={open}
            autoComplete="off"
            value={search}
            placeholder={isFull || shownLabels.length > 0 ? '' : open ? '搜索商品分类' : placeholder}
            onClick={e => {
              if (open) e.stopPropagation();
            }}
            onChange={e => {
              if (!open) handleOpenChange(true);
              setSearch(e.target.value);
            }}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault();
                handleOpenChange(false);
              } else if (e.key === 'ArrowDown' && !open) {
                e.preventDefault();
                handleOpenChange(true);
              } else if (e.key === 'Backspace' && !search && value.length > 0) {
                onChange(isFull ? [] : value.slice(0, -1));
              }
            }}
          />
          <Caret open={open} />
        </div>
        {isFull && !search ? <span className="nj-all-summary">{placeholder}</span> : null}
        {value.length > 0 && !search ? (
          <button
            type="button"
            className="nj-field-clear"
            aria-label="清空商品分类"
            title="清空商品分类"
            onMouseDown={e => e.preventDefault()}
            onClick={e => {
              e.stopPropagation();
              onChange([]);
            }}
          >
            ×
          </button>
        ) : null}
      </div>
    </Trigger>
  );
}
