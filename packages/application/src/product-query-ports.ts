import type { ActorContext } from "./ports.ts";
import type { EntityId } from "../../domain/src/values.ts";

export interface ProductQuery { readonly productId: EntityId<"product"> }
export interface ProductImageQuery extends ProductQuery { readonly imageId: string }
export type ProductReadIntent =
  | { readonly kind: "basics" | "specifications" | "images"; readonly parameters: ProductQuery }
  | { readonly kind: "image"; readonly parameters: ProductImageQuery };
export interface ProductReadGrant {
  readonly productId: EntityId<"product">;
  readonly hideYear?: true; readonly hideSupplier?: true;
}
export interface ProductQueryAuthorization {
  authorize(actor: ActorContext, intent: ProductReadIntent, signal: AbortSignal): Promise<ProductReadGrant>;
}
export interface ProductScopedRead<P extends ProductQuery> {
  readonly actor: ActorContext; readonly grant: ProductReadGrant; readonly parameters: P; readonly signal: AbortSignal;
}
export interface ProductSelection { readonly id: string; readonly label: string }
export interface ProductBasicsDto {
  readonly productId: string; readonly code: string; readonly name: string;
  readonly categoryLabel: string | null; readonly yearLabel: string | null; readonly seasonLabel: string | null;
  readonly supplierLabel: string | null; readonly systemCode: string | null;
  readonly retailPrice: string | null;
  readonly thickness?: string | null; readonly collarPantsType?: string | null;
}
export interface ProductSpecificationsDto {
  readonly productId: string; readonly sizeGroup: ProductSelection | null;
  readonly colors: readonly ProductSelection[]; readonly fits: readonly ProductSelection[]; readonly sizes: readonly ProductSelection[];
  readonly skus: readonly { readonly id: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string }[];
}
export type ProductImageMime = "image/png" | "image/jpeg" | "image/webp";
export interface ProductImageMetadata {
  readonly id: string; readonly productId: string; readonly fileRef: string; readonly mime: ProductImageMime;
  readonly byteSize: bigint; readonly displayOrder: number;
  readonly classification?: { readonly role: "MAIN" | "WHITE_BACKGROUND" | "HANG_TAG" | "DETAIL" | "COLOR" | null; readonly colorId: string | null };
}
export interface ProductImageMetadataSet {
  readonly productId: string; readonly productName: string; readonly images: readonly ProductImageMetadata[];
}
export interface ProductImagesDto {
  readonly productId: string; readonly images: readonly { readonly id: string; readonly label: string; readonly thumbnailUrl: string;
    readonly role?: NonNullable<ProductImageMetadata["classification"]>["role"]; readonly colorId?: string | null }[];
}
export interface ProductImageDto { readonly productId: string; readonly imageId: string; readonly url: string }
export interface TrustedProductSnapshotReader {
  readBasics(read: ProductScopedRead<ProductQuery>): Promise<ProductBasicsDto | null>;
  readSpecifications(read: ProductScopedRead<ProductQuery>): Promise<ProductSpecificationsDto | null>;
  readImages(read: ProductScopedRead<ProductQuery>): Promise<ProductImageMetadataSet | null>;
  readImage(read: ProductScopedRead<ProductImageQuery>): Promise<ProductImageMetadata | null>;
}
export interface CurrentProductImageSnapshotReader {
  readCurrentImage(read: ProductScopedRead<ProductImageQuery>): Promise<ProductImageMetadata | null>;
}
export interface ControlledProductMediaLink {
  readonly imageId: string; readonly variant: "thumbnail" | "original"; readonly url: string;
}
export interface ProductMediaRead {
  readonly actor: ActorContext; readonly grant: ProductReadGrant; readonly productId: string;
  readonly images: readonly ProductImageMetadata[]; readonly signal: AbortSignal;
}
export interface ControlledProductMedia {
  readonly deliveryOrigin: string;
  resolveThumbnails(read: ProductMediaRead): Promise<readonly ControlledProductMediaLink[]>;
  resolveOriginal(read: ProductMediaRead): Promise<ControlledProductMediaLink>;
  resolveAvailableThumbnails?(read: ProductMediaRead): Promise<readonly ControlledProductMediaLink[]>;
}
export const PRODUCT_IMAGE_UPLOAD_MAX_BYTES = 8_388_608;
export interface ControlledProductMediaDelivery { readonly internalAccel?: boolean;
  readonly actor: ActorContext; readonly productId: string; readonly imageId: string;
  readonly revision: string; readonly variant: "thumbnail" | "original"; readonly signal: AbortSignal;
}
export interface ControlledProductMediaBytes { readonly internalPath?: string; readonly bytes: Buffer; readonly mime: ProductImageMime }
export interface ControlledProductMediaProvider extends ControlledProductMedia {
  deliver(input: ControlledProductMediaDelivery): Promise<ControlledProductMediaBytes>;
}
export interface ProductMediaUploadInput {
  readonly actor: ActorContext; readonly productId: string | null; readonly commandKey: string; readonly uploadKey: string;
  readonly declaredMime: string; readonly bytes: Uint8Array; readonly signal: AbortSignal;
  readonly assertWriteAdmission?: () => Promise<void>;
}
export interface ProductMediaUploadDto {
  readonly uploadId: string; readonly mime: ProductImageMime; readonly byteSize: string; readonly expiresAt: string;
}
export interface ProductMediaBatchInput extends Omit<ProductMediaUploadInput, "bytes" | "declaredMime" | "uploadKey"> {
  readonly files: readonly { contentSha256: string; mimeType: string; bytes: Uint8Array }[];
  readonly items: readonly { uploadKey: string; contentSha256: string }[];
}
export interface ProductMediaStage {
  stageBatch?(input: ProductMediaBatchInput): Promise<readonly {
    uploadKey: string; uploadId: string; originalSha256: string; thumbnailSha256: string;
  }[]>;
  stage(input: ProductMediaUploadInput): Promise<ProductMediaUploadDto>;
}
export interface ProductQueryDependencies {
  readonly authorization: ProductQueryAuthorization; readonly reader: TrustedProductSnapshotReader;
  readonly media: ControlledProductMedia | null;
}
