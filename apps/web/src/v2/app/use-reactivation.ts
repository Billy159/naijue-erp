import { useEffect, useRef } from 'react';

export function useReactivation(active: boolean | undefined, refresh: () => void) {
  const hiddenAt = useRef<number | null>(null), fn = useRef(refresh);
  fn.current = refresh;
  useEffect(() => {
    if (active === false) { hiddenAt.current = Date.now(); return; }
    const resume = () => fn.current();
    if (hiddenAt.current !== null && Date.now() - hiddenAt.current >= 60_000 && !document.hidden) resume();
    hiddenAt.current = null;
    window.addEventListener('nj-page-resume', resume);
    return () => window.removeEventListener('nj-page-resume', resume);
  }, [active]);
}
