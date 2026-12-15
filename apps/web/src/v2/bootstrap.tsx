import './ui/style.css';
import './pages/replenish/replenish-mobile.css';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@arco-design/web-react';
import zhCN from '@arco-design/web-react/es/locale/zh-CN';
import { parseProductionHostConfiguration } from '../production-host/configuration.ts';
import { setDefaultLabelApiBase } from '../labels/api.ts';
import { createV2Session } from './app/runtime.ts';
import { V2App } from './app/V2App.tsx';

function clearStartupOverlay(): void {
  document.getElementById('nj-startup-shell')?.remove();
  document.getElementById('nj-startup-style')?.remove();
}

async function startV2App() {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('Missing #root element.');
  if (location.pathname.startsWith('/m/replenish/')) {
    const raw = location.pathname.slice('/m/replenish/'.length).split('/')[0] ?? '';
    let token = '';
    try { token = decodeURIComponent(raw); } catch { token = ''; }
    document.title = '杰威亚补货表';
    const { ReplenishMobileV2 } = await import('./pages/replenish/ReplenishMobileV2.tsx');
    clearStartupOverlay();
    createRoot(rootEl).render(
      <ConfigProvider locale={zhCN} size="default">
        <ReplenishMobileV2 token={token} />
      </ConfigProvider>,
    );
    return;
  }
  const el =
    document.getElementById('naijue-erp-v2-configuration')
    ?? document.getElementById('naijue-erp-production-configuration');
  if (!el?.textContent) throw new Error('Missing host configuration.');
  const payload = JSON.parse(el.textContent) as { configuration: unknown };
  const configuration = parseProductionHostConfiguration(payload.configuration, location.origin);
  if (location.protocol !== 'https:' || location.origin !== configuration.http.origin) {
    throw new TypeError('Production requires same-origin HTTPS.');
  }
  setDefaultLabelApiBase(configuration.http.basePath);
  const session = createV2Session({ ...configuration.http, fetch: globalThis.fetch.bind(globalThis) });
  clearStartupOverlay();
  createRoot(rootEl).render(
    <ConfigProvider locale={zhCN} size="default">
      <V2App session={session} configuration={configuration} />
    </ConfigProvider>,
  );
}

void startV2App().catch(() => {
  clearStartupOverlay();
  const rootEl = document.getElementById('root');
  if (rootEl) {
    rootEl.innerHTML = '<div style="padding:32px;text-align:center;color:#4e5969;font-size:13px">页面加载失败，请刷新重试。</div>';
  }
});
