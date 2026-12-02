import type { ReactNode } from 'react';

export function DocumentDetailFooter({ id, className, children, pagination }: {
  id?: string;
  className?: string;
  children: ReactNode;
  pagination?: ReactNode;
}) {
  return <footer id={id} className={['tc-foot', 'tc-detail-footer', className].filter(Boolean).join(' ')}>
    <div className="tc-detail-footer-main">{children}</div>
    {pagination}
  </footer>;
}

export function DocumentDetailSummary({ styles, quantity, children, className }: {
  styles: ReactNode;
  quantity: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return <div className={['tc-detail-summary', className].filter(Boolean).join(' ')}>
    <strong>{styles}款</strong><strong>{quantity}件</strong>{children}
  </div>;
}
