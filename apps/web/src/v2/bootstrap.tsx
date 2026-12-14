import './ui/style.css';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@arco-design/web-react';
import zhCN from '@arco-design/web-react/es/locale/zh-CN';
import { parseExact35ProductionHostConfiguration } from '../production-host/configuration.ts';
import { setDefaultLabelApiBase } from '../app/runtime/labels/api.ts';
import { createV2Session } from './app/runtime.ts';
import { V2App } from './app/V2App.tsx';

function startV2App() {
  const el = document.getElementById('naijue-erp-v2-configuration');
  if (!el?.textContent) throw new Error('Missing V2 host configuration.');
  const payload = JSON.parse(el.textContent) as { configuration: unknown };
  const configuration = parseExact35ProductionHostConfiguration(payload.configuration, location.origin);
  if (location.protocol !== 'https:' || location.origin !== configuration.http.origin) {
    throw new TypeError('Production requires same-origin HTTPS.');
  }
  setDefaultLabelApiBase(configuration.http.basePath);
  const session = createV2Session({ ...configuration.http, fetch: globalThis.fetch.bind(globalThis) });
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('Missing #root element.');
  createRoot(rootEl).render(
    <ConfigProvider locale={zhCN} size="default">
      <V2App session={session} configuration={configuration} />
    </ConfigProvider>,
  );
}

try {
  startV2App();
} catch {
  const rootEl = document.getElementById('root');
  if (rootEl) {
    rootEl.innerHTML = '<div style="padding:32px;text-align:center;color:#4e5969;font-size:13px">新版页面加载失败，请刷新重试。</div>';
  }
}
