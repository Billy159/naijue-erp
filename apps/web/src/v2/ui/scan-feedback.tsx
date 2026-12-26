import { useState } from 'react';
import { UiButton } from './controls.tsx';

const muteKey = 'nj.erp.scanSoundMuted';
let fallbackMuted: boolean | undefined;
let context: AudioContext | undefined;

export function isScanSoundMuted(): boolean {
  if (fallbackMuted !== undefined) return fallbackMuted;
  try { return window.localStorage.getItem(muteKey) === '1'; }
  catch { return false; }
}

export function setScanSoundMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(muteKey, muted ? '1' : '0');
    fallbackMuted = undefined;
  } catch { fallbackMuted = muted; }
}

function playTone(success: boolean): void {
  if (isScanSoundMuted()) return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!context || context.state === 'closed') context = new AudioCtx();
    const ctx = context;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    const start = ctx.currentTime, end = start + (success ? 0.055 : 0.14);
    osc.type = success ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(success ? 880 : 220, start);
    if (success) osc.frequency.linearRampToValueAtTime(1046, start + 0.018);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(success ? 0.08 : 0.06, start + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(end);
  } catch { /* Audio is optional. */ }
}

export function playScanSuccessBeep(): void { playTone(true); }
export function playScanErrorBeep(): void { playTone(false); }

export function UiScanSoundToggle() {
  const [muted, setMuted] = useState(isScanSoundMuted);
  return (
    <UiButton type="text" style={{ height: 26, padding: '0 6px', marginLeft: 'auto' }}
      onMouseDown={event => event.preventDefault()}
      aria-pressed={!muted} title={muted ? '当前扫码已静音，点击开启提示音' : '点击关闭扫码提示音'}
      onClick={() => { setScanSoundMuted(!muted); setMuted(!muted); }}>
      {muted ? '提示音：静音' : '提示音：开'}
    </UiButton>
  );
}

export const SCAN_CLOSE_ICON = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export const SCAN_BARCODE_PREFIX_ICON = (
  <svg className="td-scan-input-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    <path d="M7 12h10" />
  </svg>
);
