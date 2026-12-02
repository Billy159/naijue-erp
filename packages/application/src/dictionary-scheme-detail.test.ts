import test from 'node:test';
import assert from 'node:assert/strict';
import { BARCODE_SCHEMES } from './barcode-generation.ts';
import { withSchemeGenerationMetadata, validateDictionarySchemeDetail } from './dictionary-scheme-detail.ts';
import { validateDictionaryScheme } from './dictionary-read-validation.ts';
const current = {
    id: BARCODE_SCHEMES.y2026,
    name: '2026条码方案',
    barcodeType: 'Code128',
    ruleDescription: '5+版型+7位款号+3位颜色+3位尺码',
    codeLength: 15,
    ruleVersion: 'NATIVE_SOURCE_RETAINED_V1',
    status: 'CURRENT' as const,
    applicability: null,
};
test('only exact approved current tuple gets non-executable generation segments', () => {
    const detail = withSchemeGenerationMetadata(current);
    assert.equal(detail.generationRule?.basis, 'CURRENT_GENERATION');
    assert.deepEqual(detail.generationRule?.segments.map(s => s.length), [1, 1, 7, 3, 3]);
    assert.equal(detail.generationRule?.segments[0]?.literal, '5');
    assert.deepEqual(validateDictionarySchemeDetail(detail), detail);
    assert.throws(() => validateDictionaryScheme(detail));
    assert.deepEqual(validateDictionarySchemeDetail(current), current);
    assert.equal(withSchemeGenerationMetadata({ ...current, name: '重命名不是身份' }).generationRule?.basis, 'CURRENT_GENERATION');
    for (const patch of [{ id: '00000000-0000-4000-8000-000000002405' }, { status: 'HISTORICAL' as const }, { codeLength: 14 }, { ruleVersion: 'QA' }, { barcodeType: 'CODE128' }]) {
        const unknown = withSchemeGenerationMetadata({ ...current, ...patch });
        assert.deepEqual(unknown.generationRule, { basis: 'UNKNOWN', segments: [] });
        assert.equal(unknown.ruleDescription, current.ruleDescription);
    }
});
test('detail decoder rejects forged current history, extra shape and altered segment widths', () => {
    const known = withSchemeGenerationMetadata(current);
    const rule = known.generationRule!;
    for (const value of [Object.assign(Object.create({ custom: true }), known), { ...known, extra: true }, { ...known, generationRule: { ...rule, extra: true } }, { ...known, status: 'HISTORICAL' }, { ...known, generationRule: { ...rule, segments: rule.segments.map((s, i) => i === 2 ? { ...s, length: 6 } : s) } }, { ...known, generationRule: { basis: 'UNKNOWN', segments: rule.segments } }])
        assert.throws(() => validateDictionarySchemeDetail(value));
});
test('2023 display matches actual source generation, with no fit segment or fixed component widths', async () => {
    const { generateSkuBarcode, BARCODE_SCHEMES } = await import('./barcode-generation.ts');
    const detail = withSchemeGenerationMetadata({ id: BARCODE_SCHEMES.y2023, name: '2023条码方案', barcodeType: 'Code128', ruleDescription: '9+款号+颜色+尺码', codeLength: 14, ruleVersion: 'NATIVE_SOURCE_RETAINED_V1', status: 'HISTORICAL', applicability: null });
    assert.equal(detail.status, 'HISTORICAL');
    assert.equal(detail.codeLength, 14);
    assert.deepEqual(detail.generationRule?.segments.map(x => [x.key, x.length, x.literal]), [['prefix', 1, '9'], ['product', null, null], ['color', null, null], ['size', null, null]]);
    assert.equal(generateSkuBarcode({ schemeId: BARCODE_SCHEMES.y2023, productSegment: '0012345', colorCode: '001', sizeCode: '201', fitCode: 'A' }), '90012345001201');
    assert.deepEqual(validateDictionarySchemeDetail(detail), detail);
    const stale2023 = { ...detail, generationRule: { basis: 'CURRENT_GENERATION', segments: detail.generationRule!.segments.map(x => x.key === 'product' ? { ...x, length: 7 } : x) } };
    assert.throws(() => validateDictionarySchemeDetail(stale2023));
});
