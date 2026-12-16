import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { entityId } from '../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../src/authentication/contracts.ts';
import { ReadContext } from '../src/loading/read-scope.ts';
import { validCreditLimitInput } from '../src/parties/response-validation.ts';
import type { ProductionHostConfiguration } from '../src/production-host/configuration.ts';
import { createStoreMaintenanceWorkspace, StoreMaintenanceController } from '../src/settings/stores/maintenance-controller.ts';
import { StaffSettingsController } from '../src/staff-settings/controller.ts';
import { PaymentSettingsController } from '../src/payment-settings/controller.ts';
import { resolveV2Hash } from '../src/v2/app/route-registry-core.ts';
import {
  allowedSettingsAuditModules, buildRolePermissionPreview, canWriteSettings, formatCreditLimit,
  inferLocationInitials, inferLocationRegion, readSettingsErrorMessage, resolveBinaryMultiFilter, SETTINGS_ROLES, sortByRegionOrder,
} from '../src/v2/pages/settings/settings-shared.ts';
import {
  formatFinanceCategoriesHash, formatPartiesHash, formatPaymentsHash, formatStoresHash,
  parseFinanceCategoriesHash, parsePartiesHash, parsePaymentsHash, parseStoresHash, SETTINGS_V2_ROUTE_SPECS,
} from '../src/v2/pages/settings/routes-core.ts';

function makePrincipal(
  role: 'ADMIN' | 'WAREHOUSE' | 'FINANCE' | 'SALESPERSON',
  roles?: readonly ('ADMIN' | 'WAREHOUSE' | 'FINANCE' | 'SALESPERSON')[],
): AuthenticationPrincipal {
  return {
    accountId: entityId('account', '00000000-0000-4000-8000-000000000001'),
    staffId: entityId('staff', '00000000-0000-4000-8000-000000000002'),
    loginName: role.toLowerCase(),
    staffName: `测试${role}`,
    role,
    roles: roles ?? [role],
    hallId: role === 'SALESPERSON' ? entityId('hall', '00000000-0000-4000-8000-000000000010') : null,
    authVersion: 1,
  };
}

function makeConfig(overrides?: Partial<ProductionHostConfiguration['routes']>): ProductionHostConfiguration {
  return {
    kind: 'naijue-erp-production-host',
    http: { origin: 'https://erp.example.com', basePath: '/api' },
    assets: { basePath: '/assets/' },
    session: { verifyOnMount: true },
    routes: {
      inventory: true, sales: true, transfers: true, staffSettings: true, paymentSettings: true,
      parties: { readOnly: false },
      storeSettings: { allowedTabs: ['stores', 'warehouses'], initialTab: 'stores', allowHallDirectoryRead: true },
      maintenance: { storeSettings: true, staffSettings: true, paymentSettings: true },
      ...overrides,
    },
  };
}

function makeScope() {
  return new ReadContext({ accountId: '00000000-0000-4000-8000-000000000001', sessionRevision: '1', permissionRevision: '1' }).createScope('test-v2-settings');
}

describe('V2 基础设置路由解析与注册', () => {
  it('解析 5 个主路由及历史兼容别名与 tab 参数', () => {
    const cases: readonly [string, string, unknown][] = [
      ['#settings/stores', 'settings/stores', { tab: 'stores' }],
      ['#settings/stores?tab=warehouses', 'settings/stores', { tab: 'warehouses' }],
      ['#settings/warehouses', 'settings/stores', { tab: 'warehouses' }],
      ['#settings/parties', 'settings/parties', { tab: 'CUSTOMER' }],
      ['#settings/parties?tab=SUPPLIER', 'settings/parties', { tab: 'SUPPLIER' }],
      ['#suppliers', 'settings/parties', { tab: 'SUPPLIER' }],
      ['#customers', 'settings/parties', { tab: 'CUSTOMER' }],
      ['#settings/staff', 'settings/staff', {}],
      ['#settings/accounts', 'settings/staff', {}],
      ['#settings/payments', 'settings/payments', { tab: 'methods' }],
      ['#settings/payments?tab=accounts', 'settings/payments', { tab: 'accounts' }],
      ['#settings/fundAccounts', 'settings/payments', { tab: 'accounts' }],
      ['#settings/finance-categories', 'settings/finance-categories', { tab: 'EXPENSE' }],
      ['#settings/finance-categories?tab=INCOME', 'settings/finance-categories', { tab: 'INCOME' }],
    ];
    for (const [hash, expectedKey, expectedState] of cases) {
      const resolved = resolveV2Hash(hash, SETTINGS_V2_ROUTE_SPECS);
      assert.equal(resolved.kind, 'v2', `hash ${hash} should resolve to v2`);
      assert.equal(resolved.entry.key, expectedKey);
      assert.deepEqual(resolved.routeState, expectedState);
    }
    assert.equal(formatStoresHash(parseStoresHash('#settings/warehouses')), '#settings/stores?tab=warehouses');
    assert.equal(formatPartiesHash(parsePartiesHash('#suppliers')), '#settings/parties?tab=SUPPLIER');
    assert.equal(formatPaymentsHash(parsePaymentsHash('#settings/fundAccounts')), '#settings/payments?tab=accounts');
    assert.equal(formatFinanceCategoriesHash(parseFinanceCategoriesHash('#settings/finance-categories?tab=INCOME')), '#settings/finance-categories?tab=INCOME');
  });
});

describe('V2 基础设置角色权限与审计隔离', () => {
  const byKey = new Map(SETTINGS_V2_ROUTE_SPECS.map(r => [r.key, r]));

  it('严格对齐线上各角色的页面访问权限', () => {
    const admin = makePrincipal('ADMIN'), warehouse = makePrincipal('WAREHOUSE'), finance = makePrincipal('FINANCE'), sales = makePrincipal('SALESPERSON');
    const warehouseAndFinance = makePrincipal('WAREHOUSE', ['WAREHOUSE', 'FINANCE']);
    for (const r of SETTINGS_V2_ROUTE_SPECS) assert.equal(r.canAccess(admin), true);
    assert.equal(byKey.get('settings/stores')!.canAccess(warehouse), true);
    assert.equal(byKey.get('settings/parties')!.canAccess(warehouse), true);
    assert.equal(byKey.get('settings/payments')!.canAccess(warehouse), true);
    assert.equal(byKey.get('settings/staff')!.canAccess(warehouse), false);
    assert.equal(byKey.get('settings/finance-categories')!.canAccess(warehouse), false);

    assert.equal(byKey.get('settings/stores')!.canAccess(finance), false);
    assert.equal(byKey.get('settings/parties')!.canAccess(finance), true);
    assert.equal(byKey.get('settings/payments')!.canAccess(finance), true);
    assert.equal(byKey.get('settings/staff')!.canAccess(finance), false);
    assert.equal(byKey.get('settings/finance-categories')!.canAccess(finance), true);

    for (const r of SETTINGS_V2_ROUTE_SPECS) assert.equal(r.canAccess(sales), false);
    assert.equal(byKey.get('settings/stores')!.canAccess(warehouseAndFinance), true);
    assert.equal(byKey.get('settings/finance-categories')!.canAccess(warehouseAndFinance), true);
    assert.equal(byKey.get('settings/staff')!.canAccess(warehouseAndFinance), false);
  });

  it('写权限开关与主机 readOnly 约束严格生效', () => {
    const cfg = makeConfig(), roCfg = makeConfig({ parties: { readOnly: true }, maintenance: { storeSettings: false, staffSettings: false, paymentSettings: false } });
    assert.equal(canWriteSettings(makePrincipal('ADMIN'), cfg, 'staff'), true);
    assert.equal(canWriteSettings(makePrincipal('WAREHOUSE'), cfg, 'staff'), false);
    assert.equal(canWriteSettings(makePrincipal('FINANCE'), cfg, 'stores'), false);
    assert.equal(canWriteSettings(makePrincipal('FINANCE'), cfg, 'payments'), true);
    assert.equal(canWriteSettings(makePrincipal('FINANCE'), cfg, 'finance-categories'), true);
    assert.equal(canWriteSettings(makePrincipal('WAREHOUSE'), cfg, 'finance-categories'), false);
    assert.equal(canWriteSettings(makePrincipal('ADMIN'), roCfg, 'parties'), false);
    assert.equal(canWriteSettings(makePrincipal('ADMIN'), roCfg, 'stores'), false);
    assert.equal(canWriteSettings(makePrincipal('ADMIN'), roCfg, 'staff'), false);
    assert.equal(canWriteSettings(makePrincipal('ADMIN'), roCfg, 'payments'), false);
  });

  it('审计日志模块白名单按角色隔离', () => {
    assert.equal(allowedSettingsAuditModules(makePrincipal('ADMIN')).includes('STAFF'), true);
    const wh = allowedSettingsAuditModules(makePrincipal('WAREHOUSE'));
    assert.equal(wh.includes('HALL') && !wh.includes('STAFF') && !wh.includes('ACCOUNT'), true);
    assert.deepEqual([...allowedSettingsAuditModules(makePrincipal('FINANCE'))].sort(), ['CUSTOMER', 'PAYMENT_ACCOUNT', 'PAYMENT_METHOD', 'SUPPLIER']);
    assert.deepEqual(allowedSettingsAuditModules(makePrincipal('SALESPERSON')), []);
  });
});

describe('地区排序口径与客户信用额度/角色权限预览', () => {
  it('按 本厅置顶 → 浙江 → 杭州多立方总仓 → 杭州其他 → 浙江其他 → 外省同省聚合 排序（复用 orderedWarehouses）', () => {
    const sample = [
      { id: '1', name: '合肥银泰仓' }, { id: '2', name: '舟山一百AMJ' },
      { id: '3', name: '杭州丁桥仓' }, { id: '4', name: '多立方总仓' }, { id: '5', name: '上海浦东仓' },
    ];
    const sorted = sortByRegionOrder(sample);
    assert.deepEqual(sorted.map(x => x.name), ['多立方总仓', '杭州丁桥仓', '舟山一百AMJ', '合肥银泰仓', '上海浦东仓']);
    const withOwnHall = sortByRegionOrder(sample, { employeeLocationId: '2' });
    assert.deepEqual(withOwnHall.map(x => x.name), ['舟山一百AMJ', '多立方总仓', '杭州丁桥仓', '合肥银泰仓', '上海浦东仓']);
    assert.equal(inferLocationRegion('多立方总仓').label, '浙江 · 杭州');
    assert.equal(inferLocationRegion('嵊州银泰厅').label, '浙江 · 绍兴');
  });

  it('客户信用额度格式化（无 ¥、千分位 + 2 位小数）与校验口径一致', () => {
    assert.equal(formatCreditLimit(null), '不限');
    assert.equal(formatCreditLimit('12000.5'), '12,000.50');
    assert.equal(formatCreditLimit('30000'), '30,000.00');
    assert.equal(validCreditLimitInput(''), true);
    assert.equal(validCreditLimitInput('5000.25'), true);
    assert.equal(validCreditLimitInput('-100'), false);
    assert.equal(validCreditLimitInput('12.345'), false);
  });

  it('二元多选筛选器映射与首字母检索口径准确且不回弹', () => {
    assert.deepEqual(resolveBinaryMultiFilter(['normal'], 'normal', 'disabled', 'all'), { next: 'normal', selectAll: false });
    assert.deepEqual(resolveBinaryMultiFilter(['disabled'], 'normal', 'disabled', 'all'), { next: 'disabled', selectAll: false });
    assert.deepEqual(resolveBinaryMultiFilter(['normal', 'disabled'], 'normal', 'disabled', 'all'), { next: 'all', selectAll: true });
    assert.deepEqual(resolveBinaryMultiFilter([], 'normal', 'disabled', 'all'), { next: 'all', selectAll: false });
    assert.deepEqual(resolveBinaryMultiFilter(['open', 'closed'], 'open', 'closed', ''), { next: '', selectAll: true });
    const dlf = inferLocationInitials('多立方总仓');
    assert.equal(dlf.includes('dlf') || dlf.includes('hz'), true, `expected dlf/hz initials, got: ${dlf}`);
    assert.equal(inferLocationInitials('杭州丁桥仓').includes('hz'), true);
  });

  it('员工角色权限预览实时反映多角色组合', () => {
    const salesOnly = buildRolePermissionPreview(['SALESPERSON']);
    assert.equal(salesOnly.find(r => r.module === '员工与账号管理')?.allowed, false);
    const salesAndFinance = buildRolePermissionPreview(['SALESPERSON', 'FINANCE']);
    assert.equal(salesAndFinance.find(r => r.module === '财务记账与经营利润表')?.allowed, true);
    assert.equal(salesAndFinance.find(r => r.module === '员工与账号管理')?.allowed, false);
  });
});

describe('表单校验、多角色营业厅规则、未保存离开拦截与审查回归守卫', () => {
  it('营业厅/仓库 workspace 放弃后 close 能清空引用避免编辑入口卡死', () => {
    const scope = makeScope();
    const ws = createStoreMaintenanceWorkspace({
      scope,
      client: { execute: async () => { throw new Error('unused'); }, receipt: async () => { throw new Error('unused'); } },
      newRequestKey: () => 'k1',
      writesEnabled: () => true,
      onAccessFailure: () => {},
    });
    const editor = ws.open('stores', null);
    assert.ok(editor);
    editor.update({ name: '杭州测试厅' });
    assert.equal(ws.canLeave(), false);
    editor.discard();
    ws.close('stores');
    assert.equal(ws.getSnapshot().stores, null);
    assert.equal(ws.canLeave(), true);
    ws.dispose();
    scope.dispose();
  });

  it('员工勾选营业员时必须填写所属营业厅，未改动密码时不标记改密意图', () => {
    const scope = makeScope();
    const record = {
      id: '00000000-0000-4000-8000-000000000099', name: '张小二', role: 'WAREHOUSE', roles: ['WAREHOUSE'],
      hall: null, contact: '13800001111', employmentStatus: '在职', version: 3,
      account: { id: '00000000-0000-4000-8000-000000000098', staffId: '00000000-0000-4000-8000-000000000099', loginName: 'zhangxiaoer', loginEnabled: true, version: 2, loginPassword: 'Password123' },
    };
    const ctrl = new StaffSettingsController(scope, record, SETTINGS_ROLES);
    assert.equal(ctrl.getSnapshot().passwordIntent, false);
    ctrl.update({ roles: ['WAREHOUSE', 'SALESPERSON'] });
    assert.ok(ctrl.validate(false).hall);
    assert.equal(ctrl.getSnapshot().passwordIntent, false);
    assert.equal(ctrl.requestClose(), false);
    assert.equal(ctrl.getSnapshot().closePrompt, true);
    assert.equal(ctrl.discard(), true);
    scope.dispose();
  });

  it('资金账户未选所属收款方式拦截校验，且支持未保存拦截', () => {
    const scope = makeScope();
    const ctrl = new PaymentSettingsController(scope, 'accounts', null);
    ctrl.update({ name: '招商银行对公户' });
    assert.ok(ctrl.validate().method);
    assert.equal(ctrl.requestClose(), false);
    assert.equal(ctrl.getSnapshot().closePrompt, true);
    assert.equal(ctrl.discard(), true);
    const storeCtrl = new StoreMaintenanceController(scope, 'stores', null);
    storeCtrl.update({ name: '测试' });
    assert.equal(storeCtrl.canLeave(), false);
    assert.equal(storeCtrl.discard(), true);
    scope.dispose();
  });

  it('静态守卫：零墨绿色、复用 V2 标准组件（带标题筛选/调拨单同款抽屉/固定操作列/无裸控件）、留优去繁与防复发', () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    const css = read('../src/v2/pages/settings/settings.css');
    const shell = read('../src/v2/pages/settings/SettingsShell.tsx');
    assert.equal(/#0f5e54|#fff7f7/i.test(css), false, 'Must use CSS variables instead of hardcoded #0F5E54 or #fff7f7');
    assert.equal(/nj-settings-rail|nj-settings-city-chip|nj-settings-copy-btn|nj-settings-ref-|nj-settings-segment|nj-settings-switch-row|nj-settings-readonly|nj-settings-link-danger|nj-settings-perm-row|nj-settings-role-grid/.test(css), false, 'Must reuse v2/ui components, Arco Tabs, UiDescriptions, pure-white role row, and Drawer.css classes');
    assert.equal(css.includes('.nj-settings-noclear .arco-input-clear-icon') && css.includes('.nj-settings-drawer-code') && css.includes('.nj-settings-drawer-foot') && css.includes('.nj-settings-sticky-staff') && css.includes('.nj-settings-drawer .td-head-left { flex-wrap: nowrap; min-width: 0; }'), true, 'Must preserve Arco input wrapper, enforce single-line drawer header, and define drawer footer & staff sticky action styles');
    assert.equal(shell.includes('../../ui/tokens'), false, 'SettingsShell must not import private ui/tokens.ts');
    assert.equal(shell.includes('<UiFilterBar') && shell.includes('advancedFields:') && shell.includes('<UiDateRange') && shell.includes('footer={null}'), true, 'SettingsAuditDrawerV2 must keep UiFilterBar, UiDateRange, and footer={null}');
    assert.equal(shell.includes('SettingsBinaryMultiFilter') && shell.includes('SettingsInstantFilterBar') && shell.includes('useSettingsNotice') && shell.includes('useDebouncedCallback') && shell.includes('useSettingsDirectoryState'), true, 'SettingsShell must provide multi-select binary filter, instant filter bar, notice hook, debounce hook, and stateful directory hook');
    assert.equal(shell.includes('target?: SettingsAuditTarget') && shell.includes('onViewAudit?:') && shell.includes('autoFocusFirst?:') && shell.includes('code?: string') && shell.includes('onPopupScroll=') && shell.includes('正在加载更多…') && shell.includes('没有匹配的客户') && shell.includes('nj-settings-drawer-foot'), true, 'SettingsShell must support single-record audit target, auto-focus, header code, bottom drawer footer, and SalesCustomerSelectV2-parity remote customer scroll');
    assert.equal(shell.includes('secondaryAction') || shell.includes('已加载全部') || shell.includes('[...map.values()].map'), false, 'SettingsShell must not place toggle button in drawer header, render permanent customer count footer, or pin selected customer into remote search options');
    assert.equal(shell.includes('footerLeft'), false, 'SettingsEditorDrawer must not expose DB version footer bar');
    assert.equal(shell.includes('td-head-actions') && shell.includes('nj-field-err-wrap') && shell.includes('nj-original-caret') && shell.includes('<form'), true, 'SettingsShell must reuse Drawer.css validation classes, keep caret parity, and support Enter submit');
    assert.equal(shell.includes('SettingsSplitWorkbench') || shell.includes('SettingsReferenceSelect') || shell.includes('SettingsObjectAuditCard'), false, 'Must not reintroduce generic split workbench, hand-rolled reference select, or per-edit mini audit sidebar');
    assert.equal(read('../src/v2/app/registry.ts').includes('SETTINGS_V2_ROUTES'), true);
    assert.equal(SETTINGS_V2_ROUTE_SPECS.length, 5);

    const flatPages = ['StoresPageV2.tsx', 'PartiesPageV2.tsx', 'StaffPageV2.tsx', 'PaymentsPageV2.tsx'] as const;
    for (const file of flatPages) {
      const src = read(`../src/v2/pages/settings/${file}`);
      assert.equal(src.includes('<UiFilterRegion') && src.includes('<SettingsInstantFilterBar'), true, `${file} must use UiFilterRegion + SettingsInstantFilterBar for instant-apply labeled filters`);
      assert.equal(src.includes('<SettingsBinaryMultiFilter') && src.includes('defaultModule=') && src.includes('useSettingsNotice') && src.includes('onViewAudit='), true, `${file} must use multi-select status filter, defaultModule + single-record audit, and success notice`);
      assert.equal(src.includes('nj-settings-tree'), false, `${file} must stay flat without a secondary left tree`);
    }
    const financeSrc = read('../src/v2/pages/settings/FinanceCategoriesPageV2.tsx');
    assert.equal(financeSrc.includes('nj-settings-tree') && financeSrc.includes('nj-settings-tree-body') && financeSrc.includes('nj-settings-tree-foot') && financeSrc.includes('<UiFilterField') && financeSrc.includes('useSettingsNotice') && financeSrc.includes('readSettingsErrorMessage'), true, 'FinanceCategoriesPageV2 must keep the left profit-statement tree with aligned 44px footer, labeled filter field, auto-dismissing notice, and unified read error message');
    assert.equal(financeSrc.includes("label={r.enabled ? '正常' : '历史停用'}") && financeSrc.includes("label={editing.enabled ? '正常' : '历史停用'}"), true, 'FinanceCategoriesPageV2 status tags must use 正常 consistently with other settings pages');
    assert.equal(financeSrc.includes('全部利润表大类') || financeSrc.includes('含 ${disabledList.length} 项历史停用'), false, 'FinanceCategoriesPageV2 must not duplicate profit-group dropdown or footer disabled count');
    assert.equal(/const switchView[^\n]*setShowDisabled\(false\)/.test(financeSrc), false, 'FinanceCategoriesPageV2 must preserve showDisabled when switching categories in the tree');
    const sharedSrc = read('../src/v2/pages/settings/settings-shared.ts');
    assert.equal(sharedSrc.includes("from '../../ui/warehouse-order.ts'") && sharedSrc.includes('orderedWarehouses('), true, 'settings-shared must reuse orderedWarehouses from v2/ui/warehouse-order.ts');
    assert.equal(read('../src/v2/ui/Drawer.tsx').includes('useDrawerFocusReturn'), true, 'UiDrawer must restore trigger focus when drawers close');
    const partiesSrc = read('../src/v2/pages/settings/PartiesPageV2.tsx');
    assert.equal(partiesSrc.includes('nj-settings-credit-col') && css.includes('.nj-settings-credit-col') && css.includes('padding-right: 28px'), true, 'PartiesPageV2 must provide >=24px spacing between right-aligned credit limit and status');
    assert.equal(css.includes('.nj-settings-tree-foot') && css.includes('width: 92px; min-width: 92px;'), true, 'settings.css must align left tree footer and tighten double-action sticky column to 92px');
    const staffSrc = read('../src/v2/pages/settings/StaffPageV2.tsx');
    assert.equal(staffSrc.includes('principal.hallId') && !staffSrc.includes('useWarehouseHistory'), true, 'StaffPageV2 must pass principal.hallId for hall ordering without recent-used section');
    assert.equal(staffSrc.includes('当前角色权限预览') && staffSrc.includes('nj-settings-role-row') && staffSrc.includes('查看明细') && staffSrc.includes('收起明细') && staffSrc.includes('nj-settings-sticky-staff'), true, 'StaffPageV2 must use pure-white horizontal role row, collapsible permission preview, and wider staff action column');
    assert.equal(staffSrc.includes('<SettingsField title="所属营业厅" required error=') && staffSrc.includes('nj-settings-noclear'), true, 'StaffPageV2 must enforce mandatory 所属营业厅 and hide clear icon on password via CSS without breaking wrapper padding');
    assert.equal(staffSrc.includes('value="未开通"'), false, 'StaffPageV2 must use checkbox onboarding instead of a fake disabled 未开通 input box');
    assert.equal(partiesSrc.includes('没打开，填好的内容还在'), false, 'PartiesPageV2 must use unified read error copy');
    const storesSrc = read('../src/v2/pages/settings/StoresPageV2.tsx');
    assert.equal(storesSrc.includes('hallWarehouses.loaded') && storesSrc.includes('principal.hallId') && !storesSrc.includes('useWarehouseHistory'), true, 'StoresPageV2 must guard empty-warehouse help text and pass principal.hallId without recent-used section');
    assert.equal(readSettingsErrorMessage({ kind: 'not-found', status: 404 }), '找不到这条资料，可能已被移除。');
    assert.equal(readSettingsErrorMessage({ kind: 'http', status: 500 }), '服务器临时繁忙，请稍后重试。');
    assert.equal(readSettingsErrorMessage({ kind: 'server', status: 500 }), '服务器临时繁忙，请稍后重试。');
    assert.equal(readSettingsErrorMessage({ kind: 'network', status: null }), '网络连接中断，请检查网络后重试。');

    const allPages = [...flatPages, 'FinanceCategoriesPageV2.tsx'] as const;
    for (const file of allPages) {
      const src = read(`../src/v2/pages/settings/${file}`);
      assert.equal(src.includes('nj-sticky-action-th') && src.includes('nj-sticky-action-td'), true, `${file} must use sticky right action column classes nj-sticky-action-th/td`);
      assert.equal(src.includes('onRowClick=') && src.includes('shouldIgnoreRowClick()'), true, `${file} must open drawer on row click while ignoring text drag-selection`);
      assert.equal(src.includes('variant="number"'), false, `${file} must render clean dark text on primary name column instead of bright-blue document-number links`);
      assert.equal(src.includes('allowClear={false}'), false, `${file} must not pass allowClear={false} to UiFilterInput (breaks .arco-input-inner-wrapper padding & error border)`);
      assert.equal(src.includes('版本 v') || src.includes('td-ro-val'), false, `${file} must not leak DB version footer or naked td-ro-val rows inside editable drawers`);
      assert.equal(src.includes('查看'), true, `${file} must support read-only 查看 action`);
      assert.equal(/from\s*'@arco-design\/web-react'/.test(src), false, `${file} must reuse v2/ui components instead of importing bare Arco controls`);
    }
    for (const file of ['StoresPageV2.tsx', 'PartiesPageV2.tsx', 'PaymentsPageV2.tsx'] as const) {
      const src = read(`../src/v2/pages/settings/${file}`);
      assert.equal(src.includes('确认停用') && src.includes('确认恢复') && src.includes('状态已更新'), true, `${file} must provide row-end toggle with confirmation modal and already-transitioned guard`);
      assert.equal(src.includes('title="使用状态"') || src.includes('secondaryAction='), false, `${file} must keep toggle at row-end only (no drawer header toggle or duplicate status dropdown)`);
    }

    // 防止分 tab 页再次退化为仅依赖 initialRoute.tab（导致浏览器后退不同步）
    for (const file of ['StoresPageV2.tsx', 'PartiesPageV2.tsx', 'PaymentsPageV2.tsx', 'FinanceCategoriesPageV2.tsx']) {
      const src = read(`../src/v2/pages/settings/${file}`);
      assert.equal(/\[initialRoute\.tab\b/.test(src), false, `${file} must depend on [initialRoute], not [initialRoute.tab]`);
    }
    // 防止 SettingsCustomerSelect 关后卡 loading 或非手动搜索发请求，以及目录刷新与浏览器后退状态残留
    assert.equal(shell.includes("reason !== 'manual'") && shell.includes('setLoading(false)'), true, 'SettingsCustomerSelect must guard onSearch reason and reset loading on close');
    assert.equal(financeSrc.includes('initialRoute.tab !== tabRef.current'), true, 'FinanceCategoriesPageV2 must close drawer & reset filters when initialRoute.tab changes');
    // 防止 StoresPageV2 漏传 maintenance 或错误重试旧查询参数
    assert.equal(read('../src/v2/pages/settings/StoresPageV2.tsx').includes('maintenance: { workspace, directory }'), true);
    assert.equal(read('../src/v2/pages/settings/StoresPageV2.tsx').includes('onClick={() => run(activeQuery)}>重试'), true);
    // 防止 forceDiscard 遗漏 workspace.close
    assert.equal(read('../src/v2/pages/settings/StoresPageV2.tsx').includes("workspace.close('stores')"), true);
    assert.equal(read('../src/v2/pages/settings/StaffPageV2.tsx').includes('workspace.close()'), true);
    assert.equal(read('../src/v2/pages/settings/PaymentsPageV2.tsx').includes("workspace.close('methods')"), true);

    const assertOrdered = (file: string, tokens: readonly string[]) => {
      const src = read(`../src/v2/pages/settings/${file}`);
      let pos = -1;
      for (const token of tokens) {
        const next = src.indexOf(token, pos + 1);
        assert.ok(next > pos, `${file} missing or out-of-order token: ${token}`);
        pos = next;
      }
    };
    assertOrdered('StoresPageV2.tsx', ["header: '名称'", "header: '默认零售客户'", "header: '默认出库仓'", "header: '状态'", "header: '操作'"]);
    assertOrdered('PartiesPageV2.tsx', ["header: '名称'", "header: '编码'", "header: '客户价格等级'", "header: '销售信用额度'", "header: '状态'", "header: '操作'"]);
    assertOrdered('StaffPageV2.tsx', ["header: '姓名'", "header: '登录账号'", "header: '登录密码'", "header: '角色'", "header: '所属营业厅'", "header: '员工状态'", "header: '登录权限'", "header: '操作'"]);
    assertOrdered('PaymentsPageV2.tsx', ["header: '所属收款方式'", "header: '状态'", "header: '操作'"]);
    assertOrdered('FinanceCategoriesPageV2.tsx', ["header: '编码'", "header: '项目名称'", "header: '状态'", "header: '说明'", "header: '操作'"]);
  });
});

describe('首次改密边界与员工复制交互', () => {
  it('强制改密在业务 shell 挂载前独立返回，不提供取消或关闭入口', () => {
    const app = readFileSync('apps/web/src/v2/app/V2App.tsx', 'utf8');
    const screen = readFileSync('apps/web/src/v2/app/ForcedPasswordScreen.tsx', 'utf8');
    assert.match(app, /mustChangePassword === true \? <ForcedPasswordScreen[^\n]+: <UnrestrictedV2App/);
    assert.doesNotMatch(screen, /onCancel|onClose|createScope|session\.reads|currentPassword/);
    for (const text of ['请先修改初始密码', '确认修改并进入系统', '退出登录', "password === '12345678'", 'password.length < 8']) assert.ok(screen.includes(text));
  });
  it('三列使用独立复制键、可访问图标和固定尺寸 hover/focus/touch 样式', () => {
    const page = readFileSync('apps/web/src/v2/pages/settings/StaffPageV2.tsx', 'utf8');
    const css = readFileSync('apps/web/src/v2/pages/settings/settings.css', 'utf8');
    for (const field of ['name', 'loginName', 'loginPassword']) assert.ok(page.includes(`copyCell(r, '${field}'`));
    assert.match(page, /\$\{r.id\}:\$\{field\}/); assert.match(page, /1600/);
    assert.match(page, /width="14" height="14"/); assert.match(page, /aria-label=\{copied/);
    assert.match(css, /width: 22px; height: 22px/); assert.match(css, /:focus-visible/); assert.match(css, /@media \(hover: none\)/);
  });
  it('clipboard succeeds, and denied/missing clipboard falls back without leaving a textarea', async () => {
    const {copyStaffText} = await import('../src/v2/pages/settings/staff-copy.ts');
    const jsdomModule = 'jsdom';
    const {JSDOM} = await import(jsdomModule);
    const dom = new JSDOM('<button id="focus">focus</button>');
    const keys = ['navigator', 'document', 'HTMLElement'] as const;
    const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    let copied = '', fallback = 0;
    try {
      Object.defineProperty(globalThis, 'document', {configurable: true, value: dom.window.document});
      Object.defineProperty(globalThis, 'HTMLElement', {configurable: true, value: dom.window.HTMLElement});
      Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {clipboard: {async writeText(text: string) {copied = text;}}}});
      dom.window.document.execCommand = () => {fallback++; return true;};
      await copyStaffText('姓名'); assert.equal(copied, '姓名'); assert.equal(fallback, 0);
      Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {clipboard: {async writeText() {throw Error('denied');}}}});
      await copyStaffText('登录账号'); assert.equal(fallback, 1);
      Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {}});
      await copyStaffText('登录密码'); assert.equal(fallback, 2);
      assert.equal(dom.window.document.querySelector('textarea'), null);
    } finally {
      keys.forEach((key, i) => { const descriptor = previous[i]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
      dom.window.close();
    }
  });
});
