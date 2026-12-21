import { hasAnyStaffRole } from '../../../../packages/domain/src/roles.ts';
import type { InventoryFilter, InventoryParameters } from '../inventory/contracts.ts';
import type { ReadIdentity } from '../loading/read-scope.ts';

function canViewSupplyChain(identity: Pick<ReadIdentity, 'role' | 'roles'> | undefined): boolean {
  if (!identity || (identity.role === undefined && (!identity.roles || identity.roles.length === 0))) {
    return true;
  }
  return hasAnyStaffRole({ role: identity.role ?? '', roles: identity.roles }, 'ADMIN', 'WAREHOUSE');
}

export function canViewProductSupplier(identity: Pick<ReadIdentity, 'role' | 'roles'> | undefined): boolean {
  return canViewSupplyChain(identity);
}

export function inventoryFilterWithoutSupplier(filter: InventoryFilter, visible: boolean): InventoryFilter {
  return visible || filter.suppliers.length === 0 ? filter : { ...filter, suppliers: [] };
}

export function inventoryParametersWithoutSupplier(parameters: InventoryParameters, visible: boolean): InventoryParameters {
  const filter = inventoryFilterWithoutSupplier(parameters.filter, visible);
  return filter === parameters.filter ? parameters : { ...parameters, filter };
}

export function canViewProductYear(identity: Pick<ReadIdentity, 'role' | 'roles'> | undefined): boolean {
  return canViewSupplyChain(identity);
}

export function inventoryFilterWithoutRestricted(filter: InventoryFilter, showSupplier: boolean, showYear: boolean): InventoryFilter {
  return { ...filter, suppliers: showSupplier ? filter.suppliers : [], ...(showYear ? {} : { years: [] }) };
}
export function inventoryParametersWithoutRestricted(parameters: InventoryParameters, showSupplier: boolean, showYear: boolean): InventoryParameters {
  return { ...parameters, filter: inventoryFilterWithoutRestricted(parameters.filter, showSupplier, showYear) };
}

export function canViewConfidentialProductPrices(identity: Pick<ReadIdentity, 'role' | 'roles'> | undefined): boolean {
  return canViewSupplyChain(identity);
}
