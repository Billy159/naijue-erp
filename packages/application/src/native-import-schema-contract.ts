import { requireDomain } from "../../domain/src/errors.ts";

/** Compatibility is a reviewed finite set, NEVER `>= minimumVersion`.
 * A registry version is not proof that a privileged operator applied these SQL
 * bytes. The isolated migration runner owns byte verification before execution.
 * Future DDL owners must review native/source/proof/lock/publication effects and
 * append a new explicit prefix here, with frozen source hash and regression tests.
 */
const REVIEWED_NATIVE_IMPORT_LEGACY_SCHEMA_CONTRACTS = Object.freeze([
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_11_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11]), extensions: Object.freeze([]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_12_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11,12]), extensions: Object.freeze([
    Object.freeze({ version: 12, file: "0012_history_header_native_reference.sql", compatibility: "Header native-reference directory" })
  ]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_13_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11,12,13]), extensions: Object.freeze([
    Object.freeze({ version: 12, file: "0012_history_header_native_reference.sql", compatibility: "Header native-reference directory" }),
    Object.freeze({ version: 13, file: "0013_native_party_import.sql", compatibility: "Native party import binding" })
  ]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_14_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11,12,13,14]), extensions: Object.freeze([
    Object.freeze({ version: 12, file: "0012_history_header_native_reference.sql", compatibility: "Header native-reference directory" }),
    Object.freeze({ version: 13, file: "0013_native_party_import.sql", compatibility: "Native party import binding" }),
    Object.freeze({ version: 14, file: "0014_native_catalogue_import.sql", compatibility: "Native catalogue import binding" })
  ]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_15_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]), extensions: Object.freeze([
    Object.freeze({ version: 12, file: "0012_history_header_native_reference.sql", compatibility: "Header native-reference directory" }),
    Object.freeze({ version: 13, file: "0013_native_party_import.sql", compatibility: "Native party import binding" }),
    Object.freeze({ version: 14, file: "0014_native_catalogue_import.sql", compatibility: "Native catalogue import binding" }),
    Object.freeze({ version: 15, file: "0015_native_import_record_accounting.sql", compatibility: "Native import record accounting" })
  ]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_16_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]), extensions: Object.freeze([
    Object.freeze({ version: 12, file: "0012_history_header_native_reference.sql", compatibility: "Header native-reference directory" }),
    Object.freeze({ version: 13, file: "0013_native_party_import.sql", compatibility: "Native party import binding" }),
    Object.freeze({ version: 14, file: "0014_native_catalogue_import.sql", compatibility: "Native catalogue import binding" }),
    Object.freeze({ version: 15, file: "0015_native_import_record_accounting.sql", compatibility: "Native import record accounting" }),
    Object.freeze({ version: 16, file: "0016_history_insert_dispatch.sql", compatibility: "History insert dispatch" })
  ]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_17_V1", versions: Object.freeze([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17]), extensions: Object.freeze([
    Object.freeze({ version: 12, file: "0012_history_header_native_reference.sql", compatibility: "Header native-reference directory" }),
    Object.freeze({ version: 13, file: "0013_native_party_import.sql", compatibility: "Native party import binding" }),
    Object.freeze({ version: 14, file: "0014_native_catalogue_import.sql", compatibility: "Native catalogue import binding" }),
    Object.freeze({ version: 15, file: "0015_native_import_record_accounting.sql", compatibility: "Native import record accounting" }),
    Object.freeze({ version: 16, file: "0016_history_insert_dispatch.sql", compatibility: "History insert dispatch" }),
    Object.freeze({ version: 17, file: "0017_native_payment_import.sql", compatibility: "Native payment import" })
  ]) })
] as const);
export const REVIEWED_NATIVE_IMPORT_SCHEMA_CONTRACTS = Object.freeze([
  ...REVIEWED_NATIVE_IMPORT_LEGACY_SCHEMA_CONTRACTS,
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_18_V1", versions: Object.freeze([...REVIEWED_NATIVE_IMPORT_LEGACY_SCHEMA_CONTRACTS[6].versions,18] as const), extensions: Object.freeze([
    ...REVIEWED_NATIVE_IMPORT_LEGACY_SCHEMA_CONTRACTS[6].extensions,
    Object.freeze({ version: 18, file: "0018_history_typed_publication.sql", compatibility: "History typed publication" })
  ]) }),
  Object.freeze({ id: "NATIVE_IMPORT_SCHEMA_19_V1", versions: Object.freeze([...REVIEWED_NATIVE_IMPORT_LEGACY_SCHEMA_CONTRACTS[6].versions,18,19] as const), extensions: Object.freeze([
    ...REVIEWED_NATIVE_IMPORT_LEGACY_SCHEMA_CONTRACTS[6].extensions,
    Object.freeze({ version: 18, file: "0018_history_typed_publication.sql", compatibility: "History typed publication" }),
    Object.freeze({ version: 19, file: "0019_history_typed_publish_gate.sql", compatibility: "History typed publish gate" })
  ]) })
] as const);
function exactOwnPrefix(value: unknown, expected: readonly number[]): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  const length = Object.getOwnPropertyDescriptor(value, "length");
  if (length?.value !== expected.length || Reflect.ownKeys(value).length !== expected.length + 1) return false;
  return expected.every((v, i) => { const d = Object.getOwnPropertyDescriptor(value, String(i)); return d?.enumerable && Object.hasOwn(d, "value") && d.value === v; });
}
/** A missing earlier migration, duplicate, empty set or any
 * unknown later version cannot be mistaken for a supported schema. */
export function assertReviewedNativeImportSchema(versions: unknown, options: {
  readonly minimumVersion: number; readonly errorCode: string;
}): typeof REVIEWED_NATIVE_IMPORT_SCHEMA_CONTRACTS[number] {
  const contract = REVIEWED_NATIVE_IMPORT_SCHEMA_CONTRACTS.find(candidate => candidate.versions.length >= options.minimumVersion
    && exactOwnPrefix(versions, candidate.versions));
  requireDomain(Number.isSafeInteger(options.minimumVersion) && options.minimumVersion >= 11 && contract,
    options.errorCode, "Exact explicitly reviewed complete native-import schema prefix required; missing or unknown migrations are rejected");
  return contract;
}

/** Successor contract only. No issuer/default implementation or new reviewed
 * schema registration is supplied here. Only an independently reviewed host may
 * provide this after actual exact1..26 objects, target identity and grants pass. */
export interface NativeRuntime26Capability {
  readonly profile: "EXACT26";
  readonly contract: "NATIVE_RUNTIME26_V1";
  readonly assertReady: (client: object, purpose: "IMPORT_STAGE" | "IMPORT_PRODUCT_SEASONS" | "IMPORT_PUBLISH" | "PRODUCT_SEASONS_READ" | "PRODUCT_MAINTENANCE" | "INVENTORY_ADMISSION" | "HISTORY_READ" | "CURRENT_FORM_READ" | "CURRENT_CUSTOMER_READ_WRITE" | "HISTORY_REVISION") => Promise<void>;
}
export function checkedNativeRuntime26Capability(value: NativeRuntime26Capability | undefined): NativeRuntime26Capability | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== 3)
    throw new TypeError("Exact26 independently verified runtime capability required");
  const profile=Object.getOwnPropertyDescriptor(value,"profile"), contract=Object.getOwnPropertyDescriptor(value,"contract"), verify=Object.getOwnPropertyDescriptor(value,"assertReady");
  if (!profile || !("value" in profile) || profile.value !== "EXACT26" || !contract || !("value" in contract) || contract.value !== "NATIVE_RUNTIME26_V1"
    || !verify || !("value" in verify) || typeof verify.value !== "function") throw new TypeError("Exact26 independently verified runtime capability required");
  return Object.freeze({profile:"EXACT26",contract:"NATIVE_RUNTIME26_V1",async assertReady(client:object,purpose:Parameters<NativeRuntime26Capability["assertReady"]>[1]) {
    const result:unknown=await verify.value(client,purpose);
    if(result!==undefined)throw new TypeError("Exact26 runtime verification must complete without a boolean substitute");
  }});
}
