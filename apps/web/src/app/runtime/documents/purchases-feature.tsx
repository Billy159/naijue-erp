import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { hasAnyStaffRole, hasStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { PurchaseDetailDto } from '../../../purchases/contracts.ts';
import { createPurchaseHttpClient } from '../../../purchases/http-client.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { PageLoadingSkeleton } from '../common/loading-states.tsx';
import { createDocumentProductActivation } from '../products/document-activation.ts';
import { DocumentDetailBack } from './document-detail-back.tsx';
import { PurchasesDetail } from './purchases-detail.tsx';
import { PurchasesEditor } from './purchases-editor.tsx';
import { newPurchaseListViewState, PurchasesList, type PurchaseListViewState } from './purchases-list.tsx';

function createPurchaseResponsibleCapability(
  session: ReadyPageOptions['session'],
  parent: ReadScope,
  client: ReturnType<typeof createPurchaseHttpClient>,
): DocumentResponsibleStaffCapability {
  return Object.freeze({
    allowedRoles: Object.freeze(['ADMIN', 'WAREHOUSE'] as const),
    async readCandidates(read: Parameters<DocumentResponsibleStaffCapability['readCandidates']>[0]) {
      const checkRole = () => {
        const auth = session.auth.getSnapshot();
        if (read.signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
        if (auth.phase !== 'authenticated' || !auth.principal) throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED');
        if (!parent.active || read.identity.accountId !== parent.identity.accountId
          || read.identity.sessionRevision !== parent.identity.sessionRevision
          || read.identity.permissionRevision !== parent.identity.permissionRevision
          || auth.principal.accountId !== parent.identity.accountId
          || !hasAnyStaffRole(auth.principal, 'ADMIN', 'WAREHOUSE')) {
          throw new HttpQueryError('forbidden', 'FORBIDDEN');
        }
        return hasStaffRole(auth.principal, 'ADMIN') ? 'ADMIN' : 'WAREHOUSE';
      };
      const before = checkRole();
      const res = await client.readResponsibleStaff(read.parameters.search, read.parameters.page, 20, read.signal);
      const total = Number(res.exactTotal);
      if (!Number.isSafeInteger(total)) throw new TypeError('Employee reference count exceeds the original selector boundary.');
      if (checkRole() !== before) throw new HttpQueryError('forbidden', 'FORBIDDEN');
      return { page: res.page, pageSize: 20 as const, total, items: res.items.map(item => ({ id: item.id, name: item.name })) };
    },
  });
}

function PurchaseDocumentLoader(p: {
  id: string;
  scope: ReadScope;
  client: ReturnType<typeof createPurchaseHttpClient>;
  currentForm: ReturnType<typeof createCurrentFormHttpReader>;
  productReader: ReturnType<typeof createProductHttpReader>;
  responsibleStaff: DocumentResponsibleStaffCapability;
  currentEmployee: { readonly id: string; readonly name: string | null };
  newRequestKey: () => string;
  navigate: Navigate;
  viewProduct?: (product: { id: string; label: string }) => void;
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

  if (!detail) {
    if (!error) {
      return (
        <PageLoadingSkeleton
          variant="form"
          title="查看进货单"
          label="正在读取进货单…"
          backAction={<DocumentDetailBack onBack={() => void p.navigate('purchase')} />}
        />
      );
    }
    return (
      <section className="tc-workbench tc-editor">
        <div className="tc-head">
          <DocumentDetailBack onBack={() => void p.navigate('purchase')} />
          <h1>查看进货单</h1>
        </div>
        <p role="alert">
          {error}
          <button type="button" className="btn" onClick={() => setReloadTick(t => t + 1)}>重试</button>
        </p>
      </section>
    );
  }
  // Drafts always open directly in editable mode without an extra "edit" button.
  if (detail.document.header.status === 'DRAFT') {
    return (
      <PurchasesEditor
        key={`${detail.document.header.id}:${detail.document.header.version}`}
        scope={p.scope} client={p.client} currentForm={p.currentForm} productReader={p.productReader}
        responsibleStaff={p.responsibleStaff} currentEmployee={p.currentEmployee}
        initialDetail={detail} newRequestKey={p.newRequestKey}
        {...(p.viewProduct ? { viewProduct: p.viewProduct } : {})}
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
      {...(p.viewProduct ? { viewProduct: p.viewProduct } : {})}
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
    if (!hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')) throw new Error('当前账号无权访问进货单。');
    if (!options.routes.transfers) throw new Error('此页面尚未接入当前版本。');

    if (!listView) listView = newPurchaseListViewState();
    const client = createPurchaseHttpClient(session.http);
    const currentForm = createCurrentFormHttpReader(session.http);
    const inventoryReader = createInventoryHttpReader(session.http);
    const productReader = createProductHttpReader(session.http);
    const responsibleStaff = createPurchaseResponsibleCapability(session, scope, client);
    const currentEmployee = { id: principal.staffId, name: principal.staffName ?? null };
    const notify = (msg: string) => options.notify?.(msg);
    const denied = session.onAccessFailure;
    dirtyFlag = false;
    unresolvedWriteFlag = false;
    const onDirtyChange = (d: boolean) => { dirtyFlag = d; };
    const onUnresolvedWriteChange = (u: boolean) => { unresolvedWriteFlag = u; };

    const config = options.routes;
    const activation = config.transferProductFullPage && config.products && config.productFullPage
      ? createDocumentProductActivation(session, host, scope)
      : null;
    const viewProduct = activation ? (product: { id: string; label: string }) => { void activation.open(product); } : undefined;

    host.replaceChildren();
    const root = createRoot(host);

    try {
      if (route === 'purchase') {
        root.render(
          <PurchasesList
            scope={scope} client={client} view={listView}
            batchApprove={{ http: session.http, newRequestKey: options.newRequestKey, notify }}
            productSearch={{ reader: inventoryReader, productReader, notify }}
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
            {...(viewProduct ? { viewProduct } : {})}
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
            {...(viewProduct ? { viewProduct } : {})}
            onDirtyChange={onDirtyChange} onUnresolvedWriteChange={onUnresolvedWriteChange} notify={notify} denied={denied}
          />,
        );
      } else {
        root.unmount();
        activation?.dispose();
        throw new Error('进货单路由不存在。');
      }
    } catch (error) {
      activation?.dispose();
      throw error;
    }

    return {
      dispose() { activation?.dispose(); dirtyFlag = false; unresolvedWriteFlag = false; root.unmount(); },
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
