import type { ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';

export async function listUnprinted(client: ReplenishmentHttpClient, signal: AbortSignal) {
  const orders = new Map<string, ReplenishmentOrderSummaryDto>();
  for (let page = 1; ; page++) {
    const result = await client.listOrders({ status: 'PENDING', unprintedOnly: true, page, pageSize: 200 }, signal);
    signal.throwIfAborted();
    for (const row of result.items) orders.set(row.id, row);
    if (!result.items.length || page * result.pageSize >= result.totalCount) {
      if (orders.size !== result.totalCount) throw new Error('未打印补货单有变化，请重新全选。');
      return orders;
    }
  }
}

export async function loadPrintDetails(client: ReplenishmentHttpClient, orders: readonly ReplenishmentOrderSummaryDto[], signal: AbortSignal) {
  const details: ReplenishmentOrderDetailDto[] = [];
  for (let i = 0; i < orders.length; i += 6) {
    signal.throwIfAborted();
    const group = await Promise.all(orders.slice(i, i + 6).map(row => client.getDetail(row.id, signal)));
    for (const { order } of group) {
      const selected = orders[details.length]!;
      if (order.status !== selected.status || order.printCount !== selected.printCount) {
        throw new Error(`补货单 ${order.number} 的状态已变化，请刷新后重新选择。`);
      }
      details.push(order);
    }
  }
  return details;
}
