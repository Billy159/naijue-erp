import type { FastifyInstance } from "fastify";
import type { BoundedPostgresConfig } from "../../../../adapters/postgres/src/bounded-pool.ts";
import type { InventoryQueryAuthorization } from "../../../../packages/application/src/inventory-query-contracts.ts";
import type { SalesQueryAuthorization } from "../../../../packages/application/src/sales-query-ports.ts";
import type { TransferQueryAuthorization } from "../../../../packages/application/src/transfer-query-ports.ts";
import type { CurrentFormAuthorization } from "../../../../packages/application/src/current-form-ports.ts";
import type { ControlledProductMedia, ProductQueryAuthorization } from "../../../../packages/application/src/product-query-ports.ts";
import type { SalesDependencies } from "../../../../packages/application/src/ports.ts";
import type { TransferDependencies } from "../../../../packages/application/src/transfer-ports.ts";
import type { StoreSettingsReadAuthorization } from "../../../../packages/application/src/store-settings-read-ports.ts";
import type { ProductManagementQueryAuthorization } from "../../../../packages/application/src/product-management-query-ports.ts";
import type { CatalogueSettingsReadAuthorization } from "../../../../packages/application/src/catalogue-settings-read-ports.ts";
import type { DictionaryReadAuthorization } from "../../../../packages/application/src/dictionary-read-ports.ts";
import type { PartyReadAuthorization } from "../../../../packages/application/src/party-read-service.ts";
import type { CredentialRequestTag } from "../../../../packages/application/src/maintenance-commit-ports.ts";
import type { AuthenticationPolicy } from "../../../../packages/authentication/src/ports.ts";
import type { PasswordWorkGate } from "../../../../packages/authentication/src/password-work-gate.ts";
import type { LoginAdmission } from "../login-admission.ts";
import type { CapacityAdmission } from "../capacity-admission.ts";
import type { InventoryOutputSpoolOptions } from "../inventory-http.ts";

export interface PostgresReadApiExplicitAuthorization {
  readonly mode?: never;
  readonly inventory: InventoryQueryAuthorization;
  readonly sales: SalesQueryAuthorization;
  readonly transfers: TransferQueryAuthorization;
  readonly products: ProductQueryAuthorization;
}
export interface PostgresReadApiNativeAuthorization {
  readonly mode: "source-confirmed-native";
  readonly inventory?: never;
  readonly sales?: never;
  readonly transfers?: never;
  readonly products?: never;
}
export type PostgresReadApiAuthorization = PostgresReadApiExplicitAuthorization | PostgresReadApiNativeAuthorization;

export interface PostgresReadApiOptions {
  readonly capacityAdmission?: CapacityAdmission;
  readonly inventoryOutputSpool?: InventoryOutputSpoolOptions;
  readonly postgres: BoundedPostgresConfig;
  readonly authentication: {
    readonly trustedOrigin: string;
    readonly now: () => string;
    readonly policy: AuthenticationPolicy;
    readonly credentialCompatibility?: "legacy-pbkdf2-v1";
    readonly work?: { readonly passwordGate: PasswordWorkGate; readonly loginAdmission: LoginAdmission };
  };
  readonly authorization: PostgresReadApiAuthorization;
  readonly productMedia: ControlledProductMedia | null;
  readonly currentForms?: { readonly authorization: CurrentFormAuthorization };
}

export interface PostgresReadApi {
  readonly app: FastifyInstance;
  close(): Promise<void>;
  readonly postgresBackgroundFailureCount: number;
  readiness?(signal?: AbortSignal): Promise<boolean>;
}
export interface PostgresApplicationApi extends PostgresReadApi {
  readonly trustedOrigin: string;
}
export interface PostgresDocumentCommandsCapability {
  readonly sales: Omit<SalesDependencies, "unitOfWork" | "now">;
  readonly transfers: Omit<TransferDependencies, "unitOfWork" | "now">;
  readonly nativeManualSalesPreparation: true;
  readonly nativeManualTransferPreparation: true;
}
export interface ProductMediaConfiguration {
  readonly root: string;
  readonly rootKey: string;
  readonly publicRoots: readonly string[];
}
export interface PostgresApplicationApiOptions extends PostgresReadApiOptions {
  readonly organizationMaintenance?: true;
  readonly catalogueMaintenance?: true;
  readonly paymentMaintenance?: true;
  readonly partyMaintenance?: true;
  readonly productMaintenance?: true;
  readonly staffMaintenance?: { readonly credentialRequestTag: CredentialRequestTag | null };
  readonly nativeReadExtensions?: { readonly profile: "source-confirmed-r1-v1" };
  readonly documentCommands?: PostgresDocumentCommandsCapability;
  readonly storeSettingsRead?: { readonly authorization: StoreSettingsReadAuthorization };
  readonly productManagementRead?: { readonly authorization: ProductManagementQueryAuthorization };
  readonly catalogueSettingsRead?: { readonly authorization: CatalogueSettingsReadAuthorization };
  readonly dictionaryRead?: { readonly authorization: DictionaryReadAuthorization };
  readonly partyRead?: { readonly authorization: PartyReadAuthorization };
}
