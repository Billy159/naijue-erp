import type { QueryRead } from '../loading/latest-query.ts';

export interface RouteStylesheet {
  readonly load: () => Promise<unknown>;
  readonly dispose: () => void;
}

export interface DocumentResponsibleStaffQuery {
  readonly search: string;
  readonly page: number;
  readonly pageSize: 20;
}

export interface DocumentResponsibleStaffPage {
  readonly page: number;
  readonly pageSize: 20;
  readonly total: number;
  readonly items: readonly { readonly id: string; readonly name: string }[];
}

export interface DocumentResponsibleStaffCapability {
  readonly allowedRoles?: readonly ('ADMIN' | 'WAREHOUSE' | 'SALESPERSON')[];
  readonly readCandidates: (read: QueryRead<DocumentResponsibleStaffQuery>) => Promise<DocumentResponsibleStaffPage>;
}
