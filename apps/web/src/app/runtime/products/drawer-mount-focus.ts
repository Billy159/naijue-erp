import type { ReadScope } from '../../../loading/read-scope.ts';
export function createDrawerMountFocus(options:{
 workbench:{current:HTMLDivElement|null};scope:Pick<ReadScope,'active'>;
 parent:Pick<ReadScope,'active'>;anchor:HTMLElement|null;
}):(node:HTMLDivElement|null)=>void {
 let attempted=false;
 return node=>{
  options.workbench.current=node;
  if(!node||attempted)return;
  attempted=true;
  const opener=options.anchor,document=node.ownerDocument;
  if(!node.isConnected||!options.scope.active||!options.parent.active||!document.hasFocus()||
   !opener?.isConnected||opener.ownerDocument!==document||document.activeElement!==opener)return;
  node.focus({preventScroll:true});
 };
}
