import { useState, useSyncExternalStore } from 'react';
import { Input } from '@arco-design/web-react';
import type { V2Session } from './runtime.ts';
import { UiButton, UiAlertBar } from '../ui/controls.tsx';

/** A standalone boundary: no business shell, page, navigation or read scope is mounted. */
export function ForcedPasswordScreen({ auth }: { auth: V2Session['auth'] }) {
  const state = useSyncExternalStore(auth.subscribe, auth.getSnapshot, auth.getSnapshot);
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState(''), [error, setError] = useState('');
  const submit = async () => {
    if (auth.busy) return;
    if (password.length < 8) { setError('新密码至少 8 位'); return; }
    if (password === '12345678') { setError('新密码不能使用默认初始密码 12345678'); return; }
    if (password !== confirmation) { setError('两次输入的新密码不一致'); return; }
    setError(''); await auth.changeOwnPassword({newPassword: password});
  };
  return <main className="nj-theme nj-v2-forced-password">
    <section role="dialog" aria-modal="true" aria-labelledby="forced-password-title" className="nj-v2-forced-password-card">
      <h1 id="forced-password-title">请先修改初始密码</h1>
      <p>当前账号正在使用初始密码，为了您的账号与业务数据安全，请先设置自己的新密码后进入系统。</p>
      <form className="nj-v2-login-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
        {error || state.error ? <UiAlertBar tone="danger" label="提示">{error || state.error?.message}</UiAlertBar> : null}
        <div className="nj-v2-login-field"><label htmlFor="forced-new-password">新密码（至少 8 位）</label>
          <Input.Password id="forced-new-password" autoFocus autoComplete="new-password" value={password} onChange={setPassword} disabled={auth.busy} /></div>
        <div className="nj-v2-login-field"><label htmlFor="forced-confirm-password">确认新密码</label>
          <Input.Password id="forced-confirm-password" autoComplete="new-password" value={confirmation} onChange={setConfirmation} disabled={auth.busy} /></div>
        <UiButton type="primary" loading={auth.busy} onClick={() => void submit()}>确认修改并进入系统</UiButton>
        <button type="submit" hidden tabIndex={-1} />
        <UiButton disabled={auth.busy} onClick={() => void auth.logout()}>退出登录</UiButton>
      </form>
    </section>
  </main>;
}
