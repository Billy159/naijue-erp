import '../browser-compat.ts';
import './ui/style.css';
import '@arco-design/web-react/es/_util/react-19-adapter';
import { createRoot } from 'react-dom/client';
import { parseProductionHostConfiguration } from '../production-host/configuration.ts';
import { setDefaultLabelApiBase } from '../labels/api.ts';
import { recoverChunk, preloadV2Component } from './app/lazy-page.tsx';
import { V2_ROUTE_REGISTRY } from './app/registry.ts';
import { resolveDefaultV2Entry, resolveV2Hash } from './app/route-registry-core.ts';
import { createV2Session, watchSession } from './app/runtime.ts';
import { V2App } from './app/V2App.tsx';

function clearStartupOverlay(): void {
  document.getElementById('nj-instant-shell')?.remove();
  document.getElementById('nj-instant-style')?.remove();
  document.getElementById('nj-startup-shell')?.remove();
  document.getElementById('nj-startup-style')?.remove();
}

async function startV2App() {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('Missing #root element.');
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
  const stopWatching = watchSession(session);
  void session.auth.resolveSession();
  const initial = resolveV2Hash(location.hash, V2_ROUTE_REGISTRY);
  const initialEntry = initial.kind === 'v2' ? initial.entry : resolveDefaultV2Entry(V2_ROUTE_REGISTRY);
  if (initialEntry) void preloadV2Component(initialEntry.component);
  const shell = await import('./app/shell-components.tsx').catch(error => { stopWatching(); session.dispose(); recoverChunk(); throw error; });
  const { ConfigProvider, zhCN } = shell;
  clearStartupOverlay();
  createRoot(rootEl).render(
    <ConfigProvider locale={zhCN} size="default">
      <V2App stopWatching={stopWatching} shell={shell} session={session} configuration={configuration} />
    </ConfigProvider>,
  );
}

void startV2App().catch(err => {
  clearStartupOverlay();
  const rootEl = document.getElementById('root');
  if (rootEl) {
    rootEl.textContent = err instanceof Error ? `系统启动失败：${err.message}` : '系统启动失败';
  }
});
