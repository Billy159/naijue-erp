export function mountPublicReplenishMobile(_token: string): { dispose(): void } {
  document.title = '杰威亚补货表';
  document.documentElement.removeAttribute('data-replica-starting');
  document.getElementById('replica-startup')?.remove();
  document.getElementById('replica-startup-style')?.remove();
  const host = document.createElement('div');
  host.style.cssText = 'padding:32px;text-align:center;color:#4e5969;font-size:13px';
  host.textContent = '正在切换至新版杰威亚补货表，请刷新页面。';
  document.body.replaceChildren(host);
  return { dispose() {} };
}
