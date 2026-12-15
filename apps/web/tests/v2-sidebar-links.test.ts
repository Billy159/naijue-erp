import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

test('UiSidebar renders standard anchor links for native new-tab gestures while keeping plain left-click as SPA navigation', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-sidebar-test-'));
  try {
    const entry = path.join(temp, 'probe.tsx');
    const outfile = path.join(temp, 'probe.mjs');
    const source = `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { UiSidebar, shouldHandleSidebarClickAsSpa } from ${JSON.stringify(path.join(process.cwd(), 'apps/web/src/v2/ui/shell.tsx'))};

      export { shouldHandleSidebarClickAsSpa };

      export function renderSidebar() {
        return renderToStaticMarkup(
          <UiSidebar
            brandMark="杰"
            brandName="杰威亚服饰"
            selectedKey="transfer"
            expandedGroups={['inventory', 'products']}
            onExpandedGroupsChange={() => {}}
            onNavigate={() => {}}
            getItemHref={key => (key === 'products' ? '/#' + key : '/v2/#' + key)}
            groups={[
              {
                key: 'inventory',
                title: '库存管理',
                items: [
                  { key: 'inventory', label: '库存状况表' },
                  { key: 'transfer', label: '调拨单' },
                  { key: 'disabled-item', label: '停用项', disabled: true },
                ],
              },
              {
                key: 'products',
                title: '商品管理',
                items: [{ key: 'products', label: '商品信息' }],
              },
            ]}
          />,
        );
      }
    `;
    await symlink(path.join(process.cwd(), 'node_modules'), path.join(temp, 'node_modules'));
    await writeFile(entry, source, 'utf8');
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      jsx: 'automatic',
      logLevel: 'silent',
    });

    const probe = (await import(pathToFileURL(outfile).href)) as {
      renderSidebar: () => string;
      shouldHandleSidebarClickAsSpa: (e: {
        button: number;
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
        altKey: boolean;
        defaultPrevented?: boolean;
      }) => boolean;
    };

    const html = probe.renderSidebar();
    assert.ok(html.includes('<a href="/v2/#inventory" class="nj-nav-link">库存状况表</a>'), 'unselected V2 route renders standard anchor link');
    assert.ok(html.includes('<a href="/v2/#transfer" class="nj-nav-link nj-nav-current" aria-current="page">调拨单</a>'), 'active V2 route keeps nj-nav-current and aria-current');
    assert.ok(html.includes('<a href="/#products" class="nj-nav-link">商品信息</a>'), 'legacy route renders /#<route> anchor link');
    assert.ok(!html.includes('href="/v2/#disabled-item"'), 'disabled nav item does not render clickable anchor href');

    // Plain left click -> SPA navigate (preventDefault + onNavigate)
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), true);
    // Command+Click (Mac), Ctrl+Click (Win), Shift+Click, Alt+Click, Middle click -> browser native new tab/window
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }), false);
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 0, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }), false);
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 0, metaKey: false, ctrlKey: false, shiftKey: true, altKey: false }), false);
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }), false);
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), false);
    assert.equal(probe.shouldHandleSidebarClickAsSpa({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: true }), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
