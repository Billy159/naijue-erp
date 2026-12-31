import { formatBeijingTime } from '../../replenishment/print-a4.ts';
import type {
  ReplenishmentOrderSummaryDto,
  ReplenishmentProductStockDto,
  ReplenishmentPublicLineDto,
  ReplenishmentPublicOrderDetailDto,
  ReplenishmentStoreOption,
  ReplenishmentTrackingResultDto,
} from '../../../../../packages/application/src/replenishment-contracts.ts';
import { decodeBarcodeFromRgba } from '../../products/barcode-decoder.ts';
import { createPublicReplenishmentClient, ReplenishmentHttpError, type PublicReplenishmentClient } from '../../replenishment/public-http-client.ts';
import {
  buildOrderedStoreChoices,
  loadMobilePendingCreate,
  mobilePendingTokenScope,
  removeMobilePendingCreate,
  saveMobilePendingCreate,
  shouldClearMobilePendingSubmit,
  type MobileCartItem as CartItem,
} from '../pages/replenish/store-order.ts';

interface WithdrawConfirmTarget { readonly id: string; readonly number: string; readonly hallId: string; readonly isRetry?: boolean; }
interface SearchCacheEntry { readonly items: readonly ReplenishmentProductStockDto[]; readonly complete: boolean; readonly ts: number; }
declare global { interface Window { __njInitTab?: 'form' | 'list' | undefined; } }

const LS_HALL = 'naijue.replenish.public.hallId', LS_AUTHOR = 'naijue.replenish.public.author';
const COOKIE_HALL = 'nj_replenish_pub_hall', COOKIE_AUTHOR = 'nj_replenish_pub_author', COOKIE_MAX_AGE_SEC = 365 * 24 * 3600;
const LS_RETRY_PREFIX = 'naijue.replenish.public.retry.';
const SEARCH_CACHE_TTL_MS = 45_000, SEARCH_PAGE_LIMIT = 10;

const parseStockBigInt = (raw: string | null): bigint | null => { if (raw === null) return null; try { return BigInt(raw); } catch { return null; } };
const isSafeHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url);
const colorKeyOf = (c: { readonly colorName: string; readonly fitName: string | null }) => `${c.colorName}|${c.fitName ?? ''}`;
const colorLabelOf = (c: { readonly colorName: string; readonly fitName: string | null }) => {
  const sf = c.fitName ? c.fitName.split('（')[0]!.trim() : '';
  return sf && sf !== '均码' && sf !== '标准' ? `${c.colorName}/${sf}` : c.colorName;
};

function readCookieValue(name: string): string {
  try {
    const prefix = `${name}=`;
    for (const part of document.cookie.split(';')) { const t = part.trim(); if (t.startsWith(prefix)) return decodeURIComponent(t.slice(prefix.length)); }
  } catch {}
  return '';
}
function writeCookieValue(name: string, value: string): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = value ? `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}; SameSite=Lax${secure}` : `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch {}
}
function readMobilePref(lsKey: string, cookieName: string): string {
  let lsVal = '';
  try { lsVal = localStorage.getItem(lsKey) ?? ''; } catch {}
  if (lsVal) { if (readCookieValue(cookieName) !== lsVal) writeCookieValue(cookieName, lsVal); return lsVal; }
  const ckVal = readCookieValue(cookieName);
  if (ckVal) { try { localStorage.setItem(lsKey, ckVal); } catch {} return ckVal; }
  return '';
}
function writeMobilePref(lsKey: string, cookieName: string, value: string): void {
  try { if (value) localStorage.setItem(lsKey, value); else localStorage.removeItem(lsKey); } catch {}
  writeCookieValue(cookieName, value);
}

function readMobileRetries(): WithdrawConfirmTarget[] {
  const out: WithdrawConfirmTarget[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(LS_RETRY_PREFIX)) continue;
      const raw = JSON.parse(localStorage.getItem(k) ?? 'null');
      if (raw && typeof raw.id === 'string' && typeof raw.number === 'string' && typeof raw.hallId === 'string') out.push({ id: raw.id, number: raw.number, hallId: raw.hallId });
    }
  } catch {}
  return out;
}

function groupDetailLines(lines: readonly ReplenishmentPublicLineDto[]) {
  const m = new Map<string, { code: string; name: string; color: string; pairs: string[]; total: number }>();
  for (const l of lines) {
    const color = colorLabelOf(l), k = `${l.productId}|${color}`;
    if (!m.has(k)) m.set(k, { code: l.productCode, name: l.productName, color, pairs: [], total: 0 });
    const row = m.get(k)!;
    row.pairs.push(`${l.sizeName}×${l.quantity}`);
    row.total += l.quantity;
  }
  return [...m.values()];
}

type ChildNodeLike = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, ...children: ChildNodeLike[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}
function makeAlert(tone: 'warning' | 'danger' | 'transfer', label: string, bodyNodes: readonly ChildNodeLike[], actionBtn?: HTMLButtonElement): HTMLDivElement {
  const bar = h('div', `mrp-alert mrp-alert--${tone}`, h('div', 'mrp-alert-main', h('span', 'mrp-alert-label', label), ...bodyNodes));
  if (actionBtn) bar.appendChild(h('div', 'mrp-alert-actions', actionBtn));
  return bar;
}
const makeStatusTag = (tone: 'success' | 'warning' | 'info', label: string): HTMLSpanElement => h('span', `mrp-status mrp-status--${tone}`, h('i'), label);
function makeLink(label: string, onClick: () => void, opts?: { danger?: boolean; disabled?: boolean }): HTMLButtonElement {
  const btn = h('button', `mrp-link${opts?.danger ? ' mrp-link--danger' : ''}`, label);
  btn.type = 'button';
  if (opts?.disabled) btn.disabled = true;
  btn.addEventListener('click', onClick);
  return btn;
}

interface MobileReplenishOptions { readonly token?: string; readonly client?: PublicReplenishmentClient; }

export function mountMobileReplenishApp(root: HTMLElement, options: MobileReplenishOptions): { destroy(): void } {
  const client = options.client ?? createPublicReplenishmentClient(options.token ?? '');
  const tokenScope = mobilePendingTokenScope(options.token);
  const savedPending = loadMobilePendingCreate(tokenScope);

  // Preserve early interaction on the 0ms static HTML shell before JS booted
  const earlySearchEl = root.querySelector<HTMLInputElement>('#mrp-search-input');
  const earlySearchFocused = Boolean(earlySearchEl && document.activeElement === earlySearchEl);
  const earlySearchValue = earlySearchEl?.value ?? '';
  const initialTab: 'form' | 'list' = window.__njInitTab === 'list' ? 'list' : 'form';
  delete window.__njInitTab;

  let destroyed = false, subTab: 'form' | 'list' = initialTab;
  let stores: readonly ReplenishmentStoreOption[] = [];
  let hallId = savedPending?.hallId ?? readMobilePref(LS_HALL, COOKIE_HALL);
  let authorName = savedPending?.authorName ?? readMobilePref(LS_AUTHOR, COOKIE_AUTHOR);
  let note = savedPending?.note ?? '', search = earlySearchValue;
  let suggestions: readonly ReplenishmentProductStockDto[] = [];
  let activeProduct: ReplenishmentProductStockDto | null = null, activeColor = '';
  let cart: Record<string, CartItem> = savedPending?.cart ? { ...savedPending.cart } : {};
  let orders: readonly ReplenishmentOrderSummaryDto[] = [];
  const tracksByNo: Record<string, ReplenishmentTrackingResultDto> = {}, trackingInFlight = new Set<string>();
  let busy = false, pendingSubmit = Boolean(savedPending), linkError = '', ordersErr = '';
  let scanning = false, cameraFallbackHint = '';
  let retryWithdraws: readonly WithdrawConfirmTarget[] = readMobileRetries();
  let withdrawConfirm: WithdrawConfirmTarget | null = null;
  let editingOrder: ReplenishmentPublicOrderDetailDto | null = null;
  let editConfirmOrder: ReplenishmentPublicOrderDetailDto | null = null;
  let abandonPendingConfirm = false;
  const expandedOrders = new Set<string>(), detailById: Record<string, ReplenishmentPublicOrderDetailDto> = {};
  const detailLoadingIds = new Set<string>(), detailErrById: Record<string, string> = {};

  let submitKey = savedPending?.key ?? `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  let stream: MediaStream | null = null, scanTimer: number | undefined, scanSeq = 0;
  let searchTimer: number | undefined, searchSeq = 0, searchAbort: AbortController | null = null;
  const searchCache = new Map<string, SearchCacheEntry>();
  let ordersLoading = false;
  let ordersSeq = 0, toastTimer: number | undefined;
  let lastStoreSig = '', lastStaffSig = '';

  const formLocked = () => busy || pendingSubmit;
  const rotateSubmitKey = () => { if (!pendingSubmit) submitKey = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; };
  const getOrderedStores = () => buildOrderedStoreChoices(stores, null);
  const getActiveStoreStaff = () => stores.find(s => s.hallId === hallId)?.staffNames?.filter(name => name.trim()) ?? [];
  const hasValidStaff = () => Boolean(hallId && authorName && getActiveStoreStaff().includes(authorName));
  const getCartList = () => Object.values(cart);
  const hasDraft = () => getCartList().length > 0 || note.trim().length > 0;

  // Persistent DOM shell (inputs & selects stay mounted to protect focus & IME composition)
  const shell = h('div', 'nj-theme mrp-shell');
  const formTabBtn = h('button', 'mrp-tab', h('span', 'mrp-tab-title', '填补货单'));
  formTabBtn.type = 'button';
  const pendingBadgeEl = h('span', 'mrp-tab-badge');
  pendingBadgeEl.hidden = true;
  const listTabBtn = h('button', 'mrp-tab', h('span', 'mrp-tab-title', h('span', '', '本店进度'), pendingBadgeEl));
  listTabBtn.type = 'button';
  shell.appendChild(h('div', 'mrp-header', h('div', 'mrp-title', '杰威亚补货表'), h('div', 'mrp-tabs', formTabBtn, listTabBtn)));

  const toastDot = h('span', 'mrp-toast-dot'), toastText = h('span');
  const toastBox = h('div', 'mrp-toast', toastDot, toastText), toastWrap = h('div', 'mrp-toast-wrap', toastBox);
  toastWrap.hidden = true;
  shell.appendChild(toastWrap);
  const showToast = (msg: string, kind: 'info' | 'success' | 'warning' = 'info') => {
    window.clearTimeout(toastTimer);
    toastBox.className = `mrp-toast mrp-toast--${kind}`;
    toastText.textContent = msg;
    toastWrap.hidden = false;
    toastTimer = window.setTimeout(() => { toastWrap.hidden = true; }, kind === 'warning' ? 3200 : 2800);
  };

  const formBody = h('div', 'mrp-body'), formRetrySlot = h('div'), pendingBannerSlot = h('div'), editingBannerSlot = h('div');
  formRetrySlot.hidden = true; pendingBannerSlot.hidden = true; editingBannerSlot.hidden = true;

  const storeSelect = h('select', 'mrp-native-select');
  storeSelect.id = 'mrp-store-select'; storeSelect.setAttribute('aria-label', '选择所属门店');
  const storeLabel = h('label', 'mrp-field-label', '门店 ', h('em', 'mrp-req', '*'));
  storeLabel.htmlFor = 'mrp-store-select';
  const staffLabel = h('label', 'mrp-field-label', '营业员 ', h('em', 'mrp-req', '*'));
  const staffSelect = h('select', 'mrp-native-select');
  staffSelect.id = 'mrp-staff-select'; staffSelect.required = true;
  staffLabel.htmlFor = staffSelect.id;
  const staffWrap = h('div', 'mrp-native-select-wrap', staffSelect);
  const storeCard = h('div', 'mrp-card', h('div', 'mrp-grid-2',
    h('div', 'mrp-field', storeLabel, h('div', 'mrp-native-select-wrap', storeSelect)),
    h('div', 'mrp-field', staffLabel, staffWrap),
  ));

  const searchInput = h('input', 'mrp-input');
  searchInput.id = 'mrp-search-input'; searchInput.type = 'text'; searchInput.autocomplete = 'off';
  searchInput.setAttribute('aria-label', '搜索货号'); searchInput.placeholder = '输入货号或品名查库存'; searchInput.value = search;
  const searchClearBtn = h('button', 'mrp-input-clear', '×');
  searchClearBtn.type = 'button'; searchClearBtn.setAttribute('aria-label', '清空搜索'); searchClearBtn.hidden = !search;
  const scanBtn = h('button', 'mrp-btn mrp-btn--secondary', '扫吊牌');
  scanBtn.type = 'button';
  const dropdownEl = h('div', 'mrp-search-dropdown');
  dropdownEl.setAttribute('role', 'listbox'); dropdownEl.hidden = true;
  const searchRowEl = h('div', 'mrp-search-row', h('div', 'mrp-search-wrap', h('div', 'mrp-input-wrap', searchInput, searchClearBtn)), scanBtn, dropdownEl);
  const activeProdEl = h('div', 'mrp-active-prod');
  activeProdEl.hidden = true;
  const searchCard = h('div', 'mrp-card', searchRowEl, activeProdEl);

  const cartSummaryEl = h('span', 'mrp-cart-summary', '0 款 · 0 件'), cartBodyEl = h('div');
  const cartCard = h('div', 'mrp-card mrp-card--flush', h('div', 'mrp-cart-head', h('strong', '', '已添加补货'), cartSummaryEl), cartBodyEl);

  const noteInput = h('textarea', 'mrp-textarea');
  noteInput.rows = 2; noteInput.placeholder = '输入备注或辅料需求（可选）'; noteInput.value = note;
  const noteCard = h('div', 'mrp-card', h('div', 'mrp-field', h('span', 'mrp-field-label', '备注'), noteInput));
  formBody.append(formRetrySlot, pendingBannerSlot, editingBannerSlot, storeCard, searchCard, cartCard, noteCard);

  const footerTotalEl = h('span', 'mrp-footer-total', '共 0 款 · 合计 0 件');
  const submitBtn = h('button', 'mrp-btn mrp-btn--primary', '提交补货单');
  submitBtn.type = 'button';
  const footerEl = h('div', 'mrp-footer', footerTotalEl, submitBtn);

  const listBody = h('div', 'mrp-body mrp-body--list'), listRetrySlot = h('div'), listContentEl = h('div');
  listRetrySlot.hidden = true;
  listBody.append(listRetrySlot, listContentEl);

  const scanOverlaySlot = h('div'), modalSlot = h('div');
  let videoEl: HTMLVideoElement | null = null, scanFileInputEl: HTMLInputElement | null = null;
  shell.append(formBody, footerEl, listBody, scanOverlaySlot, modalSlot);

  const syncNoteHeight = () => { if (formBody.hidden) return; noteInput.style.height = 'auto'; noteInput.style.height = `${Math.min(108, Math.max(54, noteInput.scrollHeight))}px`; };
  const renderLinkError = () => {
    if (!linkError) return false;
    stopCamera(); window.clearTimeout(searchTimer); searchAbort?.abort();
    root.replaceChildren(h('div', 'nj-theme mrp-empty-page', h('div', 'mrp-empty-card', h('div', 'mrp-empty-title', '杰威亚补货表链接不可用'), h('div', 'mrp-empty-desc', linkError))));
    return true;
  };

  const buildRetryBanners = (container: HTMLElement) => {
    container.replaceChildren();
    if (!retryWithdraws.length) { container.hidden = true; return; }
    container.hidden = false;
    const wrap = h('div', 'mrp-stack mrp-stack--sm');
    const locked = formLocked();
    for (const rw of retryWithdraws) {
      const btn = h('button', 'mrp-btn mrp-btn--sm', '重试恢复');
      btn.type = 'button'; btn.disabled = locked;
      btn.addEventListener('click', () => {
        if (formLocked()) return;
        if (hasDraft()) { withdrawConfirm = { ...rw, isRetry: true }; renderModal(); } else void executeWithdraw(rw);
      });
      wrap.appendChild(makeAlert('warning', '待恢复', [`刚才撤回 ${rw.number} 未收到确认，点右侧可安全找回原单。`], btn));
    }
    container.appendChild(wrap);
  };

  const renderTabs = () => {
    formTabBtn.classList.toggle('is-active', subTab === 'form');
    listTabBtn.classList.toggle('is-active', subTab === 'list');
    const pendingCount = orders.filter(o => o.status === 'PENDING').length;
    pendingBadgeEl.textContent = String(pendingCount); pendingBadgeEl.hidden = pendingCount <= 0;
    formBody.hidden = subTab !== 'form'; footerEl.hidden = subTab !== 'form'; listBody.hidden = subTab !== 'list';
    if (subTab === 'form') syncNoteHeight();
  };

  const syncStoreAndStaff = () => {
    const locked = formLocked(), ordered = getOrderedStores();
    const missingPendingStore = Boolean(pendingSubmit && hallId && !ordered.some(c => c.value === hallId));
    const storeSig = `${missingPendingStore ? '1' : '0'}|${ordered.map(c => `${c.value}:${c.label}`).join(',')}`;
    if (storeSig !== lastStoreSig) {
      lastStoreSig = storeSig;
      storeSelect.replaceChildren();
      if (!ordered.length) {
        const opt = document.createElement('option');
        opt.value = missingPendingStore ? hallId : ''; opt.textContent = missingPendingStore ? '原提交门店' : '加载门店中…';
        storeSelect.appendChild(opt);
      } else {
        if (missingPendingStore) { const opt = document.createElement('option'); opt.value = hallId; opt.textContent = '原提交门店'; storeSelect.appendChild(opt); }
        for (const c of ordered) { const opt = document.createElement('option'); opt.value = c.value; opt.textContent = c.label; storeSelect.appendChild(opt); }
      }
    }
    storeSelect.value = hallId; storeSelect.disabled = locked || Boolean(editingOrder) || !ordered.length; storeSelect.classList.toggle('is-placeholder', !hallId);

    const activeStaff = getActiveStoreStaff();
    const sig = JSON.stringify(activeStaff);
    if (sig !== lastStaffSig) {
      lastStaffSig = sig;
      const placeholder = h('option', '', activeStaff.length ? '请选择营业员' : '暂无关联营业员');
      placeholder.value = ''; placeholder.disabled = true;
      staffSelect.replaceChildren(placeholder);
      for (const name of activeStaff) {
        const option = h('option', '', name);
        option.value = name; staffSelect.appendChild(option);
      }
    }
    staffSelect.value = hasValidStaff() ? authorName : '';
    staffSelect.disabled = locked || !activeStaff.length;
    staffSelect.classList.toggle('is-placeholder', !staffSelect.value);
    submitBtn.disabled = busy || !hasValidStaff();
  };

  const renderSuggestions = () => {
    if (!suggestions.length || formLocked()) { dropdownEl.hidden = true; dropdownEl.replaceChildren(); return; }
    dropdownEl.hidden = false;
    const frag = document.createDocumentFragment();
    for (const pr of suggestions) {
      const opt = h('button', 'mrp-search-option',
        h('span', 'mrp-search-main', h('strong', 'mrp-search-code', pr.productCode), h('span', 'mrp-search-name', pr.productName)),
        h('span', `mrp-search-stock${pr.totalStock === null ? ' is-unknown' : BigInt(pr.totalStock) <= 0n && BigInt(pr.totalOtherStock ?? '0') > 0n ? ' is-other' : ''}`, pr.totalStock === null ? '余 —' : BigInt(pr.totalStock) > 0n ? `余 ${pr.totalStock}` : BigInt(pr.totalOtherStock ?? '0') > 0n ? `外厅 ${pr.totalOtherStock}` : '余 0'),
      );
      opt.type = 'button'; opt.setAttribute('role', 'option');
      opt.addEventListener('click', () => pickProd(pr));
      frag.appendChild(opt);
    }
    dropdownEl.replaceChildren(frag);
  };

  const renderActiveProduct = () => {
    const colorObj = activeProduct?.colors.find(c => colorKeyOf(c) === activeColor) ?? activeProduct?.colors[0] ?? null;
    if (!activeProduct || !colorObj) { activeProdEl.hidden = true; activeProdEl.replaceChildren(); return; }
    const pr = activeProduct;
    activeProdEl.hidden = false;
    const head = h('div', 'mrp-active-head', h('span', 'mrp-active-title', `${pr.productCode} · ${pr.productName}`),
      makeLink('搜下一款', () => { activeProduct = null; search = ''; searchInput.value = ''; searchClearBtn.hidden = true; renderActiveProduct(); searchInput.focus(); }),
    );
    const colorRow = h('div', 'mrp-color-row'), activeCk = colorKeyOf(colorObj);
    for (const c of pr.colors) {
      const ck = colorKeyOf(c), lbl = colorLabelOf(c), pCnt = c.sizes.reduce((a, sz) => a + (cart[sz.skuId]?.quantity ?? 0), 0);
      const btn = h('button', `mrp-btn mrp-btn--sm ${ck === activeCk ? 'mrp-btn--primary' : 'mrp-btn--secondary'}`, `${lbl}${pCnt > 0 ? ` · ${pCnt}` : ''}`);
      btn.type = 'button'; btn.addEventListener('click', () => { activeColor = ck; renderActiveProduct(); });
      colorRow.appendChild(btn);
    }
    const sizeGrid = h('div', 'mrp-size-grid'), colorLbl = colorLabelOf(colorObj);
    const transferTips: string[] = [], overSizes: string[] = [];
    for (const sz of colorObj.sizes) {
      const q = cart[sz.skuId]?.quantity ?? 0, stockNum = parseStockBigInt(sz.stock);
      const otherNum = parseStockBigInt(sz.otherStock ?? '0') ?? 0n;
      const otherStoreCnt = sz.otherStoreCount ?? 0;
      const qBig = BigInt(q);
      const whAvail = stockNum !== null && stockNum > 0n ? stockNum : 0n;
      const isTransfer = q > 0 && stockNum !== null && qBig > stockNum && qBig <= whAvail + otherNum;
      const isOver = q > 0 && stockNum !== null && qBig > whAvail + otherNum;
      if (isTransfer) transferTips.push(`${sz.sizeName}（外厅 ${otherNum.toString()} 件${otherStoreCnt > 0 ? `·${otherStoreCnt} 家店` : ''}）`);
      if (isOver) overSizes.push(sz.sizeName);
      const cell = h('div', `mrp-size-cell${q > 0 ? (isOver ? ' is-over' : isTransfer ? ' is-transfer' : ' is-picked') : ''}`);
      cell.addEventListener('click', () => tap(pr, colorLbl, sz, 1));
      if (q > 0) {
        const minusBtn = h('button', 'mrp-size-minus', h('span', '', '−'));
        minusBtn.type = 'button'; minusBtn.setAttribute('aria-label', `减少 ${sz.sizeName}`);
        minusBtn.addEventListener('click', e => { e.stopPropagation(); tap(pr, colorLbl, sz, -1); });
        cell.appendChild(minusBtn);
      }
      const stockCls = stockNum === null ? ' is-zero' : stockNum > 0n ? '' : otherNum > 0n ? ' is-other' : ' is-zero';
      const stockTxt = stockNum === null ? '余—' : stockNum > 0n ? `余${stockNum.toString()}` : otherNum > 0n ? `外厅${otherNum.toString()}` : '余0';
      cell.append(h('div', 'mrp-size-name', sz.sizeName), h('div', `mrp-size-stock${stockCls}`, stockTxt));
      if (q > 0) cell.appendChild(h('span', 'mrp-size-badge', `×${q}`));
      sizeGrid.appendChild(cell);
    }
    const nodes: Node[] = [head, colorRow, sizeGrid];
    if (transferTips.length) nodes.push(makeAlert('transfer', '调货', [`总仓不足，需外厅调货：${transferTips.join('；')}，发货可能稍慢`]));
    if (overSizes.length) nodes.push(makeAlert('danger', '不足', [`${overSizes.join('、')} 超出总仓及外厅可用库存`]));
    activeProdEl.replaceChildren(...nodes);
  };

  const clearForm = () => {
    cart = {}; note = ''; noteInput.value = ''; activeProduct = null; activeColor = ''; search = ''; searchInput.value = ''; suggestions = [];
    rotateSubmitKey(); syncNoteHeight(); renderActiveProduct();
  };
  const exitEdit = () => { editingOrder = null; clearForm(); renderFormLocksAndBanners(); };
  const enterEdit = (detail: ReplenishmentPublicOrderDetailDto) => {
    editingOrder = detail; hallId = detail.hallId;
    authorName = getActiveStoreStaff().includes(detail.authorName) ? detail.authorName : detail.authorName;
    cart = {};
    for (const line of detail.lines) cart[line.skuId] = { skuId: line.skuId, productCode: line.productCode, productName: line.productName, colorName: colorLabelOf(line), sizeName: line.sizeName, quantity: line.quantity, stockRef: null };
    note = detail.note; noteInput.value = note; subTab = 'form';
    renderActiveProduct(); renderTabs(); renderFormLocksAndBanners(); renderModal();
  };
  const beginEdit = async (order: ReplenishmentOrderSummaryDto) => {
    try {
      const res = await client.getOrderDetail(order.id, order.hallId);
      if (destroyed) return;
      if (!res.order.canEdit) { showToast('仓库已打单，不能修改', 'warning'); loadOrders(order.hallId); return; }
      if (hasDraft()) { editConfirmOrder = res.order; renderModal(); return; }
      enterEdit(res.order);
    } catch (e) { if (!destroyed) showToast(e instanceof Error ? e.message : '读取补货单失败', 'warning'); }
  };
  const loadCartProduct = async (code: string) => {
    try {
      const r = await client.searchProductStock(code, undefined, hallId);
      if (destroyed) return;
      const product = r.items.find(p => p.productCode === code);
      if (!product) { showToast(`未找到款号 ${code}`, 'warning'); return; }
      pickProd(product);
    } catch (e) { if (!destroyed) showToast(e instanceof Error ? e.message : '商品加载失败', 'warning'); }
  };

  const renderCartAndFooter = () => {
    const locked = formLocked(), cartList = getCartList();
    const totalQty = cartList.reduce((a, b) => a + b.quantity, 0), styleCount = new Set(cartList.map(i => i.productCode)).size;
    cartSummaryEl.textContent = `${styleCount} 款 · ${totalQty} 件`;
    footerTotalEl.textContent = `共 ${styleCount} 款 · 合计 ${totalQty} 件`;
    if (!cartList.length) {
      cartBodyEl.replaceChildren(h('div', 'mrp-cart-empty', '暂未添加商品'));
    } else {
      const grouped = new Map<string, { code: string; color: string; pairs: string[]; total: number; skuIds: string[] }>();
      for (const it of cartList) {
        const k = `${it.productCode}|${it.colorName}`;
        if (!grouped.has(k)) grouped.set(k, { code: it.productCode, color: it.colorName, pairs: [], total: 0, skuIds: [] });
        const r = grouped.get(k)!;
        r.pairs.push(`${it.sizeName}×${it.quantity}`); r.total += it.quantity; r.skuIds.push(it.skuId);
      }
      const listEl = h('div', 'mrp-cart-list');
      for (const r of grouped.values()) {
        listEl.appendChild(h('div', 'mrp-cart-row',
          h('div', 'mrp-cart-row-main', h('div', 'mrp-cart-row-title', h('strong', 'mrp-search-code', r.code), h('span', 'mrp-cart-row-color', r.color)), h('div', 'mrp-cart-row-sizes', r.pairs.join('、'))),
          h('div', 'mrp-cart-row-right', h('strong', 'mrp-cart-row-qty', `${r.total} 件`),
            makeLink('改', () => { void loadCartProduct(r.code); }, { disabled: locked }),
            makeLink('删', () => { const next = { ...cart }; for (const id of r.skuIds) delete next[id]; cart = next; rotateSubmitKey(); renderActiveProduct(); renderCartAndFooter(); }, { danger: true, disabled: locked })),
        ));
      }
      cartBodyEl.replaceChildren(listEl);
    }
    submitBtn.disabled = busy || !hasValidStaff(); submitBtn.replaceChildren();
    if (busy) submitBtn.appendChild(h('span', 'mrp-btn-spin'));
    submitBtn.appendChild(document.createTextNode(busy ? '提交中…' : editingOrder ? '保存修改' : pendingSubmit ? '重试确认提交' : '提交补货单'));
  };

  const renderFormLocksAndBanners = () => {
    const locked = formLocked();
    buildRetryBanners(formRetrySlot); buildRetryBanners(listRetrySlot);
    editingBannerSlot.hidden = !editingOrder;
    if (editingOrder) {
      const cancel = h('button', 'mrp-btn mrp-btn--sm', '取消修改'); cancel.type = 'button'; cancel.addEventListener('click', exitEdit);
      editingBannerSlot.replaceChildren(h('div', 'mrp-edit-banner', h('span', '', `正在修改 ${editingOrder.number}`), cancel));
    } else editingBannerSlot.replaceChildren();
    if (pendingSubmit && !busy) {
      pendingBannerSlot.hidden = false;
      const abandonBtn = h('button', 'mrp-btn mrp-btn--sm', '放弃待提交草稿');
      abandonBtn.type = 'button';
      abandonBtn.addEventListener('click', () => { abandonPendingConfirm = true; renderModal(); });
      pendingBannerSlot.replaceChildren(makeAlert('warning', '待确认', ['上次提交没收到服务器回复，已锁住当前内容防止重复下单；请直接点底部「重试确认提交」核实结果。'], abandonBtn));
    } else { pendingBannerSlot.hidden = true; pendingBannerSlot.replaceChildren(); }
    searchInput.disabled = locked; searchClearBtn.hidden = !search || locked; scanBtn.disabled = locked; noteInput.disabled = locked;
    syncStoreAndStaff(); renderSuggestions(); renderCartAndFooter();
  };

  const renderOrdersList = () => {
    const locked = formLocked();
    if (ordersLoading) {
      listContentEl.replaceChildren(h('div', 'mrp-list-empty', '正在读取本店进度…'));
      return;
    }
    if (ordersErr) {
      listContentEl.replaceChildren(makeAlert('danger', '加载失败', [ordersErr], makeLink('重试', () => loadOrders(hallId))));
      return;
    }
    if (!orders.length) { listContentEl.replaceChildren(h('div', 'mrp-list-empty', '本店暂无补货记录')); return; }
    const stack = h('div', 'mrp-stack');
    for (const o of orders) {
      const isDone = o.status === 'COMPLETED', isExpanded = expandedOrders.has(o.id);
      const detail = detailById[o.id], detailLoading = detailLoadingIds.has(o.id), detailErr = detailErrById[o.id];
      const card = h('div', 'mrp-card mrp-order-card',
        h('div', 'mrp-order-head', h('strong', 'mrp-search-code', o.number), isDone ? makeStatusTag('success', '已完成') : makeStatusTag('warning', '待处理')),
        h('div', 'mrp-order-meta', `${formatBeijingTime(o.createdAt)} · ${o.authorName} · 共 ${o.totalQuantity} 件`),
      );
      const catTags = h('div', 'mrp-cat-tags');
      if (o.categories.length) for (const c of o.categories) catTags.appendChild(h('span', 'mrp-cat-tag', `${c.categoryName} ${c.quantity}`));
      else catTags.appendChild(h('span', 'mrp-muted-sub', '仅备注'));
      const catRow = h('div', 'mrp-order-cats', catTags);
      if (o.totalQuantity > 0) catRow.appendChild(makeLink(isExpanded ? '收起明细 ▴' : '看明细 ▾', () => { void toggleOrderDetail(o); }));
      card.appendChild(catRow);
      if (isExpanded) {
        const box = h('div', 'mrp-detail-box');
        if (detailLoading) box.appendChild(h('div', 'mrp-detail-loading', '正在加载商品明细…'));
        else if (detailErr) box.appendChild(h('div', 'mrp-detail-error', h('span', '', detailErr), makeLink('重试', () => { void loadOrderDetail(o); })));
        else {
          const groupedLines = detail ? groupDetailLines(detail.lines) : [];
          if (!groupedLines.length) box.appendChild(h('div', 'mrp-muted-sub', '无商品明细'));
          else for (const row of groupedLines) box.appendChild(h('div', 'mrp-detail-row',
            h('div', 'mrp-detail-row-main', h('div', '', h('strong', 'mrp-search-code', row.code), h('span', 'mrp-detail-row-color', row.color)), h('div', 'mrp-detail-row-pairs', row.pairs.join('、'))),
            h('strong', 'mrp-detail-row-qty', `${row.total}件`),
          ));
        }
        card.appendChild(box);
      }
      if (o.note) card.appendChild(h('div', 'mrp-order-note', `备注：${o.note}`));
      if (o.canEdit) {
        card.appendChild(h('div', 'mrp-order-sep mrp-order-actions', h('span', 'mrp-muted-sub', '仓库未打印，可修改'),
          makeLink('撤回', () => { withdrawConfirm = { id: o.id, number: o.number, hallId: o.hallId }; renderModal(); }, { danger: true, disabled: locked }),
          makeLink('修改', () => { void beginEdit(o); }, { disabled: locked })));
      } else if (o.status === 'PENDING') {
        card.appendChild(h('div', 'mrp-order-sep mrp-muted-sub', '仓库已打单，不可修改'));
      }
      if (isDone) {
        for (let idx = 0; idx < o.trackings.length; idx++) {
          const tk = o.trackings[idx]!, tr = tracksByNo[tk.no];
          const fallbackUrl = `https://www.kuaidi100.com/chaxun?nu=${encodeURIComponent(tk.no)}`;
          const queryUrl = tr?.queryUrl && isSafeHttpUrl(tr.queryUrl) ? tr.queryUrl : fallbackUrl;
          const copyBtn = h('button', 'mrp-copy-btn', '复制');
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', () => { void navigator.clipboard?.writeText(tk.no).catch(() => {}); showToast(`已复制 ${tk.no}`, 'success'); });
          const carrierLabel = tr?.carrier && tr.carrier !== '快递包裹' ? tr.carrier : tk.carrier;
          const trackWrap = h('div', 'mrp-order-sep mrp-order-track-wrap',
            h('div', 'mrp-track-head',
              h('span', 'mrp-search-code mrp-track-no', `${o.trackings.length > 1 ? `箱${idx + 1} · ` : ''}${carrierLabel} ${tk.no}`),
              copyBtn,
            ),
          );
          if (tr?.tracks.length) trackWrap.appendChild(h('div', 'mrp-track-box', `${tr.tracks[0]!.time} ${tr.tracks[0]!.description}`));
          else trackWrap.appendChild(h('div', 'mrp-track-box mrp-order-row-between', h('span', '', '点击直查完整物流'), makeLink('查轨迹 →', () => { window.open(queryUrl, '_blank', 'noopener,noreferrer'); })));
          card.appendChild(trackWrap);
        }
        if (!o.trackings.length) card.appendChild(h('div', 'mrp-order-sep mrp-muted-sub', '已完成（无单号 / 自送）'));
      }
      stack.appendChild(card);
    }
    listContentEl.replaceChildren(stack);
  };

  const renderModal = () => {
    if (abandonPendingConfirm) {
      const closeBtn = h('button', 'mrp-modal-close', '×'); closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', '关闭');
      closeBtn.addEventListener('click', () => { abandonPendingConfirm = false; renderModal(); });
      const cancelBtn = h('button', 'mrp-btn', '暂不放弃'); cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => { abandonPendingConfirm = false; renderModal(); });
      const confirmBtn = h('button', 'mrp-btn mrp-btn--danger', '确认放弃草稿'); confirmBtn.type = 'button';
      confirmBtn.addEventListener('click', () => {
        removeMobilePendingCreate(tokenScope, submitKey);
        abandonPendingConfirm = false;
        pendingSubmit = false;
        submitKey = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        renderModal();
        renderFormLocksAndBanners();
        renderOrdersList();
        showToast('已放弃上次待提交草稿，可重新编辑提交', 'info');
      });
      const copy = h('p', 'mrp-modal-copy', '放弃后将解除表单锁定，若上次请求已到服务器可能造成重复补货；确认已在「本店进度」核对过并放弃本次待提交草稿吗？');
      const dialog = h('div', 'mrp-modal-dialog', h('div', 'mrp-modal-head', '放弃待提交草稿？', closeBtn), h('div', 'mrp-modal-body', copy), h('div', 'mrp-modal-foot', cancelBtn, confirmBtn));
      dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
      const backdrop = h('div', 'mrp-modal-backdrop', dialog);
      backdrop.addEventListener('click', e => { if (e.target === backdrop) { abandonPendingConfirm = false; renderModal(); } });
      modalSlot.replaceChildren(backdrop);
      return;
    }
      if (editConfirmOrder) {
        const target = editConfirmOrder;
        const closeBtn = h('button', 'mrp-modal-close', '×'); closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', '关闭');
        closeBtn.addEventListener('click', () => { editConfirmOrder = null; renderModal(); });
        const cancelBtn = h('button', 'mrp-btn', '保留当前草稿'); cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => { editConfirmOrder = null; renderModal(); });
        const confirmBtn = h('button', 'mrp-btn mrp-btn--primary', '覆盖并修改'); confirmBtn.type = 'button';
        confirmBtn.addEventListener('click', () => { editConfirmOrder = null; renderModal(); enterEdit(target); });
        const dialog = h('div', 'mrp-modal-dialog', h('div', 'mrp-modal-head', '覆盖当前填单草稿？', closeBtn), h('div', 'mrp-modal-body', h('p', 'mrp-modal-copy', '当前填单页有未提交草稿，确认覆盖后载入原单进行修改。')), h('div', 'mrp-modal-foot', cancelBtn, confirmBtn));
        dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
        const backdrop = h('div', 'mrp-modal-backdrop', dialog);
        backdrop.addEventListener('click', e => { if (e.target === backdrop) { editConfirmOrder = null; renderModal(); } });
        modalSlot.replaceChildren(backdrop);
        return;
      }
      const target = withdrawConfirm;
      if (!target) { modalSlot.replaceChildren(); return; }
    const totalQty = getCartList().reduce((a, b) => a + b.quantity, 0);
    const closeBtn = h('button', 'mrp-modal-close', '×'); closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.addEventListener('click', () => { withdrawConfirm = null; renderModal(); });
    const cancelBtn = h('button', 'mrp-btn', target.isRetry ? '暂不恢复' : '先不撤回'); cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { withdrawConfirm = null; renderModal(); });
    const confirmBtn = h('button', 'mrp-btn mrp-btn--danger', target.isRetry ? '确认恢复并覆盖' : '确认撤回'); confirmBtn.type = 'button';
    confirmBtn.addEventListener('click', () => { void executeWithdraw(target); });
    const copy = h('p', 'mrp-modal-copy');
    if (target.isRetry) copy.append('继续恢复 ', h('strong', 'mrp-search-code', target.number), ' 的原单明细将覆盖当前填单页草稿，确认继续吗？');
    else copy.append('撤回 ', h('strong', 'mrp-search-code', target.number), ' 后原单将被取消；若只需调整货品、尺码或备注，请直接点「修改」。');
    const body = h('div', 'mrp-modal-body', copy);
    if (hasDraft()) body.appendChild(makeAlert('danger', '注意', [`当前填单页还有未提交的内容（${totalQty > 0 ? `共 ${totalQty} 件` : '含备注'}），继续操作将覆盖当前草稿。`]));
    const dialog = h('div', 'mrp-modal-dialog', h('div', 'mrp-modal-head', target.isRetry ? '确认重试恢复原单？' : '确认撤回补货单？', closeBtn), body, h('div', 'mrp-modal-foot', cancelBtn, confirmBtn));
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    const backdrop = h('div', 'mrp-modal-backdrop', dialog);
    backdrop.addEventListener('click', e => { if (e.target === backdrop) { withdrawConfirm = null; renderModal(); } });
    modalSlot.replaceChildren(backdrop);
  };

  const renderScanOverlay = () => {
    if (!scanning) { videoEl = null; scanFileInputEl = null; scanOverlaySlot.replaceChildren(); return; }
    const overlay = h('div', 'mrp-scan-overlay');
    if (!cameraFallbackHint) {
      videoEl = h('video', 'mrp-scan-video'); videoEl.playsInline = true; videoEl.muted = true;
      const frame = h('div', 'mrp-scan-frame'); frame.setAttribute('aria-hidden', 'true');
      overlay.appendChild(h('div', 'mrp-scan-viewport', videoEl, frame));
    } else { videoEl = null; overlay.appendChild(h('div', 'mrp-scan-fallback', cameraFallbackHint)); }
    overlay.appendChild(h('div', 'mrp-scan-tip', cameraFallbackHint ? '支持拍一张清晰的吊牌条码照本地识别' : '将吊牌一维条码对准蓝框'));
    const fileInput = h('input', 'mrp-hidden-input'); fileInput.type = 'file'; fileInput.accept = 'image/*'; fileInput.setAttribute('capture', 'environment');
    fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; fileInput.value = ''; void decodeBarcodeFromPhotoFile(f); });
    scanFileInputEl = fileInput;
    const photoBtn = h('button', 'mrp-btn mrp-btn--primary', '拍吊牌照片识别'); photoBtn.type = 'button'; photoBtn.addEventListener('click', () => scanFileInputEl?.click());
    const closeBtn = h('button', 'mrp-btn', '关闭'); closeBtn.type = 'button'; closeBtn.addEventListener('click', stopCamera);
    overlay.appendChild(h('div', 'mrp-scan-actions', fileInput, photoBtn, closeBtn));
    scanOverlaySlot.replaceChildren(overlay);
  };

  const stopCamera = () => {
    scanSeq++; window.clearInterval(scanTimer); scanTimer = undefined;
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    scanning = false; cameraFallbackHint = ''; renderScanOverlay();
  };

  const queryMissingTrackings = () => {
    if (subTab !== 'list') return;
    for (const o of orders) {
      if (o.status !== 'COMPLETED') continue;
      for (const tk of o.trackings) {
        if (tracksByNo[tk.no] || trackingInFlight.has(tk.no)) continue;
        trackingInFlight.add(tk.no);
        void client.queryTracking(tk.no).then(
          r => { trackingInFlight.delete(tk.no); if (destroyed) return; tracksByNo[tk.no] = r; if (subTab === 'list') renderOrdersList(); },
          () => { trackingInFlight.delete(tk.no); },
        );
      }
    }
  };

  const loadOrders = (targetHallId: string) => {
    if (!targetHallId) return;
    const seq = ++ordersSeq;
    ordersLoading = true;
    orders = []; ordersErr = ''; expandedOrders.clear(); detailLoadingIds.clear();
    for (const k of Object.keys(detailById)) delete detailById[k];
    for (const k of Object.keys(detailErrById)) delete detailErrById[k];
    writeMobilePref(LS_HALL, COOKIE_HALL, targetHallId);
    renderTabs(); renderOrdersList();
    void client.listOrders(targetHallId).then(
      r => {
        if (destroyed || seq !== ordersSeq) return;
        ordersLoading = false;
        orders = r.items;
        renderTabs();
        renderOrdersList();
        queryMissingTrackings();
      },
      e => {
        if (destroyed || seq !== ordersSeq) return;
        ordersLoading = false;
        ordersErr = e instanceof Error ? e.message : '加载本店进度失败';
        renderOrdersList();
      },
    );
  };

  const pickProd = (pr: ReplenishmentProductStockDto) => {
    window.clearTimeout(searchTimer); searchAbort?.abort(); searchSeq++;
    activeProduct = pr; activeColor = pr.colors[0] ? colorKeyOf(pr.colors[0]) : '';
    search = pr.productCode; searchInput.value = pr.productCode; searchClearBtn.hidden = !search || formLocked();
    suggestions = []; renderSuggestions(); renderActiveProduct();
  };

  const onSearch = (v: string) => {
    if (formLocked()) return;
    search = v; searchClearBtn.hidden = !v;
    window.clearTimeout(searchTimer); searchAbort?.abort();
    const seq = ++searchSeq, q = v.trim();
    if (!q) { suggestions = []; renderSuggestions(); return; }
    const qUpper = q.toUpperCase(), key = `${hallId}:${qUpper}`, now = Date.now(), exact = searchCache.get(key);
    if (exact && now - exact.ts < SEARCH_CACHE_TTL_MS) { suggestions = exact.items; renderSuggestions(); return; }
    for (let len = qUpper.length - 1; len >= 1; len--) {
      const hit = searchCache.get(`${hallId}:${qUpper.slice(0, len)}`);
      if (!hit || now - hit.ts >= SEARCH_CACHE_TTL_MS) continue;
      const narrowed = hit.items.filter(pr => pr.productCode.toUpperCase().includes(qUpper) || pr.productName.toUpperCase().includes(qUpper));
      if (narrowed.length > 0) { suggestions = narrowed; renderSuggestions(); }
      break;
    }
    searchTimer = window.setTimeout(() => {
      const ctrl = new AbortController(); searchAbort = ctrl;
      void client.searchProductStock(q, ctrl.signal, hallId).then(r => {
        if (destroyed || searchSeq !== seq || ctrl.signal.aborted) return;
        if (searchCache.size >= 120) { const oldest = searchCache.keys().next().value; if (oldest !== undefined) searchCache.delete(oldest); }
        searchCache.set(key, { items: r.items, complete: r.items.length < SEARCH_PAGE_LIMIT, ts: Date.now() });
        suggestions = r.items; renderSuggestions();
      }, () => {});
    }, 40);
  };

  const handleDecodedBarcode = async (raw: string) => {
    const code = raw.trim(); if (!code) return;
    stopCamera();
    try {
      const r = await client.searchProductStock(code, undefined, hallId);
      if (destroyed) return;
      if (r.items[0]) { pickProd(r.items[0]); showToast(`已识别 ${r.items[0].productCode}`, 'success'); }
      else { search = code; searchInput.value = code; searchClearBtn.hidden = false; showToast(`已扫出条码 ${code}，未匹配到启用款号`, 'warning'); }
    } catch { if (!destroyed) showToast(`已扫出条码 ${code}，查询商品失败请重试`, 'warning'); }
  };

  const decodeBarcodeFromPhotoFile = async (file: File | undefined) => {
    if (!file) return;
    showToast('正在识别吊牌条码…', 'info');
    try {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no-canvas');
      const drawScaled = (src: CanvasImageSource, sw: number, sh: number) => {
        const sc = Math.min(1, 1400 / Math.max(sw, sh)), w = Math.max(1, Math.round(sw * sc)), h2 = Math.max(1, Math.round(sh * sc));
        canvas.width = w; canvas.height = h2; ctx.drawImage(src, 0, 0, w, h2);
        return { w, h: h2 };
      };
      let dims: { w: number; h: number } | null = null;
      if (typeof Image === 'function' && typeof URL?.createObjectURL === 'function') {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
          dims = drawScaled(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
        } catch { /* fallback to createImageBitmap */ } finally { URL.revokeObjectURL(url); }
      }
      if (!dims && typeof createImageBitmap === 'function') {
        const bm = await createImageBitmap(file);
        try { dims = drawScaled(bm, bm.width, bm.height); } finally { bm.close(); }
      }
      if (!dims) throw new Error('image-decode-unavailable');
      const hit = decodeBarcodeFromRgba(ctx.getImageData(0, 0, dims.w, dims.h).data, dims.w, dims.h, true);
      if (hit) await handleDecodedBarcode(hit);
      else showToast('未识别出条码，请凑近拍清吊牌条码或直接输货号', 'warning');
    } catch { showToast('条码图片读取失败，请重试或直接输货号', 'warning'); }
  };

  const startScan = async () => {
    if (formLocked()) return;
    if (!navigator.mediaDevices?.getUserMedia) { cameraFallbackHint = '当前环境不支持实时取景，可直接点下方「拍吊牌照片识别」'; scanning = true; renderScanOverlay(); return; }
    const BD = (window as unknown as { BarcodeDetector?: new (o?: { formats?: string[] }) => { detect(s: HTMLVideoElement): Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
    const mySeq = ++scanSeq; cameraFallbackHint = ''; scanning = true; renderScanOverlay();
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (destroyed || scanSeq !== mySeq) { nextStream.getTracks().forEach(t => t.stop()); return; }
      stream = nextStream;
      if (videoEl) { videoEl.srcObject = nextStream; await videoEl.play(); }
      if (destroyed || scanSeq !== mySeq) { nextStream.getTracks().forEach(t => t.stop()); if (stream === nextStream) stream = null; return; }
      const nativeDet = BD ? new BD({ formats: ['code_128', 'ean_13', 'ean_8', 'code_39', 'qr_code'] }) : null;
      const scanCanvas = document.createElement('canvas'), scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
      let busyFrame = false;
      scanTimer = window.setInterval(async () => {
        if (busyFrame || destroyed || scanSeq !== mySeq || !videoEl || videoEl.readyState < 2) return;
        busyFrame = true;
        try {
          let raw: string | null = null;
          if (nativeDet) { try { raw = (await nativeDet.detect(videoEl))[0]?.rawValue?.trim() || null; } catch {} }
          if (!raw && scanCtx && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
            const sx = Math.floor(vw * 0.08), sw = Math.floor(vw * 0.84), sy = Math.floor(vh * 0.28), sh = Math.floor(vh * 0.44);
            const cw = Math.min(960, sw), ch = Math.max(1, Math.round((sh * cw) / sw));
            scanCanvas.width = cw; scanCanvas.height = ch;
            scanCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, cw, ch);
            raw = decodeBarcodeFromRgba(scanCtx.getImageData(0, 0, cw, ch).data, cw, ch, false);
          }
          if (scanSeq === mySeq && raw) await handleDecodedBarcode(raw);
        } catch {} finally { busyFrame = false; }
      }, 240);
    } catch {
      stream?.getTracks().forEach(t => t.stop()); stream = null;
      if (!destroyed && scanSeq === mySeq) { cameraFallbackHint = '未能开启实时摄像头，请检查微信相机权限，或直接点下方「拍吊牌照片识别」'; renderScanOverlay(); }
    }
  };

  const tap = (pr: ReplenishmentProductStockDto, color: string, sz: { readonly skuId: string; readonly sizeName: string; readonly stock: string | null }, delta: number) => {
    if (formLocked()) return;
    const nextQty = Math.min(9999, Math.max(0, (cart[sz.skuId]?.quantity ?? 0) + delta)), nextCart = { ...cart };
    if (!nextQty) delete nextCart[sz.skuId];
    else nextCart[sz.skuId] = { skuId: sz.skuId, productCode: pr.productCode, productName: pr.productName, colorName: color, sizeName: sz.sizeName, quantity: nextQty, stockRef: sz.stock };
    cart = nextCart; rotateSubmitKey(); renderActiveProduct(); renderCartAndFooter();
  };

  const submit = async () => {
    const items = getCartList().map(i => ({ skuId: i.skuId, quantity: i.quantity }));
    if (busy) return;
    if (!hallId) { showToast('请选择所属门店', 'warning'); return; }
    if (!hasValidStaff()) { showToast('请选择本店营业员', 'warning'); return; }
    if (!items.length && !note.trim()) { showToast('请先轻点尺码选货或填写备注', 'warning'); return; }
    busy = true; pendingSubmit = !editingOrder;
    const reqKey = submitKey;
    if (!editingOrder) saveMobilePendingCreate(tokenScope, { key: reqKey, hallId, authorName, note, cart });
    renderFormLocksAndBanners();
    try {
      const r = editingOrder
        ? await client.updateOrder(editingOrder.id, { hallId, authorName, note, items, expectedUpdatedAt: editingOrder.updatedAt })
        : await client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      if (destroyed) return;
      removeMobilePendingCreate(tokenScope, reqKey); pendingSubmit = false;
      submitKey = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const wasEditing = Boolean(editingOrder);
      editingOrder = null;
      cart = {}; note = ''; noteInput.value = ''; syncNoteHeight();
      activeProduct = null; search = ''; searchInput.value = ''; suggestions = []; subTab = 'list';
      showToast(wasEditing ? `已修改 ${r.order.number}` : r.order.status === 'WITHDRAWN' ? `原补货单 ${r.order.number} 已创建并已撤回` : `已提交 ${r.order.number}`, 'success');
      renderActiveProduct(); loadOrders(hallId);
    } catch (e) {
      if (destroyed) return;
      const wasEditing = Boolean(editingOrder);
      if (!wasEditing && shouldClearMobilePendingSubmit(e)) {
        removeMobilePendingCreate(tokenScope, reqKey);
        pendingSubmit = false;
        submitKey = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      if (wasEditing && e instanceof ReplenishmentHttpError && e.status === 409) {
        showToast(e.message, 'warning');
        loadOrders(hallId);
      } else showToast(e instanceof Error ? e.message : '提交失败，请重试确认', 'warning');
    } finally {
      if (!destroyed) { busy = false; renderTabs(); renderFormLocksAndBanners(); renderOrdersList(); }
    }
  };

  const executeWithdraw = async (target: WithdrawConfirmTarget) => {
    if (formLocked()) return;
    withdrawConfirm = null; renderModal(); busy = true;
    renderFormLocksAndBanners(); renderOrdersList();
    try {
      await client.withdrawOrder(target.id, target.hallId);
      if (destroyed) return;
      if (editingOrder?.id === target.id) {
        editingOrder = null;
        cart = {}; note = ''; noteInput.value = ''; syncNoteHeight();
        activeProduct = null; search = ''; searchInput.value = ''; suggestions = [];
        renderActiveProduct();
      }
      try { localStorage.removeItem(`${LS_RETRY_PREFIX}${target.id}`); } catch {}
      retryWithdraws = readMobileRetries();
      showToast(`已撤回 ${target.number}`, 'success');
      loadOrders(target.hallId);
    } catch (e) {
      if (destroyed) return;
      showToast(e instanceof Error ? e.message : '撤回失败，请重试', 'warning');
      loadOrders(target.hallId);
    } finally {
      if (!destroyed) { busy = false; renderTabs(); renderFormLocksAndBanners(); renderOrdersList(); }
    }
  };

  const loadOrderDetail = async (order: ReplenishmentOrderSummaryDto) => {
    const id = order.id, seq = ordersSeq;
    if (detailLoadingIds.has(id)) return;
    detailLoadingIds.add(id); delete detailErrById[id]; renderOrdersList();
    try { const res = await client.getOrderDetail(id, order.hallId); if (destroyed || seq !== ordersSeq) return; detailById[id] = res.order; }
    catch (e) { if (destroyed || seq !== ordersSeq) return; detailErrById[id] = e instanceof Error ? e.message : '明细加载失败'; }
    finally { if (destroyed || seq !== ordersSeq) return; detailLoadingIds.delete(id); renderOrdersList(); }
  };

  const toggleOrderDetail = async (order: ReplenishmentOrderSummaryDto) => {
    const id = order.id;
    if (expandedOrders.has(id)) { expandedOrders.delete(id); renderOrdersList(); return; }
    expandedOrders.add(id); renderOrdersList();
    if (!detailById[id]) await loadOrderDetail(order);
  };

  const handleHallChange = (nextHallId: string) => {
    if (formLocked()) return;
    searchCache.clear();
    hallId = nextHallId;
    authorName = ''; writeMobilePref(LS_AUTHOR, COOKIE_AUTHOR, '');
    rotateSubmitKey(); syncStoreAndStaff(); loadOrders(nextHallId);
    if (activeProduct) {
      const curProdId = activeProduct.productId, curCode = activeProduct.productCode;
      void client.searchProductStock(curCode, undefined, nextHallId).then(r => {
        if (destroyed || hallId !== nextHallId || activeProduct?.productId !== curProdId) return;
        const fresh = r.items.find(it => it.productId === curProdId);
        if (fresh) { activeProduct = fresh; renderActiveProduct(); }
      }, () => {});
    } else if (search.trim()) {
      onSearch(search);
    }
  };

  formTabBtn.addEventListener('click', () => { if (busy || subTab === 'form') return; subTab = 'form'; renderTabs(); if (hallId) loadOrders(hallId); });
  listTabBtn.addEventListener('click', () => { if (busy || subTab === 'list') return; subTab = 'list'; renderTabs(); if (hallId) loadOrders(hallId); });
  storeSelect.addEventListener('change', () => handleHallChange(storeSelect.value));
  staffSelect.addEventListener('change', () => {
    if (formLocked()) return;
    authorName = staffSelect.value;
    writeMobilePref(LS_AUTHOR, COOKIE_AUTHOR, authorName);
    rotateSubmitKey(); syncStoreAndStaff();
  });
  searchInput.addEventListener('input', () => onSearch(searchInput.value));
  searchInput.addEventListener('keydown', e => { if (e.key === 'Escape') { suggestions = []; renderSuggestions(); } });
  searchClearBtn.addEventListener('click', () => { searchInput.value = ''; onSearch(''); searchInput.focus(); });
  searchRowEl.addEventListener('focusout', e => { const next = e.relatedTarget; if (next instanceof Node && !searchRowEl.contains(next)) { suggestions = []; renderSuggestions(); } });
  scanBtn.addEventListener('click', () => { void startScan(); });
  noteInput.addEventListener('input', () => { note = noteInput.value; rotateSubmitKey(); syncNoteHeight(); });
  submitBtn.addEventListener('click', () => { void submit(); });

  const handleOutsidePointer = (event: Event) => { if (!suggestions.length) return; const t = event.target; if (t instanceof Node && searchRowEl.contains(t)) return; suggestions = []; renderSuggestions(); };
  const handleGlobalKeydown = (e: KeyboardEvent) => { if (e.key === 'Escape' && withdrawConfirm) { withdrawConfirm = null; renderModal(); } };
  const handlePageHide = () => { stopCamera(); };
  document.addEventListener('pointerdown', handleOutsidePointer);
  document.addEventListener('mousedown', handleOutsidePointer);
  document.addEventListener('keydown', handleGlobalKeydown);
  window.addEventListener('pagehide', handlePageHide);

  document.title = '杰威亚补货表';
  root.replaceChildren(shell);
  renderTabs(); renderFormLocksAndBanners(); renderActiveProduct(); renderOrdersList(); syncNoteHeight();
  if (earlySearchFocused && subTab === 'form' && !formLocked()) {
    searchInput.focus();
    const len = searchInput.value.length;
    try { searchInput.setSelectionRange(len, len); } catch {}
  }
  if (earlySearchValue.trim()) onSearch(earlySearchValue);

  const initialLoadedHallId = hallId;
  if (initialLoadedHallId) loadOrders(initialLoadedHallId);
  void client.listStores().then(
    r => {
      if (destroyed) return;
      stores = r.stores;
      if (!savedPending && !formLocked()) {
        const sorted = buildOrderedStoreChoices(r.stores, null), prev = hallId;
        const resolved = prev && r.stores.some(s => s.hallId === prev) ? prev : (sorted[0]?.value ?? r.stores[0]?.hallId ?? '');
        hallId = resolved;
        if (resolved !== prev || !hasValidStaff()) { authorName = ''; writeMobilePref(LS_AUTHOR, COOKIE_AUTHOR, ''); }
        if (resolved && resolved !== initialLoadedHallId) loadOrders(resolved);
      }
      syncStoreAndStaff();
    },
    e => { if (destroyed) return; linkError = e instanceof Error ? e.message : '补货表链接无效'; renderLinkError(); },
  );

  return {
    destroy() {
      destroyed = true; stopCamera();
      window.clearTimeout(searchTimer); window.clearTimeout(toastTimer);
      searchAbort?.abort(); searchSeq++; ordersSeq++;
      document.removeEventListener('pointerdown', handleOutsidePointer);
      document.removeEventListener('mousedown', handleOutsidePointer);
      document.removeEventListener('keydown', handleGlobalKeydown);
      window.removeEventListener('pagehide', handlePageHide);
    },
  };
}
