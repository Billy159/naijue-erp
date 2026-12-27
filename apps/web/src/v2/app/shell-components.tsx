import zhCN from '@arco-design/web-react/es/locale/zh-CN';
import { ConfigProvider, Button, Dropdown, Input, Menu } from '@arco-design/web-react';
import { UiAccountSummary } from '../ui/shell.tsx';
import { UiButton, UiModal } from '../ui/controls.tsx';
import { UiAlertBar } from '../ui/Drawer.tsx';

export { ConfigProvider, zhCN, Input };
export { ForcedPasswordScreen } from './ForcedPasswordScreen.tsx';
export { UiButton, UiCheckbox, UiModal, UiAlertBar } from '../ui/controls.tsx';
export { UiAppShell, UiSidebar } from '../ui/shell.tsx';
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
/** Regular settings dialog retains current-password verification; first login uses its standalone boundary. */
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
        {([
          ['currentPassword', 'old', '原密码', '请输入原密码', 'current-password'],
          ['newPassword', 'new', '新密码（至少 8 位）', '请输入至少 8 位新密码', 'new-password'],
          ['confirmation', 'confirm', '确认新密码', '请再次输入新密码', 'new-password'],
        ] as const).map(([key, suffix, label, placeholder, autoComplete]) => (
          <div className="nj-v2-login-field" key={key}>
            <label htmlFor={`${prefix}-${suffix}`}>{label}</label>
            <Input.Password id={`${prefix}-${suffix}`} data-account-password={key} autoComplete={autoComplete}
              placeholder={placeholder} disabled={p.busy} value={p.fields[key]} onChange={v => p.onFieldChange(key, v)} />
          </div>
        ))}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </UiModal>
  );
}
