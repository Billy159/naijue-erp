import { Tag } from '@arco-design/web-react';
import './standard-status-tag.css';

export function StandardStatusTag(props: { readonly label: string; readonly documentStatus: string; readonly appearance: 'pending' | 'effective' | 'void'; readonly className: string }) {
  return <Tag bordered={false} closable={false} checkable={false} className={'erp-document-tag ' + props.className}
    data-document-status={props.documentStatus} data-status-appearance={props.appearance}>{props.label}</Tag>;
}
