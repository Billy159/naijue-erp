import { DomainError } from '../../../../packages/domain/src/errors.ts';
import type { ProductEditorDraft } from './product-editor-contracts.ts';

export function productRequiredFeedback(draft: ProductEditorDraft | undefined, error: unknown): string | null {
  if (!(error instanceof DomainError) || ![
    'INVALID_PRODUCT_MAINTENANCE', 'PRODUCT_REQUIRED_FIELDS', 'PRODUCT_SCHEME_REQUIRED',
    'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED', 'PRODUCT_SPEC_REQUIRED', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_MAINTENANCE_TOO_LARGE',
    'BARCODE_CONFLICT', 'INVALID_PRODUCT_MEDIA_COMMAND',
  ].includes(error.code)) return null;
  if (error.code === 'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED') return '请手工填写系统货号，不能以款号代填或清空已有货号。';
  if (!draft || (draft.action !== 'CREATE' && draft.action !== 'EDIT') || !('values' in draft)) return '商品资料不符合要求，请检查后重试。';
  const v = draft.values, missing: string[] = [];
  const blank = (value: unknown) => typeof value !== 'string' || value.trim().length === 0;
  if (blank(v.productCode)) missing.push('款号');
  if (blank(v.name)) missing.push('商品名称');
  if (blank(v.categoryId)) missing.push('商品分类');
  if (draft.action === 'CREATE') {
    if (blank(v.systemItemCode)) missing.push('系统货号');
    if (v.year === null) missing.push('年份');
    if (v.supplierId === null) missing.push('供应商');
  }
  if (blank(v.sizeGroupId)) missing.push('尺码组（规格页）');
  if (missing.length) return `请补全必填资料：${missing.join('、')}。`;
  if (draft.action === 'CREATE' && !/^[A-Za-z0-9_-]+$/.test(v.productCode)) return '款号只能使用英文字母、数字、下划线或短横线。';
  if (draft.action === 'CREATE' && v.seasonIds === null) return '请确认季节选择（可以不选，但不能留空状态）。';
  if (error.code === 'PRODUCT_MAINTENANCE_TOO_LARGE') return '商品规格或条码数量超过单次上限，请分批处理。';
  if (error.code === 'PRODUCT_SPEC_CONFLICT') return '颜色、版型、尺码组合有重复，请检查规格页。';
  if (error.code === 'BARCODE_CONFLICT') return '条码重复，请检查条码页。';
  return '商品资料不符合保存要求，请检查字段格式、规格、条码和价格。';
}
