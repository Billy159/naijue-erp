import { createRoot } from 'react-dom/client';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createStocktakeHttpClient } from '../../../stocktake/client.ts';
import { StocktakeDocumentPage, StocktakeListPage } from './stocktake-page.tsx';

function parseStocktakeRoute(route: string): { readonly mode: 'list' } | { readonly mode: 'doc'; readonly id: string | null } {
  const base = route.split('?')[0] ?? route;
  if (base === 'stocktake/new') return { mode: 'doc', id: null };
  if (base.startsWith('stocktake/edit/')) return { mode: 'doc', id: decodeURIComponent(base.slice('stocktake/edit/'.length)) };
  if (base.startsWith('stocktake/view/')) return { mode: 'doc', id: decodeURIComponent(base.slice('stocktake/view/'.length)) };
  return { mode: 'list' };
}

export function createStocktakeFeature(options: ReadyPageOptions, navigate: Navigate) {
  const { session } = options;
  const client = createStocktakeHttpClient(session.http);
  let writing = false;

  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) {
      throw new Error('当前登录身份尚未确认。');
    }
    if (!hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')) {
      throw new Error('仅管理员和仓库人员可访问盘点单。');
    }
    const parsed = parseStocktakeRoute(route);
    let dirty = false;
    writing = false;
    const notify = (msg: string) => options.notify?.(msg);
    const container = document.createElement('div');
    host.replaceChildren(container);
    const root = createRoot(container);

    if (parsed.mode === 'list') {
      root.render(<StocktakeListPage scope={scope} client={client} navigate={navigate} denied={session.onAccessFailure} />);
    } else {
      root.render(
        <StocktakeDocumentPage
          stocktakeId={parsed.id}
          currentStaffId={principal.staffId ?? null}
          scope={scope}
          client={client}
          newRequestKey={options.newRequestKey}
          navigate={navigate}
          notify={notify}
          denied={session.onAccessFailure}
          onDirtyChange={v => { dirty = v; }}
          onWritingChange={v => { writing = v; }}
        />,
      );
    }

    return {
      canLeave: () => !dirty && !writing,
      canDiscard: () => dirty && !writing,
      discard: () => {
        if (writing) return false;
        dirty = false;
        return true;
      },
      dispose() {
        dirty = false;
        writing = false;
        root.unmount();
        host.replaceChildren();
      },
    };
  }

  return {
    prepare: () => Promise.resolve(),
    mount,
    hasUnresolvedWrite: () => writing,
    dispose() { writing = false; },
  };
}
