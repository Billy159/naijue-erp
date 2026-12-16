/** Clipboard API can be absent or denied by browser policy. */
export async function copyStaffText(text: string): Promise<void> {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; } } catch { /* Fall back to the user-initiated legacy copy. */ }
  const focus = document.activeElement, input = document.createElement('textarea');
  input.value = text; input.readOnly = true;
  input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(input);
  try { input.select(); if (!document.execCommand('copy')) throw new Error('复制失败'); }
  finally { input.remove(); if (focus instanceof HTMLElement) focus.focus({preventScroll: true}); }
}
