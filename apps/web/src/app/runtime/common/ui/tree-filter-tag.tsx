import Tag from '@arco-design/web-react/es/Tag';
import type { TreeSelectProps } from '@arco-design/web-react/es/TreeSelect';
export const renderTreeFilterTag: NonNullable<TreeSelectProps['renderTag']> = ({label,closable,onClose}) => {
 if(label === null && !closable)return null;
 return <Tag visible closable={closable} onClose={onClose} className="arco-input-tag-tag arco-tree-select-tag"
  title={typeof label==='string'?label:undefined} __closeIconProps={{onMouseDown:event=>event.preventDefault()}}>{label}</Tag>;
};
