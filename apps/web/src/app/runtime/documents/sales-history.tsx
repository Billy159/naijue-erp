import type { ReadScope } from '../../../loading/read-scope.ts';
import type { SalesHistoryReader } from '../../../sales/history-http-reader.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { DocumentHistoryDialog } from './document-history-dialog.tsx';

export default function SalesHistory(p: {
  scope: ReadScope;
  id: string;
  reader: SalesHistoryReader;
  close: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  return (
    <DocumentHistoryDialog
      scope={p.scope}
      title="销货单操作历史"
      intro="仅显示本系统已记录的保存、审核、弃审和作废；旧系统操作记录未必保留。"
      readPage={read => p.reader.readHistory({ ...read, parameters: { salesId: entityId('sales', p.id), page: read.parameters, pageSize: 20 } })}
      close={p.close}
      denied={p.denied}
    />
  );
}
