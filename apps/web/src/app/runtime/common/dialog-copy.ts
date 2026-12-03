export const unsavedChanges = {
  leaveTitle: '还没保存，要离开吗？',
  leaveBody: '离开后，这次改的内容不会保留。',
  discardTitle: '放弃这次修改吗？',
  discardBody: '这次改的内容不会保留。',
} as const;

export const uncertainOperation = {
  title: '正在确认保存结果',
  body: '网络响应较慢，系统正在自动核对是否已保存成功；已填内容不会丢失。',
  check: '立即核对',
  retry: '重新提交',
} as const;
