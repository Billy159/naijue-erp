import {Component,Suspense,lazy,useEffect,useState,type ComponentType,type ReactNode} from 'react';
import type {ReadScope} from '../../../loading/read-scope.ts';
import {InlineLoadingNotice,ModalLoadingSkeleton,PageLoadingSkeleton} from './loading-states.tsx';

interface BoundaryProps {children:ReactNode;failed:()=>void;fallback:ReactNode}
export class LeafErrorBoundary extends Component<BoundaryProps,{failed:boolean}>{
 override state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 override componentDidCatch(){this.props.failed();}
 override render(){return this.state.failed?this.props.fallback:this.props.children;}
}
export function AsyncLeaf<P extends object>(p:{load:()=>Promise<{default:ComponentType<P>}>;prepared?:ComponentType<P>|undefined;scope:ReadScope;label:string;title?:string;layout?:'inline'|'form'|'table'|'modal';children:(Leaf:ComponentType<P>)=>ReactNode;pending?:ReactNode;recovery?:ReactNode;close?:()=>void;closeLabel?:string;failed?:()=>void;retry?:()=>boolean}){
 const [Leaf,setLeaf]=useState(()=>p.prepared?null:lazy(p.load)),[attempt,setAttempt]=useState(0),[closed,setClosed]=useState(false),[active,setActive]=useState(p.scope.active);
 useEffect(()=>{const abort=()=>setActive(false);p.scope.signal.addEventListener('abort',abort,{once:true});if(!p.scope.active)abort();return()=>p.scope.signal.removeEventListener('abort',abort);},[p.scope]);
 const retry=()=>{if(!p.scope.active||p.retry?.()===false)return;setLeaf(p.prepared?null:()=>lazy(p.load));setAttempt(value=>value+1);setClosed(false);};
 if(!active||!p.scope.active)return null;
 if(closed)return <button type="button" className="btn" onClick={retry}>重新打开{p.label}</button>;
 const onClose=p.close?()=>{if(p.scope.active)p.close?.();}:undefined;
 const pendingNode=p.pending!==undefined
  ?<>{p.pending}{onClose&&<button type="button" className="btn" onClick={onClose}>{p.closeLabel??'关闭'}</button>}</>
  :p.layout==='form'||p.layout==='table'
   ?<PageLoadingSkeleton variant={p.layout} {...(p.title?{title:p.title}:{})} label={`正在加载${p.label}…`} {...(onClose?{onBack:onClose,backLabel:p.closeLabel??'返回列表'}:{})} delayed/>
   :p.layout==='modal'
    ?<ModalLoadingSkeleton variant="list" label={`正在加载${p.label}…`}/>
    :<InlineLoadingNotice label={`正在加载${p.label}…`} {...(onClose?{onCancel:onClose,cancelLabel:p.closeLabel??'关闭'}:{})}/>;
 const fallback=<><span role="alert">{p.label}加载失败，当前输入已保留。<button type="button" className="btn" onClick={retry}>重试{p.label}</button><button type="button" className="btn" onClick={()=>{if(!p.scope.active)return;if(p.close)p.close();else setClosed(true);}}>{p.closeLabel??'关闭'}</button></span>{p.recovery}</>;
 const Resolved=p.prepared??Leaf!;
 return <LeafErrorBoundary key={attempt} failed={()=>{if(p.scope.active)p.failed?.();}} fallback={fallback}>{p.prepared?p.children(Resolved):<Suspense fallback={pendingNode}>{p.children(Resolved)}</Suspense>}</LeafErrorBoundary>;
}
