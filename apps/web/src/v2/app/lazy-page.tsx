import { useEffect, useState, type ComponentType } from 'react';
import { UiButton } from '../ui/controls.tsx';

export type LazyV2PageComponent<P extends object> = ComponentType<P> & {
  readonly preload: () => Promise<ComponentType<P> | null>;
};

export function preloadV2Component(component: unknown): Promise<unknown> {
  if (typeof component === 'function' && 'preload' in component && typeof (component as { preload?: unknown }).preload === 'function') {
    return ((component as { preload: () => Promise<unknown> }).preload)();
  }
  return Promise.resolve(component);
}

export function createLazyV2Page<P extends object>(loader: () => Promise<ComponentType<P>>): LazyV2PageComponent<P> {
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
      if (Comp || failed) return;
      let alive = true;
      void preload().then(loaded => {
        if (!alive) return;
        if (loaded) setComp(() => loaded);
        else setFailed(true);
      });
      return () => { alive = false; };
    }, [Comp, failed]);
    if (Comp) return <Comp {...props} />;
    if (failed) {
      return (
        <div className="nj-v2-boot">
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <span>页面加载未完成，请检查网络后重试。</span>
            <UiButton type="primary" onClick={() => setFailed(false)}>重试</UiButton>
          </div>
        </div>
      );
    }
    return <div className="nj-v2-boot">正在加载页面…</div>;
  }
  return Object.assign(LazyV2Page, { preload });
}
