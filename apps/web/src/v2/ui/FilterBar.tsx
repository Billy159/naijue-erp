import React, { useId, useState, type ReactNode } from 'react';
import { Button } from '@arco-design/web-react';
import { UiFilterActions, UiFilterDisclosure, UiFilterField, UiFilterGrid } from './filters.tsx';

export interface UiFilterBarField {
  /** Stable within its row. Forward the supplied id to the labelled control. */
  key: string;
  label: string;
  render: (id: string) => ReactNode;
  /** One active advanced field counts once, regardless of how many values it holds. */
  active?: boolean;
}

export interface UiFilterBarProps {
  actionHint?: ReactNode;
  fields: readonly UiFilterBarField[];
  advancedFields?: readonly UiFilterBarField[];
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onQuery: () => void;
  onReset: () => void;
  className?: string;
}

function renderRow(fields: readonly UiFilterBarField[], prefix: string) {
  return fields.map(({ key, label, render }) => {
    const id = `${prefix}-${key}`;
    return <UiFilterField key={key} label={label} htmlFor={id}>
      {render(id)}
    </UiFilterField>;
  });
}

/** One to five primary controls and up to five optional controls. The caller owns their values. */
export function UiFilterBar({
  actionHint, fields, advancedFields = [], expanded, onExpandedChange, onQuery, onReset, className,
}: UiFilterBarProps) {
  const instanceId = useId();
  const advancedId = `${instanceId}-advanced`;
  const [localExpanded, setLocalExpanded] = useState(false);
  const hasAdvanced = advancedFields.length > 0;
  const isOpen = hasAdvanced && (expanded ?? localExpanded);
  const columns = Math.min(6, Math.max(fields.length, advancedFields.length));

  function toggle(next: boolean) {
    if (expanded === undefined) setLocalExpanded(next);
    onExpandedChange?.(next);
  }

  return <UiFilterGrid expanded={isOpen} {...(className ? { className } : {})}
    gridClassName={`nj-filter-bar nj-filter-bar--${columns}`}>
    <div className={`nj-filter-line nj-filter-line--${Math.min(6, fields.length)}`}>
      {renderRow(fields, `${instanceId}-primary`)}
    </div>
    <UiFilterActions>
      {hasAdvanced && <UiFilterDisclosure expanded={isOpen} controlsId={advancedId}
        onExpandedChange={toggle} activeCount={advancedFields.filter(field => field.active).length} />}
      <Button type="primary" onClick={onQuery}>查询</Button>
      <Button onClick={onReset}>重置</Button>
    </UiFilterActions>
    {actionHint && <div role="status" className="nj-filter-hint">{actionHint}</div>}
    {hasAdvanced && <div id={advancedId} hidden={!isOpen}
      className={`nj-advanced-fields nj-filter-line nj-filter-line--${columns}`}>
      {renderRow(advancedFields, advancedId)}
    </div>}
  </UiFilterGrid>;
}
