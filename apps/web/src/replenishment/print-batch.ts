import type { ReplenishmentOrderDetailDto as Order } from '../../../../packages/application/src/replenishment-contracts.ts';
import type { ReplenishmentHttpClient } from './http-client.ts';

type PrintClient = Pick<ReplenishmentHttpClient, 'markPrinted' | 'getDetail'>;

export class PrintBatch {
  private readonly client: PrintClient;
  private readonly leases = new Map<string, string>();
  private closed = false;
  private renewing = false;
  private confirming: string | null = null;

  constructor(client: PrintClient) { this.client = client; }

  get pending() { return this.leases.size; }

  private release(id: string, token: string, keepalive = false) {
    this.leases.delete(id);
    void this.client.markPrinted(id, undefined, 'release', token, keepalive).catch(() => {});
  }

  close(keepalive = false) {
    this.closed = true;
    for (const [id, token] of this.leases) {
      if (id !== this.confirming) this.release(id, token, keepalive);
    }
  }

  async prepare(orders: readonly Order[]) {
    try {
      const fresh: Order[] = [];
      for (const order of orders) {
        if (this.closed) return [];
        const { claimedAt } = await this.client.markPrinted(order.id, undefined, 'claim');
        if (!claimedAt) throw new Error(`${order.number} 未能锁定，请重试。`);
        if (this.closed) { this.release(order.id, claimedAt, true); return []; }
        this.leases.set(order.id, claimedAt);
        const detail = await this.client.getDetail(order.id);
        if (detail.order.id !== order.id || detail.order.status === 'WITHDRAWN') throw new Error(`${order.number} 已变更，请刷新后重新选择。`);
        fresh.push(detail.order);
      }
      return fresh;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  async renew() {
    if (this.closed || this.renewing) return;
    this.renewing = true;
    try {
      await Promise.all([...this.leases].map(async ([id, token]) => {
        if (this.confirming === id) return;
        try {
          const result = await this.client.markPrinted(id, undefined, 'claim', token);
          if (result.claimedAt !== token) throw new Error('打印占用已过期');
        } catch (error) {
          if (this.leases.has(id) && this.confirming !== id) throw error;
        }
      }));
    } finally { this.renewing = false; }
  }

  async confirm(orders: readonly Order[], onPrinted: (order: Order, token: string) => Promise<unknown>) {
    for (const order of orders) {
      if (this.closed) return;
      const token = this.leases.get(order.id);
      if (!token) continue;
      this.confirming = order.id;
      try {
        await onPrinted(order, token);
        this.leases.delete(order.id);
      } catch (error) {
        if (this.closed) this.release(order.id, token, true);
        throw error;
      } finally { this.confirming = null; }
    }
  }
}
