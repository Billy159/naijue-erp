import {Table,type TableProps} from '@arco-design/web-react';
import { UiStatusTag, UiEmpty, type UiStatusTagProps } from './list.tsx';
import {UiButton} from './controls.tsx';
export { formatPlainTableAmount } from './size-matrix-math.ts';

const statuses: Record<string, UiStatusTagProps> = {
  APPROVED: { label: '已审核', tone: 'success' },
  DRAFT: { label: '未审核', tone: 'warning' },
  VOID: { label: '已删除', tone: 'neutral' },
};

export function documentStatusChoices(draftCount?:number){
  return ['DRAFT','APPROVED'].map(value=>({
    value,label:String(statuses[value]?.label ?? value),
    ...(value==='DRAFT' && draftCount!=null ? { meta: '全库 '+draftCount+' 张' } : {}),
  }));
}
interface UiDocumentStatusProps {
  status: string;
}
export function UiDocumentStatus({ status }: UiDocumentStatusProps) {
  const props = statuses[status] ?? { label: status, tone: 'neutral' };
  return <UiStatusTag {...props} />;
}


type UiDetailTableProps<Row> = Pick<TableProps<Row>,'columns'|'data'|'rowKey'|'scroll'|'loading'>;
export function UiDetailTable<Row>(props:UiDetailTableProps<Row>){
  return <Table<Row> {...props} className="nj-table" pagination={false}/>;
}

interface UiDocumentEmptyProps {
  failed?:boolean;
  emptySource?:boolean;
  retry:()=>void;
  reset:()=>void;
}
export function UiDocumentEmpty({failed,emptySource,retry,reset}:UiDocumentEmptyProps){
  return <UiEmpty message={failed?'单据读取失败':emptySource?'暂无单据':'没有符合条件的单据'}
    actions={<UiButton onClick={failed||emptySource?retry:reset}>{failed?'重试':emptySource?'刷新':'重置筛选条件'}</UiButton>}/>;
}
