import { useLayoutEffect } from 'react';
import uiAssetsCss from './ui-assets.css?inline';

let refCount = 0;

export function useUiAssetsStyle() {
  useLayoutEffect(() => {
    refCount += 1;
    let el = document.querySelector<HTMLStyleElement>('style[data-nj-ui-assets="v2"]');
    if (!el) {
      el = document.createElement('style');
      el.dataset.njUiAssets = 'v2';
      el.textContent = uiAssetsCss;
      document.head.append(el);
    }
    return () => {
      refCount = Math.max(0, refCount - 1);
      if (refCount === 0) {
        document.querySelector('style[data-nj-ui-assets="v2"]')?.remove();
      }
    };
  }, []);
}
