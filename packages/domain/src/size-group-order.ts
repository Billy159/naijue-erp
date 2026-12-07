export const CANONICAL_SIZE_GROUP_ORDER = Object.freeze([
  { rank: 1, code: 'UPPER', name: '男装上衣尺码' },
  { rank: 2, code: 'PANTS', name: '男装裤子尺码' },
  { rank: 3, code: 'WOMEN', name: '女装尺码组' },
  { rank: 4, code: 'FREE', name: '配饰均码' },
  { rank: 5, code: 'KIDS', name: '童装尺码' },
] as const);

export const UNRANKED_SIZE_GROUP_RANK = 99;
export const UNKNOWN_SIZE_GROUP_RANK = 100;

export interface SizeGroupOrderKey {
  readonly code?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly label?: string | null | undefined;
}

const RANK_BY_CODE = new Map<string, number>(
  CANONICAL_SIZE_GROUP_ORDER.map(entry => [entry.code, entry.rank]),
);
const RANK_BY_NAME = new Map<string, number>(
  CANONICAL_SIZE_GROUP_ORDER.map(entry => [entry.name, entry.rank]),
);

export function sizeGroupRank(input: SizeGroupOrderKey | string | null | undefined): number {
  if (input == null) return UNKNOWN_SIZE_GROUP_RANK;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return UNKNOWN_SIZE_GROUP_RANK;
    const byName = RANK_BY_NAME.get(trimmed);
    if (byName !== undefined) return byName;
    const byCode = RANK_BY_CODE.get(trimmed.toUpperCase());
    if (byCode !== undefined) return byCode;
    return UNRANKED_SIZE_GROUP_RANK;
  }
  const code = input.code?.trim().toUpperCase();
  if (code) {
    const byCode = RANK_BY_CODE.get(code);
    if (byCode !== undefined) return byCode;
  }
  const name = (input.name ?? input.label)?.trim();
  if (name) {
    const byName = RANK_BY_NAME.get(name);
    if (byName !== undefined) return byName;
  }
  if (!code && !name) return UNKNOWN_SIZE_GROUP_RANK;
  return UNRANKED_SIZE_GROUP_RANK;
}

export function sizeGroupLabelRank(label: string | null | undefined): number {
  if (label == null) return UNKNOWN_SIZE_GROUP_RANK;
  const trimmed = label.trim();
  if (!trimmed) return UNKNOWN_SIZE_GROUP_RANK;
  return RANK_BY_NAME.get(trimmed) ?? UNRANKED_SIZE_GROUP_RANK;
}

export function compareSizeGroupRank(
  a: SizeGroupOrderKey | string | null | undefined,
  b: SizeGroupOrderKey | string | null | undefined,
): number {
  return sizeGroupRank(a) - sizeGroupRank(b);
}

/** Fixed-table SQL CASE expression matching sizeGroupRank() for queries with code + name columns. */
export function sizeGroupRankSql(alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  const clauses = CANONICAL_SIZE_GROUP_ORDER.map(
    entry => `WHEN upper(${prefix}code) = '${entry.code}' OR ${prefix}name = '${entry.name}' THEN ${entry.rank}`,
  ).join(' ');
  return `CASE ${clauses} ELSE ${UNRANKED_SIZE_GROUP_RANK} END`;
}

/** Fixed-column SQL CASE expression matching sizeGroupLabelRank() for queries exposing only sizeGroup.label. */
export function sizeGroupLabelRankSql(nameExpr: string): string {
  const clauses = CANONICAL_SIZE_GROUP_ORDER.map(
    entry => `WHEN btrim(${nameExpr}) = '${entry.name}' THEN ${entry.rank}`,
  ).join(' ');
  return `CASE ${clauses} ELSE ${UNRANKED_SIZE_GROUP_RANK} END`;
}
