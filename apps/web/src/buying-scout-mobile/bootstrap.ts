import '../browser-compat.ts';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BuyingScoutPageV2 } from '../v2/pages/buying-scout/index.ts';

const root = createRoot(document.getElementById('root')!);
const invalid = () => root.render(createElement('p', { role: 'alert' }, '进货助手链接无效或已失效，请联系管理员获取新链接。'));
let token = '';
try { token = decodeURIComponent(/^\/m\/buying\/([^/]+)\/?$/.exec(location.pathname)?.[1] ?? ''); }
catch { /* malformed link */ }
if (token.length < 16) invalid();
else {
  const http = {
    origin: location.origin, basePath: '/api',
    async fetch(url: string, init: RequestInit) {
      const response = await fetch(url, init);
      if (response.status === 404 && (await response.clone().json().catch(() => null))?.error?.code === 'INVALID_PUBLIC_LINK') invalid();
      return response;
    },
  };
  root.render(createElement(BuyingScoutPageV2, { publicToken: token, session: { http } }));
}
