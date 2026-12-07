import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import type { CatalogueRuntimeOptions } from '../catalogue/pages.tsx';
import type { InventoryMountOptions, InventoryProductContext, InventoryQuerySnapshot } from '../inventory/views.tsx';
import { createAuthHttpClient, AuthenticationController, readContextAuthenticationLifecycle } from '../../../authentication/index.ts';
import { ReadContext, type ReadScope } from '../../../loading/index.ts';
import type { HttpQueryOptions } from '../../../transport/index.ts';
import type { Selection } from '../../../inventory/index.ts';

export interface ReadyPageOptions {
  readonly session: ReplicaSession; readonly routes: ProductionHostConfiguration['routes']; readonly previewProductCreate?: true; readonly previewTransferResponsible?: true;
  readonly notify?: (message: string) => void; readonly newRequestKey: () => string; readonly historyRevision?: Readonly<Partial<Record<'sales' | 'transfers', boolean>>>;
  readonly inventory: Pick<InventoryMountOptions, 'ledgerDialog' | 'createWorkbook' | 'onOpenSource'>; readonly catalogue: Pick<CatalogueRuntimeOptions, 'maintenance' | 'onChanged'>;
}
export interface MountedReplicaPage { readonly dispose: () => void; readonly canLeave: () => boolean; readonly canDiscard?: () => boolean; readonly discard?: () => boolean }
export interface FeatureRuntime { prepare(route: string): Promise<unknown>; mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage>; hasUnresolvedWrite(): boolean; dispose(): void }
export type Navigate = (route: string) => void | Promise<boolean>;
export type PrepareRoute = (route: string, signal: AbortSignal) => Promise<void>;
const modes = ['pc-mode', 'gold-mode', 'inventory-workbench', 'sale-mode', 'tc-mode'] as const;
export function routePresentationModes(route: string): readonly string[] {
  if (route === 'inventory') return ['gold-mode', 'inventory-workbench'];
  if (route === 'products' || route.startsWith('products/') || ['product-categories', 'product-settings', 'barcode-schemes'].includes(route)) return ['pc-mode'];
  if (route === 'sales' || route.startsWith('sales/')) return ['sale-mode', 'gold-mode'];
  if (route === 'transfer' || route.startsWith('transfer/')) return ['tc-mode', 'gold-mode'];
  return [];
}
export function createRoutePresentationOwner(page: HTMLElement) {
  const body = page.ownerDocument.body, original = modes.filter(m => body.classList.contains(m));
  const clear = () => { body.classList.remove(...modes); delete page.dataset.replicaRoute; delete page.dataset.replicaModes; };
  return { clear, activate(route: string) { clear(); const active = routePresentationModes(route); page.dataset.replicaRoute = route; page.dataset.replicaModes = active.join(' '); body.classList.add(...active); }, dispose() { clear(); body.classList.add(...original); } };
}
export async function prepareRouteResources(route: string, signal: AbortSignal, prepareCode: (route: string) => Promise<unknown>, prepareStyles?: (route: string, signal: AbortSignal) => Promise<unknown>): Promise<void> {
  if (signal.aborted) throw new DOMException('Route cancelled', 'AbortError');
  await Promise.all([Promise.resolve().then(() => prepareCode(route)), Promise.resolve().then(() => prepareStyles?.(route, signal))]);
  if (signal.aborted) throw new DOMException('Route cancelled', 'AbortError');
}
export function createReplicaSession(options: HttpQueryOptions) {
  const http = Object.freeze({ ...options }), reads = new ReadContext(), auth = new AuthenticationController({ client: createAuthHttpClient(http), onIdentityChange: readContextAuthenticationLifecycle(reads) });
  return Object.freeze({ http, reads, auth, onAccessFailure(error: { readonly kind: string }): void { if (error.kind === 'unauthenticated') auth.expire(); else if (error.kind === 'forbidden') reads.clear(); }, dispose(): void { auth.dispose(); reads.clear(); } });
}
export type ReplicaSession = ReturnType<typeof createReplicaSession>;
let retrySelected = false;
export const inventoryDrawerModuleMode = (requested: 'initial' | 'retry'): 'initial' | 'retry' => { if (requested === 'retry') retrySelected = true; return retrySelected ? 'retry' : 'initial'; };
export const loadInventoryProductDrawerModule = (mode: 'initial' | 'retry') => inventoryDrawerModuleMode(mode) === 'retry' ? import('../products/inventory-drawer.tsx?inventory-drawer-retry') : import('../products/inventory-drawer.tsx');
export interface InventoryDrawerLeaf { open: (options: { parent: ReadScope; product: Selection; anchor: HTMLElement | null; viewport: HTMLElement | null; onClosed: () => void }) => () => void }
export type InventoryProductFeedback = { readonly phase: 'loading' | 'ready' | 'error' | 'disposed'; readonly retry?: () => void };
export function createInventoryProductActivation(options: { scope: ReadScope; host: HTMLElement; anchorSelector?: string; viewportSelector?: string; load: (mode: 'initial' | 'retry') => Promise<InventoryDrawerLeaf>; feedback: (state: InventoryProductFeedback) => void }) {
  let generation = 0, disposed = false, retryMode = false, drawer: (() => void) | null = null, anchor: HTMLElement | null = null;
  const capture = (e: Event) => { const t = e.target; if (t instanceof options.host.ownerDocument.defaultView!.Element) { const b = t.closest<HTMLElement>(options.anchorSelector ?? 'button.mx-view'); if (b && options.host.contains(b)) anchor = b; } };
  options.host.addEventListener('click', capture, true);
  const open = async (product: Selection) => {
    if (disposed || !options.scope.active) return;
    const req = ++generation, origin = anchor?.isConnected ? anchor : options.host.ownerDocument.activeElement instanceof options.host.ownerDocument.defaultView!.HTMLElement ? options.host.ownerDocument.activeElement as HTMLElement : null, viewport = origin?.closest<HTMLElement>(options.viewportSelector ?? '#iw-results') ?? options.host.querySelector<HTMLElement>(options.viewportSelector ?? '#iw-results');
    drawer?.(); drawer = null; options.feedback({ phase: 'loading' });
    try { const leaf = await options.load(retryMode ? 'retry' : 'initial'); if (disposed || !options.scope.active || req !== generation) return; drawer = leaf.open({ parent: options.scope, product, anchor: origin, viewport, onClosed: () => { if (req === generation) drawer = null; } }); options.feedback({ phase: 'ready' }); }
    catch { if (!disposed && options.scope.active && req === generation) options.feedback({ phase: 'error', retry: () => { retryMode = true; anchor = origin; void open(product); } }); }
  };
  const dispose = () => { if (disposed) return; disposed = true; generation++; options.host.removeEventListener('click', capture, true); options.scope.signal.removeEventListener('abort', dispose); drawer?.(); drawer = null; anchor = null; options.feedback({ phase: 'disposed' }); };
  options.scope.signal.addEventListener('abort', dispose, { once: true }); if (!options.scope.active) dispose();
  return { open, dispose };
}
