const networkMessage = '网络连接异常，请检查网络后重试。';

export function httpErrorMessage(status: number, payload: unknown, fallback?: string): string {
  const body = payload as { error?: { message?: unknown }; message?: unknown } | null;
  for (const message of [body?.error?.message, body?.message]) {
    if (typeof message === 'string' && /[\u4e00-\u9fff]/.test(message)) return message.trim();
  }
  if (fallback) return fallback;
  switch (status) {
    case 0: return networkMessage;
    case 401: return '登录状态已失效，请重新登录。';
    case 403: return '当前账号没有执行该操作的权限。';
    case 404: return '未找到对应的数据记录，请刷新后重试。';
    case 408: case 504: return '服务响应超时，请稍后重试。';
    case 409: return '数据刚刚已被他人修改，请刷新后再试。';
    case 413: return '上传内容过大，请压缩后再试。';
    case 400: case 422: return '提交的数据格式有误，请检查后重试。';
    case 429: case 503: return '当前系统繁忙，请稍后再试。';
    default: return '请求失败，请稍后重试。';
  }
}

export async function readTransport<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') throw error;
    if (error instanceof SyntaxError) throw new Error('服务器返回的数据无效，请重试。');
    throw new Error(httpErrorMessage(0, error));
  }
}

export async function readResponseText(response: Response): Promise<string> {
  if (!response.ok) {
    try { return await response.text(); } catch { return ''; }
  }
  return readTransport(() => response.text());
}

export function httpStatusCode(status: number): string {
  return status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : `HTTP_${status}`;
}
