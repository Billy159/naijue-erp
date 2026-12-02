/** Presentation only: each document keeps ownership of its own navigation guard. */
export function DocumentDetailBack({ onBack, disabled }: { onBack: () => void; disabled?: boolean }) {
  return <button type="button" className="btn tc-detail-back" aria-label="返回列表" title="返回列表" onClick={onBack} disabled={disabled}><span aria-hidden>‹</span></button>;
}
