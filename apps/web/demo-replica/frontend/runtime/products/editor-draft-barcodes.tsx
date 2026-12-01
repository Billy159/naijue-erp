import type { EditorSizeGroupRead } from './editor-size-group.tsx';
import { ReadNotice } from './read.tsx';
import { EditorBarcodes } from './editor-barcodes.tsx';
/** Read-only, actual size-group membership. Display tuples never enter the SAVE command. */
export function DraftEditorBarcodes(p:{active:boolean;read:EditorSizeGroupRead;groupId:string;colorIds:readonly string[];fitIds:readonly string[];names:ReadonlyMap<string,string>}){
 if(!p.active)return null;
 const complete=!!p.groupId&&p.colorIds.length>0&&p.fitIds.length>0;
 const {group,phase,retry,cancel}=p.read;
 const names=new Map([...p.names,...(group?.sizes??[]).map(size=>[size.id,size.name] as const)]);
 return <>{complete&&<ReadNotice phase={phase} retry={retry} cancel={cancel}/>}{complete&&phase==='success'&&!group&&<p role="alert">尚未取得所属尺码组资料，未推测规格组合。</p>}
 <EditorBarcodes active canSupplement={false} skus={[]} barcodes={[]} draft={[]} names={names} change={()=>{}} preview={{colorIds:p.colorIds,fitIds:p.fitIds,sizeIds:complete?group?.sizes.map(size=>size.id)??[]:[]}}/>
 </>;
}
