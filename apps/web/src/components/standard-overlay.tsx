import { cloneElement, useCallback, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Modal } from '@arco-design/web-react';
import './standard-overlay.css';

export interface StandardOverlayProps { readonly title: ReactNode; readonly closeLabel: string; readonly close: () => void; readonly label?: string; readonly children: ReactNode; readonly className?: string; readonly width?: number | string }
export function StandardOverlay(props: StandardOverlayProps) {
  const host = useRef<HTMLDivElement>(null), attached = useRef(false), [ready, setReady] = useState(false);
  const opener = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null), current = useRef(props);
  current.current = props;
  const container = useCallback(() => host.current ?? document.body, []);
  const restore = useCallback(() => {
    if (attached.current) return;
    const el = opener.current; if (!el?.isConnected || el.matches(':disabled') || el.closest('[hidden],[inert]')) return;
    const doc = el.ownerDocument, active = doc.activeElement;
    if ((active && active !== doc.body && active !== el && active.isConnected) || Array.from(doc.querySelectorAll('dialog[open],.erp-overlay')).some(l => !l.contains(el))) return;
    const st = doc.defaultView?.getComputedStyle(el); if (st?.display !== 'none' && st?.visibility !== 'hidden') el.focus({ preventScroll: true });
  }, []);
  const close = useCallback(() => { if (attached.current) { flushSync(() => current.current.close()); if (!attached.current) restore(); } }, [restore]);
  useLayoutEffect(() => { attached.current = true; setReady(true); return () => { attached.current = false; requestAnimationFrame(restore); }; }, [restore]);
  const focus = () => { if (attached.current && !host.current?.contains(document.activeElement)) host.current?.querySelector<HTMLElement>('[data-erp-overlay-close]')?.focus({ preventScroll: true }); };
  useLayoutEffect(() => { if (!ready) return; queueMicrotask(focus); const frame = requestAnimationFrame(focus); return () => cancelAnimationFrame(frame); }, [ready]);
  return <div ref={host} className="erp-overlay-anchor" onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } }}>
    {ready && <Modal visible title={props.title} onCancel={close} getPopupContainer={container} closable={false} mask maskClosable={false} focusLock autoFocus={false} escToExit={false} unmountOnExit afterOpen={focus} footer={null} className={`erp-overlay ${props.className ?? ''}`}
      modalRender={node => cloneElement(node as ReactElement<{ role?: string; 'aria-label'?: string; 'aria-labelledby'?: string | undefined }>, { role: 'dialog', ...(props.label ? { 'aria-label': props.label, 'aria-labelledby': undefined } : {}) })}
      style={{ width: props.width ?? 480, maxWidth: 'calc(100vw - 32px)' }}>
      <button type="button" data-erp-overlay-close className="btn erp-overlay-close" aria-label={props.closeLabel} onClick={close}>×</button>{props.children}
    </Modal>}
  </div>;
}
export function SourceDocumentDialog({ title, label, closeLabel, close, children, footer, className, initialFocus }: { readonly title: ReactNode; readonly label: string; readonly closeLabel: string; readonly close: () => void; readonly children: ReactNode; readonly footer: ReactNode; readonly className: string; readonly initialFocus?: string }) {
  const dialog = useRef<HTMLDialogElement>(null), id = useId();
  useLayoutEffect(() => { const el = dialog.current!; el.showModal(); if (initialFocus) el.querySelector<HTMLElement>(initialFocus)?.focus(); return () => { if (el.open) el.close(); }; }, []);
  return <dialog ref={dialog} className={`erp-source-dialog ${className}`} role="alertdialog" aria-label={label} aria-labelledby={id} onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2 id={id}>{title}</h2><button type="button" className="btn ui-icon" aria-label={closeLabel} onClick={close}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button></header>
    {children}<footer>{footer}</footer>
  </dialog>;
}
