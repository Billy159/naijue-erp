import type { ReactNode } from 'react';
import { Button, Dropdown, Input, Menu } from '@arco-design/web-react';
import type { RoleSubject } from '../../../../../packages/domain/src/roles.ts';
import type { UiNavigationGroup } from '../ui/shell.tsx';
import { UiAccountSummary } from '../ui/shell.tsx';
import { UiButton, UiModal } from '../ui/controls.tsx';
import { UiAlertBar } from '../ui/Drawer.tsx';
import { canAccessRoute } from './route-registry-core.ts';

export const BRAND_MARK = '杰';
export const BRAND_NAME = '杰威亚服饰';
export const BRAND_TITLE = '杰威亚服饰 ERP';
export const BRAND_SUBTITLE = '业务管理系统';

export const ROLE_LABELS: Readonly<Record<string, string>> = {
  ADMIN: '管理员',
  FINANCE: '财务人员',
  WAREHOUSE: '仓库人员',
  SALESPERSON: '营业员',
};

export interface NavGroupSpec {
  readonly key: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly items: readonly { readonly key: string; readonly label: string }[];
}

export const NAV_GROUPS: readonly NavGroupSpec[] = [
  {
    key: 'inventory',
    title: '库存管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="m3.3 7 8.7 5 8.7-5" />
        <path d="M12 22V12" />
      </svg>
    ),
    items: [
      { key: 'inventory', label: '库存状况表' },
      { key: 'dispatch-reference', label: '货品分析' },
      { key: 'transfer', label: '调拨单' },
      { key: 'purchase', label: '进货单' },
      { key: 'stocktake', label: '盘点单' },
      { key: 'replenish', label: '补货表' },
    ],
  },
  {
    key: 'sales',
    title: '销售管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
        <path d="M3 6h18" />
        <path d="M16 10a4 4 0 0 1-8 0" />
      </svg>
    ),
    items: [
      { key: 'sales', label: '销货单' },
      { key: 'sales-performance', label: '业绩报告' },
    ],
  },
  {
    key: 'finance',
    title: '财务管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect width="20" height="14" x="2" y="5" rx="2" />
        <line x1="2" x2="22" y1="10" y2="10" />
      </svg>
    ),
    items: [
      { key: 'finance/bookkeeping', label: '财务记账' },
      { key: 'finance/profit', label: '经营利润表' },
      { key: 'finance/reconciliation', label: '往来对账表' },
      { key: 'finance/accounts', label: '资金余额与流水' },
    ],
  },
  {
    key: 'products',
    title: '商品管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z" />
        <path d="M7 7h.01" />
      </svg>
    ),
    items: [
      { key: 'products', label: '商品信息' },
      { key: 'label-printing', label: '标签打印' },
    ],
  },
  {
    key: 'settings',
    title: '基础设置',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
      </svg>
    ),
    items: [
      { key: 'settings/stores', label: '营业厅与仓库' },
      { key: 'settings/parties', label: '往来单位' },
      { key: 'settings/staff', label: '员工与账号' },
      { key: 'settings/payments', label: '收款配置' },
      { key: 'settings/finance-categories', label: '费用与收入项目' },
    ],
  },
];

const EXPANDED_STORAGE_KEY = 'naijue:sidebar-expanded:v1';
const DEFAULT_EXPANDED_GROUPS = ['inventory', 'sales'];

export function filterNavGroupsForSubject(subject: RoleSubject | null): UiNavigationGroup[] {
  if (!subject) return [];
  return NAV_GROUPS
    .map(group => ({
      key: group.key,
      title: group.title,
      icon: group.icon,
      items: group.items.filter(item => canAccessRoute(item.key, subject)),
    }))
    .filter(group => group.items.length > 0);
}

export function findNavGroupKeyForItem(itemKey: string): string | null {
  const normalized = itemKey === 'product-categories'
    || itemKey === 'product-settings'
    || itemKey === 'barcode-schemes'
    ? 'products'
    : itemKey;
  for (const group of NAV_GROUPS) {
    if (group.items.some(item => item.key === normalized)) return group.key;
  }
  return null;
}

export function ensureNavGroupExpanded(keys: readonly string[], selectedKey: string): string[] {
  const groupKey = findNavGroupKeyForItem(selectedKey);
  if (!groupKey || keys.includes(groupKey)) return [...keys];
  return [...keys, groupKey];
}

export function readInitialExpandedNavGroups(selectedKey: string): string[] {
  let saved: string[] = DEFAULT_EXPANDED_GROUPS;
  try {
    const raw = sessionStorage.getItem(EXPANDED_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every(x => typeof x === 'string')) {
        const valid = new Set(NAV_GROUPS.map(g => g.key));
        saved = parsed.filter(k => valid.has(k));
      }
    }
  } catch { /* ignore */ }
  return ensureNavGroupExpanded(saved, selectedKey);
}

export function saveExpandedNavGroups(keys: readonly string[]): void {
  try {
    sessionStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify([...keys]));
  } catch { /* ignore */ }
}

export function formatRoleSummary(subject: RoleSubject): string {
  const roles = subject.roles && subject.roles.length > 0 ? subject.roles : [subject.role];
  return roles.map(r => ROLE_LABELS[r] ?? r).join(' / ');
}

export function UnifiedAccountFooter(p: {
  readonly name: string;
  readonly roleText: string;
  readonly onChangePassword: () => void;
  readonly onLogout: () => void;
}) {
  const displayName = p.name.trim();
  const accountMenu = (
    <Menu
      className="nj-theme nj-action-menu nj-account-action-menu"
      onClickMenuItem={key => {
        if (key === 'password') p.onChangePassword();
        else if (key === 'logout') p.onLogout();
      }}
    >
      <Menu.Item key="password">修改密码</Menu.Item>
      <Menu.Item key="logout" className="nj-action-menu__danger">退出登录</Menu.Item>
    </Menu>
  );

  return (
    <div className="nj-sidebar-footer">
      <div className="nj-sidebar-help-bar">
        <a
          href="/help/sales"
          target="_blank"
          rel="noopener noreferrer"
          className="nj-sidebar-help-link"
        >
          <span className="nj-sidebar-help-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
              <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
            </svg>
          </span>
          <span className="nj-sidebar-help-label">操作手册</span>
          <svg className="nj-sidebar-help-ext" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 17 17 7" />
            <path d="M8 7h9v9" />
          </svg>
        </a>
      </div>
      <UiAccountSummary
        avatar={Array.from(displayName)[0] ?? '员'}
        name={displayName}
        role={p.roleText}
        settingsTrigger={
          <Dropdown
            trigger="click"
            position="tr"
            triggerProps={{
              autoAlignPopupWidth: false,
              escToClose: true,
              popupAlign: { top: 8, bottom: 8 },
            }}
            droplist={accountMenu}
          >
            <Button
              type="text"
              className="nj-account-settings-btn"
              aria-label="账号设置"
            >
              设置
            </Button>
          </Dropdown>
        }
      />
    </div>
  );
}

export interface UnifiedPasswordFields {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmation: string;
}

export function UnifiedPasswordModal(p: {
  readonly visible: boolean;
  readonly busy: boolean;
  readonly fields: UnifiedPasswordFields;
  readonly error: string;
  readonly idPrefix?: string;
  readonly onFieldChange: (key: keyof UnifiedPasswordFields, value: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}) {
  const prefix = p.idPrefix ?? 'nj-pwd';
  return (
    <UiModal
      visible={p.visible}
      title="修改密码"
      width={420}
      className="nj-theme nj-v2-pwd-modal"
      onCancel={() => { if (!p.busy) p.onCancel(); }}
      footer={
        <>
          <UiButton disabled={p.busy} onClick={p.onCancel}>取消</UiButton>
          <UiButton type="primary" loading={p.busy} onClick={p.onSubmit}>确认修改</UiButton>
        </>
      }
    >
      <form
        className="nj-v2-login-form"
        onSubmit={e => {
          e.preventDefault();
          if (!p.busy) p.onSubmit();
        }}
      >
        {p.error ? <UiAlertBar tone="danger" label="提示">{p.error}</UiAlertBar> : null}
        <div className="nj-v2-login-field">
          <label htmlFor={`${prefix}-old`}>原密码</label>
          <Input.Password
            id={`${prefix}-old`}
            data-account-password="currentPassword"
            autoComplete="current-password"
            placeholder="请输入原密码"
            disabled={p.busy}
            value={p.fields.currentPassword}
            onChange={v => p.onFieldChange('currentPassword', v)}
          />
        </div>
        <div className="nj-v2-login-field">
          <label htmlFor={`${prefix}-new`}>新密码（至少 8 位）</label>
          <Input.Password
            id={`${prefix}-new`}
            data-account-password="newPassword"
            autoComplete="new-password"
            placeholder="请输入至少 8 位新密码"
            disabled={p.busy}
            value={p.fields.newPassword}
            onChange={v => p.onFieldChange('newPassword', v)}
          />
        </div>
        <div className="nj-v2-login-field">
          <label htmlFor={`${prefix}-confirm`}>确认新密码</label>
          <Input.Password
            id={`${prefix}-confirm`}
            data-account-password="confirmation"
            autoComplete="new-password"
            placeholder="请再次输入新密码"
            disabled={p.busy}
            value={p.fields.confirmation}
            onChange={v => p.onFieldChange('confirmation', v)}
          />
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </UiModal>
  );
}
