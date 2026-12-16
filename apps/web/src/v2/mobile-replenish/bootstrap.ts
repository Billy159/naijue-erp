import '../../browser-compat.ts';
import './replenish-mobile.css';
import { mountMobileReplenishApp } from './app.ts';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element.');
const raw = location.pathname.startsWith('/m/replenish/') ? (location.pathname.slice('/m/replenish/'.length).split('/')[0] ?? '') : '';
let token = '';
try { token = decodeURIComponent(raw); } catch { token = ''; }
mountMobileReplenishApp(rootEl, { token });
