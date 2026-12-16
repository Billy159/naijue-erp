import '../browser-compat.ts';
import './ui/style.css';
import './pages/replenish/replenish-mobile.css';
import '@arco-design/web-react/es/_util/react-19-adapter';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@arco-design/web-react';
import zhCN from '@arco-design/web-react/es/locale/zh-CN';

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
  const [
    { parseProductionHostConfiguration },
    { setDefaultLabelApiBase },
    { preloadV2Component },
    { V2_ROUTE_REGISTRY },
    { resolveDefaultV2Entry, resolveV2Hash },
    { createV2Session },
    { V2App },
  ] = await Promise.all([
    import('../production-host/configuration.ts'),
    import('../labels/api.ts'),
    import('./app/lazy-page.tsx'),
    import('./app/registry.ts'),
    import('./app/route-registry-core.ts'),
    import('./app/runtime.ts'),
    import('./app/V2App.tsx'),
  ]);
  const configuration = parseProductionHostConfiguration(payload.configuration, location.origin);
  if (location.protocol !== 'https:' || location.origin !== configuration.http.origin) {
    throw new TypeError('Production requires same-origin HTTPS.');
  }
  setDefaultLabelApiBase(configuration.http.basePath);
  const session = createV2Session({ ...configuration.http, fetch: globalThis.fetch.bind(globalThis) });
  void session.auth.resolveSession();
  const initial = resolveV2Hash(location.hash, V2_ROUTE_REGISTRY);
  const initialEntry = initial.kind === 'v2' ? initial.entry : resolveDefaultV2Entry(V2_ROUTE_REGISTRY);
  if (initialEntry) await preloadV2Component(initialEntry.component);
  clearStartupOverlay();
  createRoot(rootEl).render(
    <ConfigProvider locale={zhCN} size="default">
      <V2App session={session} configuration={configuration} />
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
