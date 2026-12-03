import { uncertainOperation } from '../common/dialog-copy.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReplicaSalesSession } from './sales-session.ts';
import { SaleDialog } from './native-dialog.tsx';
export function WriteRecovery(p:{session:ReplicaSalesSession;committed:()=>void}) {
 const editor=p.session.editor,state=useSyncExternalStore(editor.subscribe,editor.getSnapshot,editor.getSnapshot),write=state.command.write;
 const [closed,setClosed]=useState(false),autoChecked=useRef<string|null>(null);
 useEffect(()=>{
  const key=write.command?.requestKey??null;
  if(write.phase!=='uncertain'||!key){if(write.phase==='idle'||write.phase==='committed')autoChecked.current=null;return;}
  setClosed(false);
  if(autoChecked.current!==key){
   autoChecked.current=key;
   void editor.commands.checkReceipt().then(()=>{if(editor.getSnapshot().command.write.phase==='committed')p.committed();});
  }
 },[write.phase,write.command?.requestKey,editor,p.committed]);
 const finish=async(task:Promise<boolean>)=>{await task;if(editor.getSnapshot().command.write.phase==='committed')p.committed();};
 return <>{write.phase==='uncertain'&&closed&&<button className="btn" onClick={()=>setClosed(false)}>查看保存进度</button>}{write.phase==='uncertain'&&!closed&&<SaleDialog title={uncertainOperation.title} close={()=>setClosed(true)} footer={<><button className="btn" onClick={()=>void finish(editor.commands.checkReceipt())}>{uncertainOperation.check}</button><button className="btn primary" onClick={()=>void finish(editor.commands.replayOriginal())}>{uncertainOperation.retry}</button></>}><p>{state.command.notice??uncertainOperation.body}</p></SaleDialog>}{['submitting','checking','replaying'].includes(write.phase)&&<div role="status">正在处理保存请求，请稍候… <button className="btn" onClick={()=>editor.commands.cancelWaiting()}>取消等待</button></div>}</>;
}
