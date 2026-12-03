import type { ReadScope } from '../../../loading/read-scope.ts';
import type { TransferHistoryReader } from '../../../transfers/history-http-reader.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { DocumentHistoryDialog } from './document-history-dialog.tsx';

export default function TransferHistory(p: {
  scope: ReadScope;
  reader: TransferHistoryReader;
  id: string;
  close: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  return (
    <DocumentHistoryDialog
      scope={p.scope}
      variant="transfer"
      title="调拨单操作历史"
      readPage={read => p.reader.readHistory({ ...read, parameters: { transferId: entityId('transfer', p.id), page: read.parameters, pageSize: 20 } })}
      close={p.close}
      denied={p.denied}
    />
  );
}
