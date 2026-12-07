import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { PurchaseDetailDto } from '../../../purchases/contracts.ts';
import { createPurchaseHttpClient } from '../../../purchases/http-client.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createResponsibleCapability } from './responsible-capability.ts';
import { PurchasesDetail } from './purchases-detail.tsx';
import { PurchasesEditor } from './purchases-editor.tsx';
import { newPurchaseListViewState, PurchasesList, type PurchaseListViewState } from './purchases-list.tsx';

function PurchaseDocumentLoader(p: {
  id: string;
  scope: ReadScope;
  client: ReturnType<typeof createPurchaseHttpClient>;
  currentForm: ReturnType<typeof createCurrentFormHttpReader>;
  productReader: ReturnType<typeof createProductHttpReader>;
  responsibleStaff: ReturnType<typeof createResponsibleCapability>;
  currentEmployee: { readonly id: string; readonly name: string | null };
  newRequestKey: () => string;
  navigate: Navigate;
  onDirtyChange: (dirty: boolean) => void;
  onUnresolvedWriteChange: (unresolved: boolean) => void;
  notify: (msg: string) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const [detail, setDetail] = useState<PurchaseDetailDto | null>(null);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    setDetail(null); setError('');
    const signal = p.scope.signal;
    void p.client.readDetail(p.id, signal).then(res => {
      if (!signal.aborted) setDetail(res);
    }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '进货单详情读取失败。');
    });
  }, [p.id, p.scope, reloadTick]);

  if (error) return <div className="iw-state" role="alert">{error} <button type="button" className="btn" onClick={() => setReloadTick(t => t + 1)}>重试</button></div>;
  if (!detail) return <p className="iw-state" role="status">正在读取进货单…</p>;
  // Drafts always open directly in editable mode without an extra "edit" button.
  if (detail.document.header.status === 'DRAFT') {
    return (
      <PurchasesEditor
        key={`${detail.document.header.id}:${detail.document.header.version}`}
        scope={p.scope} client={p.client} currentForm={p.currentForm} productReader={p.productReader}
        responsibleStaff={p.responsibleStaff} currentEmployee={p.currentEmployee}
        initialDetail={detail} newRequestKey={p.newRequestKey}
        back={() => void p.navigate('purchase')}
        onSaved={(id, approved) => { setReloadTick(t => t + 1); if (approved) void p.navigate('purchase/view/' + encodeURIComponent(id)); }}
        onVoided={() => void p.navigate('purchase')}
        onDirtyChange={p.onDirtyChange} onUnresolvedWriteChange={p.onUnresolvedWriteChange} notify={p.notify} denied={p.denied}
      />
    );
  }
  return (
    <PurchasesDetail
      scope={p.scope} client={p.client} detail={detail} newRequestKey={p.newRequestKey}
      back={() => void p.navigate('purchase')}
      onUnapproved={id => { setReloadTick(t => t + 1); void p.navigate('purchase/edit/' + encodeURIComponent(id)); }}
      notify={p.notify} denied={p.denied}
    />
  );
}

export function createPurchasesFeature(options: ReadyPageOptions, navigate: Navigate) {
  const { session } = options;
  let listView: PurchaseListViewState | null = null;
  let dirtyFlag = false;
  let unresolvedWriteFlag = false;

  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
    if (principal.role === 'SALESPERSON') throw new Error('当前账号无权访问进货单。');
    if (!options.routes.transfers) throw new Error('此页面尚未接入当前版本。');

    if (!listView) listView = newPurchaseListViewState();
    const client = createPurchaseHttpClient(session.http);
    const currentForm = createCurrentFormHttpReader(session.http);
    const productReader = createProductHttpReader(session.http);
    const responsibleStaff = createResponsibleCapability(session, scope);
    const currentEmployee = { id: principal.staffId, name: principal.staffName ?? null };
    const notify = (msg: string) => options.notify?.(msg);
    const denied = session.onAccessFailure;
    dirtyFlag = false;
    unresolvedWriteFlag = false;
    const onDirtyChange = (d: boolean) => { dirtyFlag = d; };
    const onUnresolvedWriteChange = (u: boolean) => { unresolvedWriteFlag = u; };

    const container = document.createElement('div');
    host.replaceChildren(container);
    const root = createRoot(container);

    if (route === 'purchase') {
      root.render(
        <PurchasesList
          scope={scope} client={client} view={listView}
          create={() => void navigate('purchase/new')}
          open={row => void navigate((row.status === 'DRAFT' ? 'purchase/edit/' : 'purchase/view/') + encodeURIComponent(row.id))}
          denied={denied}
        />,
      );
    } else if (route === 'purchase/new') {
      root.render(
        <PurchasesEditor
          scope={scope} client={client} currentForm={currentForm} productReader={productReader}
          responsibleStaff={responsibleStaff} currentEmployee={currentEmployee}
          initialDetail={null} newRequestKey={options.newRequestKey}
          back={() => void navigate('purchase')}
          onSaved={(id, approved) => { listView!.reload = true; void navigate((approved ? 'purchase/view/' : 'purchase/edit/') + encodeURIComponent(id)); }}
          onVoided={() => void navigate('purchase')}
          onDirtyChange={onDirtyChange} onUnresolvedWriteChange={onUnresolvedWriteChange} notify={notify} denied={denied}
        />,
      );
    } else if (route.startsWith('purchase/view/') || route.startsWith('purchase/edit/')) {
      const id = decodeURIComponent(route.replace(/^purchase\/(?:view|edit)\//, ''));
      root.render(
        <PurchaseDocumentLoader
          id={id} scope={scope} client={client} currentForm={currentForm} productReader={productReader}
          responsibleStaff={responsibleStaff} currentEmployee={currentEmployee}
          newRequestKey={options.newRequestKey} navigate={navigate}
          onDirtyChange={onDirtyChange} onUnresolvedWriteChange={onUnresolvedWriteChange} notify={notify} denied={denied}
        />,
      );
    } else {
      root.unmount();
      throw new Error('进货单路由不存在。');
    }

    return {
      dispose() { dirtyFlag = false; unresolvedWriteFlag = false; root.unmount(); container.remove(); },
      canLeave() { return !dirtyFlag && !unresolvedWriteFlag; },
      canDiscard() { return !unresolvedWriteFlag; },
      discard() { if (unresolvedWriteFlag) return false; dirtyFlag = false; return true; },
    };
  }

  return {
    prepare: () => Promise.resolve(),
    mount,
    hasUnresolvedWrite: () => unresolvedWriteFlag,
    dispose() { listView = null; dirtyFlag = false; unresolvedWriteFlag = false; },
  };
}
