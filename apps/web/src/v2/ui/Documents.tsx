import React from 'react';
import {Table,type TableProps} from '@arco-design/web-react';
import {UiStatusTag,UiEmpty,UiSortHeading,type UiStatusTagProps} from './list.tsx';
import {UiButton} from './controls.tsx';
export { formatPlainTableAmount } from './size-matrix-math.ts';

const statuses: Record<string, UiStatusTagProps> = {
  APPROVED: { label: '已审核', tone: 'success' },
  DRAFT: { label: '未审核', tone: 'warning' },
  VOID: { label: '已作废', tone: 'neutral' },
};

export function documentStatusChoices(draftCount?:number){
  return ['DRAFT','APPROVED','VOID'].map(value=>({
    value,label:String(statuses[value]?.label ?? value),
    ...(value==='DRAFT' && draftCount!=null ? { meta: '全库 '+draftCount+' 张' } : {}),
  }));
}
export interface UiDocumentStatusProps {
  status: string;
  draftApprovalFlags?: readonly ('BELOW_MINIMUM_PRICE' | 'GIFT_OR_ZERO' | 'INSUFFICIENT_STOCK')[] | undefined;
}
const DRAFT_APPROVAL_FLAG_META: Readonly<Record<'BELOW_MINIMUM_PRICE' | 'GIFT_OR_ZERO' | 'INSUFFICIENT_STOCK', { readonly label: string; readonly tone: UiStatusTagProps['tone']; readonly title: string }>> = {
  BELOW_MINIMUM_PRICE: { label: '低价', tone: 'danger', title: '有商品成交单价（含抹零折算）低于最低售价，需仓库人员、财务或管理员审核' },
  INSUFFICIENT_STOCK: { label: '缺货', tone: 'danger', title: '出库仓库存不足，审核将产生负库存，需仓库人员、财务或管理员核对处理' },
  GIFT_OR_ZERO: { label: '赠品/0元', tone: 'warning', title: '包含赠品或 0 元商品，需仓库人员、财务或管理员审核' },
};
export function UiDocumentStatus({ status, draftApprovalFlags }: UiDocumentStatusProps) {
  const props = statuses[status] ?? { label: status, tone: 'neutral' };
  const flags = status === 'DRAFT' && draftApprovalFlags && draftApprovalFlags.length > 0 ? draftApprovalFlags : null;
  if (!flags) return <UiStatusTag {...props} />;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      <UiStatusTag {...props} />
      {flags.map(flag => {
        const meta = DRAFT_APPROVAL_FLAG_META[flag];
        if (!meta) return null;
        return (
          <span key={flag} title={meta.title}>
            <UiStatusTag tone={meta.tone} label={meta.label} />
          </span>
        );
      })}
    </span>
  );
}


export type UiDetailTableProps<Row> = Pick<TableProps<Row>,'columns'|'data'|'rowKey'|'scroll'|'loading'>;
export function UiDetailTable<Row>(props:UiDetailTableProps<Row>){
  return <Table<Row> {...props} className="nj-table" pagination={false}/>;
}

export interface UiDocumentEmptyProps {
  failed?:boolean;
  emptySource?:boolean;
  retry:()=>void;
  reset:()=>void;
}
export function UiDocumentEmpty({failed,emptySource,retry,reset}:UiDocumentEmptyProps){
  return <UiEmpty message={failed?'单据读取失败':emptySource?'暂无单据':'没有符合条件的单据'}
    actions={<UiButton onClick={failed||emptySource?retry:reset}>{failed?'重试':emptySource?'刷新':'重置筛选条件'}</UiButton>}/>;
}

export type ListSort<Field>={field:Field;direction:'ascending'|'descending'};
export interface ListViewOptions<Row,Field>{
  records:Row[];
  initialPageSize?:number;
  ascendingFirst?:Field[];
  order:(sort:ListSort<Field>|null)=>Row[];
}
/** Local full-result paging only. Keep remote paging on the controlled UiPagination API. */
export function useListView<Row,Field extends string>({records,initialPageSize=20,ascendingFirst=[],order}:ListViewOptions<Row,Field>){
  const [page,go]=React.useState(1);
  const [pageSize,resize]=React.useState(initialPageSize);
  const [sort,setSort]=React.useState<ListSort<Field>|null>(null);
  const container=React.useRef<HTMLDivElement>(null);
  const pages=Math.max(1,Math.ceil(records.length/pageSize));
  const current=Math.min(page,pages);
  const pageRows=React.useMemo(()=>order(sort).slice((current-1)*pageSize,current*pageSize),[order,sort,current,pageSize,records]);
  React.useLayoutEffect(()=>go(old=>Math.min(old,pages)),[pages]);
  React.useLayoutEffect(()=>{container.current?.scrollTo({top:0});},[current,pageSize,sort]);
  function reset(){go(1);container.current?.scrollTo({top:0});}
  function sortable(field:Field,label:string){
    const direction=sort?.field===field?sort.direction:undefined;
    const first=ascendingFirst.includes(field)?'ascending':'descending';
    function toggle(){
      setSort(!direction?{field,direction:first}:direction===first?
        {field,direction:first==='ascending'?'descending':'ascending'}:null);
      reset();
    }
    return {key:field,header:<UiSortHeading label={label} {...(direction ? { direction } : {})} onClick={toggle}/>, ...(direction ? { headerAriaSort: direction } : {})};
  }
  function capturePosition(){
    const table=container.current;
    const origin=document.activeElement;
    const offsets=[table,table?.closest<HTMLElement>('.nj-list-page')].map(el=>({el,top:el?.scrollTop??0,left:el?.scrollLeft??0}));
    return ()=>{
      if(origin instanceof HTMLElement && origin.isConnected)origin.focus({preventScroll:true});
      for(const {el,top,left} of offsets)el?.scrollTo({top,left});
    };
  }
  return {container,current,pageSize,pageRows,sort,sortable,go,resize,reset,capturePosition};
}
