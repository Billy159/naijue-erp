import {CandidateScrollStatus} from '../common/ui/candidate-scroll.tsx';

export function FinderMatch({text,search}:{text:string;search:string}){
 const query=search.trim(),i=query?text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()):-1;
 return i<0?text:<>{text.slice(0,i)}<mark>{text.slice(i,i+query.length)}</mark>{text.slice(i+query.length)}</>;
}

export function FinderProgress({loaded,total,phase,retry}:{loaded:number;total:bigint;phase:string;retry:()=>void}){
 return <div className="pf-progress"><CandidateScrollStatus hasRows={loaded>0} phase={phase} message="商品读取失败" retry={retry}/>
  {phase==='ready'&&loaded>0&&(BigInt(loaded)<total?<small>已加载 {loaded} / {String(total)} 项 · 下滑继续加载</small>
  :<small>共 {String(total)} 项 · 回车或点击确认</small>)}
 </div>;
}
