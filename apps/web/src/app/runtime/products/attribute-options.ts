export const productThicknessOptions = ['薄款', '常规', '厚款'] as const;

export const productCollarOptions = [
  ['圆领', '圆领'],
  ['中领', '中领'],
  ['高领', '高领'],
  ['西装领', '西装领'],
  ['翻领', '翻领'],
  ['立领', '立领'],
  ['立翻领', '立翻领'],
  ['棒球领', '棒球领'],
  ['带帽', '带帽'],
  ['交叉领', '交叉领'],
  ['平驳头', '平驳头'],
  ['枪驳头', '枪驳头'],
] as const;

export const productTrouserOptions = [
  ['正常裤脚', '正常裤脚'],
  ['裤脚偏小', '裤脚偏小'],
  ['裤脚偏大', '裤脚偏大'],
  ['大版裤', '大版裤'],
  ['小脚裤', '小脚裤'],
  ['直筒', '直筒'],
] as const;

export const productShapeOptions = [...productCollarOptions, ...productTrouserOptions] as const;
