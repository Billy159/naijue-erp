import '../browser-compat.ts';
import { mountPublicProductPhotoMobile } from './ProductPhotoMobilePage.tsx';

const raw = location.pathname.startsWith('/m/photo/')
  ? (location.pathname.slice('/m/photo/'.length).split('/')[0] ?? '')
  : '';
let token = '';
try { token = decodeURIComponent(raw); } catch { token = ''; }
mountPublicProductPhotoMobile(token);
