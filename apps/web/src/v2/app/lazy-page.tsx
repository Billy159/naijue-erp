import { useEffect, useState, type ComponentType, type ReactNode } from 'react';

export function recoverChunk() {
  try {
    const key = 'nj.chunk.reload';
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    location.reload();
  } catch { /* blocked storage: manual retry only */ }
}
type LazyV2PageComponent<P extends object> = ComponentType<P> & {
  readonly preload: () => Promise<ComponentType<P> | null>;
};

export function preloadV2Component(component: unknown): Promise<unknown> {
  if (typeof component === 'function' && 'preload' in component && typeof (component as { preload?: unknown }).preload === 'function') {
    return ((component as { preload: () => Promise<unknown> }).preload)();
  }
  return Promise.resolve(component);
}

export function useIdlePreload(components: readonly unknown[], delayMs = 900, active = true): void {
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      if (document.hidden) return;
      for (const comp of components) void preloadV2Component(comp);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, active]);
}

export function V2RouteWorkbenchSkeleton() {
  return (
    <div className="nj-list-page nj-route-skel" role="status" aria-label="页面准备中" aria-busy="true">
      <div className="nj-page-header">
        <span className="nj-skel-bar" style={{ width: 96, height: 22 }} />
        <span className="nj-skel-bar" style={{ width: 104, height: 32 }} />
      </div>
      <div className="nj-filter-region">
        <div className="nj-route-skel__filters">
          <span className="nj-skel-bar" style={{ width: 210, height: 32 }} />
          <span className="nj-skel-bar" style={{ width: 168, height: 32 }} />
          <span className="nj-skel-bar" style={{ width: 168, height: 32 }} />
          <span className="nj-skel-bar" style={{ width: 156, height: 32 }} />
        </div>
      </div>
      <div className="nj-route-skel__table">
        <div className="nj-route-skel__thead">
          {Array.from({ length: 7 }, (_, i) => <span key={i} className="nj-skel-bar" style={{ width: i === 0 ? 104 : 68, height: 13 }} />)}
        </div>
        {Array.from({ length: 8 }, (_, r) => (
          <div key={r} className="nj-route-skel__tr">
            {Array.from({ length: 7 }, (_, c) => <span key={c} className="nj-skel-bar" style={{ width: c === 0 ? 116 : `${52 + ((r + c) % 3) * 14}%`, height: 14 }} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

export function createLazyV2Page<P extends object>(
  loader: () => Promise<ComponentType<P>>,
  options?: { readonly fallback?: ReactNode },
): LazyV2PageComponent<P> {
  let resolved: ComponentType<P> | null = null;
  let inflight: Promise<ComponentType<P> | null> | null = null;
  const preload = (): Promise<ComponentType<P> | null> => {
    if (resolved) return Promise.resolve(resolved);
    if (!inflight) {
      inflight = loader().then(
        comp => { resolved = comp; return comp; },
        () => { inflight = null; return null; },
      );
    }
    return inflight;
  };
  function LazyV2Page(props: P) {
    const [Comp, setComp] = useState<ComponentType<P> | null>(() => resolved);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Comp) {
        try { sessionStorage.removeItem('nj.chunk.reload'); } catch { /* storage disabled */ }
        return;
      }
      if (failed) return;
      let alive = true;
      void preload().then(loaded => {
        if (!alive) return;
        if (loaded) setComp(() => loaded);
        else { recoverChunk(); setFailed(true); }
      });
      return () => { alive = false; };
    }, [Comp, failed]);
    if (Comp) return <Comp {...props} />;
    if (failed) {
      return (
        <div className="nj-v2-boot">
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <span>页面加载未完成，请检查网络后重试。</span>
            <button type="button" className="arco-btn arco-btn-primary" onClick={() => setFailed(false)}>重试</button>
          </div>
        </div>
      );
    }
    if (options && 'fallback' in options) return <>{options.fallback}</>;
    return <V2RouteWorkbenchSkeleton />;
  }
  return Object.assign(LazyV2Page, { preload });
}
