import React from 'react';
import { Button } from '@arco-design/web-react';

export interface UiAppShellProps { sidebar?: React.ReactNode; children: React.ReactNode; className?: string; }
export function UiAppShell({ sidebar, children, className = '' }: UiAppShellProps) {
  return <div className={`nj-theme nj-app-shell ${className}`}>{sidebar}{children}</div>;
}
export interface UiNavigationItem { key: string; label: string; badge?: { count: number; description: string }; href?: string; disabled?: boolean; }
export interface UiNavigationGroup { key: string; title: string; icon?: React.ReactNode; items: UiNavigationItem[]; }
export interface UiSidebarProps {
  brandMark: React.ReactNode; brandName: string; groups: UiNavigationGroup[];
  selectedKey: string; expandedGroups: string[]; onExpandedGroupsChange: (keys: string[]) => void;
  onNavigate?: (key: string) => void;
  onPrefetch?: (key: string) => void;
  getItemHref?: (key: string) => string;
  account?: React.ReactNode; label?: string;
}

export function shouldHandleSidebarClickAsSpa(event: {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly defaultPrevented?: boolean;
}): boolean {
  if (event.defaultPrevented) return false;
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function UiSidebar({ brandMark, brandName, groups, selectedKey, expandedGroups, onExpandedGroupsChange, onNavigate, onPrefetch, getItemHref, account, label = '主导航' }: UiSidebarProps) {
  return (
    <aside className="nj-theme nj-sidebar">
      <div className="nj-brand"><span>{brandMark}</span><strong>{brandName}</strong></div>
      <nav aria-label={label}>
        {groups.map(group => {
          const expanded = expandedGroups.includes(group.key);
          const current = group.items.some(item => item.key === selectedKey);
          return (
            <div key={group.key} className="nj-nav-group">
              <Button
                type="text"
                aria-expanded={expanded}
                className={`nj-nav-group-title ${current ? 'nj-nav-active-group' : ''}`}
                onClick={() => onExpandedGroupsChange(expanded ? expandedGroups.filter(key => key !== group.key) : [...expandedGroups, group.key])}
              >
                <span className="nj-nav-icon">{group.icon}</span>
                <strong>{group.title}</strong>
                <svg className="nj-nav-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: `rotate(${expanded ? 90 : 0}deg)` }} aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
              </Button>
              {expanded && (
                <div className="nj-nav-items">
                  {group.items.map(item => {
                    const href = !item.disabled ? (item.href ?? getItemHref?.(item.key)) : undefined;
                    const isCurrent = item.key === selectedKey;
                    const badge = item.badge && item.badge.count > 0 ? (
                      <span className="nj-nav-badge" title={item.badge.description} aria-label={item.badge.description} role="status">
                        <span aria-hidden="true">{item.badge.count > 99 ? '99+' : item.badge.count}</span>
                      </span>
                    ) : null;
                    if (href) {
                      return (
                        <a
                          key={item.key}
                          href={href}
                          className={`nj-nav-link${isCurrent ? ' nj-nav-current' : ''}`}
                          aria-current={isCurrent ? 'page' : undefined}
                          onMouseEnter={() => onPrefetch?.(item.key)}
                          onFocus={() => onPrefetch?.(item.key)}
                          onClick={event => {
                            if (!shouldHandleSidebarClickAsSpa(event)) return;
                            event.preventDefault();
                            onNavigate?.(item.key);
                          }}
                        >
                          {item.label}{badge}
                        </a>
                      );
                    }
                    return (
                      <Button
                        type="text"
                        key={item.key}
                        className={isCurrent ? 'nj-nav-current' : ''}
                        aria-current={isCurrent ? 'page' : undefined}
                        aria-disabled={item.disabled || !onNavigate}
                        onMouseEnter={() => { if (!item.disabled) onPrefetch?.(item.key); }}
                        onFocus={() => { if (!item.disabled) onPrefetch?.(item.key); }}
                        onClick={() => { if (!item.disabled) onNavigate?.(item.key); }}
                      >
                        {item.label}{badge}
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      {account}
    </aside>
  );
}
export interface UiAccountSummaryProps {
  avatar: React.ReactNode;
  name: string;
  role?: string;
  onSettings?: () => void;
  settingsTrigger?: React.ReactNode;
}
export function UiAccountSummary({ avatar, name, role, onSettings, settingsTrigger }: UiAccountSummaryProps) {
  return (
    <div className="nj-theme nj-sidebar-account">
      <span className="nj-account-avatar">{avatar}</span>
      <span className="nj-account-identity" title={role ? `${name} · ${role}` : name}>
        {name} {role && <span className="nj-muted">· {role}</span>}
      </span>
      {settingsTrigger ?? (
        <Button type="text" className="nj-account-settings-btn" aria-disabled={!onSettings} aria-label="账号设置" {...(onSettings ? { onClick: onSettings } : {})}>
          设置
        </Button>
      )}
    </div>
  );
}
