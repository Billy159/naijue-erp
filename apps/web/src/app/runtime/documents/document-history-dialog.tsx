import { useEffect, useState, useSyncExternalStore } from 'react';
import { LatestQuery, type QueryRead } from '../../../loading/latest-query.ts';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { DocumentHistoryEntry } from '../../../transport/document-history-reader.ts';
import { SaleDialog } from './native-dialog.tsx';

const ACTION_LABELS = { SAVE: '保存', APPROVE: '审核', UNAPPROVE: '弃审', VOID: '作废' } as const;

export interface DocumentHistoryPage {
  readonly page: number;
  readonly exactTotal: string;
  readonly items: readonly DocumentHistoryEntry[];
}

export function DocumentHistoryDialog(props: {
  readonly scope: ReadScope;
  readonly title: string;
  readonly variant?: 'transfer';
  readonly intro?: string;
  readonly readPage: (read: QueryRead<number>) => Promise<DocumentHistoryPage>;
  readonly close: () => void;
  readonly denied: (error: HttpQueryError) => void;
}) {
  const [query] = useState(() => new LatestQuery({ scope: props.scope, execute: props.readPage }));
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  const data = state.success?.data;
  const run = (page: number) => void query.run(page);
  useEffect(() => {
    run(1);
    return () => query.dispose();
  }, [query]);
  useEffect(() => {
    if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) {
      props.denied(state.error);
    }
  }, [state.error]);
  return (
    <SaleDialog
      {...(props.variant ? { variant: props.variant } : {})}
      title={props.title}
      close={props.close}
      footer={
        data && (
          <>
            <span>共 {data.exactTotal} 条</span>
            <button className="btn" disabled={state.phase === 'loading' || data.page <= 1} onClick={() => run(data.page - 1)}>
              上一页
            </button>
            <span>第 {data.page} 页</span>
            <button
              className="btn"
              disabled={state.phase === 'loading' || BigInt(data.page) * 20n >= BigInt(data.exactTotal)}
              onClick={() => run(data.page + 1)}
            >
              下一页
            </button>
          </>
        )
      }
    >
      {props.intro && <p>{props.intro}</p>}
      {state.phase === 'loading' ? (
        <ModalLoadingSkeleton variant="list" label="正在读取操作历史…" />
      ) : state.error ? (
        <p role="alert">
          操作历史读取失败{' '}
          <button className="btn" onClick={() => run(state.request?.parameters ?? 1)}>
            重试
          </button>
        </p>
      ) : (
        data?.items.map(row => (
          <article className="tc-history" key={row.id}>
            <strong>
              {ACTION_LABELS[row.action]} · 第 {row.newVersion} 版
            </strong>
            <small>
              {new Date(row.occurredAt).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })}
            </small>
          </article>
        ))
      )}
      {state.phase === 'success' && !data?.items.length && <p>暂无成功业务历史</p>}
    </SaleDialog>
  );
}
