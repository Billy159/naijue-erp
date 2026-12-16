import '../browser-compat.ts';
import './pages/help/salesperson-guide.css';
import { createRoot } from 'react-dom/client';
import { SalespersonGuidePage } from './pages/help/SalespersonGuidePage.tsx';

function startHelpSalesApp() {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('Missing #root element.');
  document.title = '杰威亚服饰 ERP · 门店营业员操作手册';
  createRoot(rootEl).render(<SalespersonGuidePage />);
}

try {
  startHelpSalesApp();
} catch {
  const rootEl = document.getElementById('root');
  if (rootEl) {
    rootEl.innerHTML = '<div style="padding:32px;text-align:center;color:#4e5969;font-size:14px">操作手册加载失败，请刷新重试。</div>';
  }
}
