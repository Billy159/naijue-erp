import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { UiAppShell, UiSidebar, type UiNavigationGroup } from '../ui-assets/index.ts';

interface NavGroupSpec {
  readonly key: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly items: readonly { readonly key: string; readonly label: string }[];
}

const V2_NAV_GROUPS: readonly NavGroupSpec[] = [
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
      { key: 'product-categories', label: '商品分类' },
      { key: 'product-settings', label: '商品设置' },
      { key: 'barcode-schemes', label: '条码方案' },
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

function readVisibleHostRoutes(): ReadonlySet<string> | null {
  if (typeof document === 'undefined') return null;
  const links = document.querySelectorAll<HTMLAnchorElement>('.app > .sidebar a.nav.child[data-route]');
  if (!links.length) return null;
  const visible = new Set<string>();
  for (const link of links) {
    if (!link.hidden && link.dataset.route) visible.add(link.dataset.route);
  }
  return visible;
}

export function TransferV2Shell(p: {
  selectedKey?: string;
  onNavigate: (route: string) => void;
  children: ReactNode;
}) {
  const [expandedGroups, setExpandedGroups] = useState<string[]>(['inventory', 'sales']);
  const [visibleRoutes, setVisibleRoutes] = useState<ReadonlySet<string> | null>(() => readVisibleHostRoutes());

  useEffect(() => {
    setVisibleRoutes(readVisibleHostRoutes());
    const hostSidebar = document.querySelector('.app > .sidebar');
    if (!hostSidebar || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setVisibleRoutes(readVisibleHostRoutes()));
    obs.observe(hostSidebar, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    return () => obs.disconnect();
  }, []);

  const groups = useMemo<UiNavigationGroup[]>(() => {
    return V2_NAV_GROUPS
      .map(group => {
        const items = visibleRoutes
          ? group.items.filter(item => visibleRoutes.has(item.key))
          : group.items.filter(item => item.key !== 'stocktake');
        return { key: group.key, title: group.title, icon: group.icon, items };
      })
      .filter(group => group.items.length > 0);
  }, [visibleRoutes]);

  return (
    <div className="nj-transfer-v2-shell-root">
      <UiAppShell
        sidebar={
          <UiSidebar
            brandMark="奈"
            brandName="奈爵服饰"
            selectedKey={p.selectedKey ?? 'transfer'}
            expandedGroups={expandedGroups}
            onExpandedGroupsChange={setExpandedGroups}
            onNavigate={p.onNavigate}
            groups={groups}
            account={<div className="nj-sidebar-account-slot" aria-hidden="true" />}
          />
        }
      >
        {p.children}
      </UiAppShell>
    </div>
  );
}
