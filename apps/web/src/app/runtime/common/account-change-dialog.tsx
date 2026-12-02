import Input from '@arco-design/web-react/es/Input';
import Modal from '@arco-design/web-react/es/Modal';
import './account-password.css';

export type OwnPasswordField = 'currentPassword' | 'newPassword' | 'confirmation';

export interface OwnPasswordFields {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmation: string;
}

export type OwnPasswordErrors = Partial<Record<OwnPasswordField, string>> & { readonly form?: string };

/** T38 approved Arco modal presentation. Validation and authenticated submit stay with the host. */
export function ChangeOwnPasswordDialogView({ visible, submitting, fields, errors, onCancel, onSubmit, onFieldChange, onAfterOpen }: {
  readonly visible: boolean;
  readonly submitting: boolean;
  readonly fields: OwnPasswordFields;
  readonly errors: OwnPasswordErrors;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
  readonly onFieldChange: (field: OwnPasswordField, value: string) => void;
  readonly onAfterOpen: () => void;
}) {
  const field = (key: OwnPasswordField, label: string, autoComplete: string, hint?: string) => {
    const error = errors[key];
    const description = error ? `account-${key}-error` : hint ? `account-${key}-hint` : undefined;
    return <div className="account-password-field" key={key}>
      <label htmlFor={`account-${key}`}>{label}</label>
      <Input.Password className="iw-arco-input" id={`account-${key}`} data-account-password={key} value={fields[key]}
        onChange={value => onFieldChange(key, value)} placeholder={`请输入${label}`} autoComplete={autoComplete}
        visibilityToggle disabled={submitting} {...(error ? { status: 'error' as const } : {})}
        aria-invalid={!!error} aria-describedby={description} />
      {error ? <span id={description} className="account-password-error" role="alert">{error}</span>
        : hint ? <span id={description} className="account-password-hint">{hint}</span> : null}
    </div>;
  };
  return <Modal className="account-password-modal iw-arco-modal iw-arco-controls" visible={visible} title="修改密码"
    onCancel={onCancel} onOk={onSubmit} confirmLoading={submitting}
    okText={submitting ? '保存中…' : '保存'} cancelText="取消" closable={!submitting} escToExit={!submitting}
    cancelButtonProps={{ disabled: submitting }} maskClosable={false} unmountOnExit
    afterOpen={onAfterOpen}>
    <div className="account-password-fields">
      {field('currentPassword', '原密码', 'current-password')}
      {field('newPassword', '新密码', 'new-password', '至少 8 位')}
      {field('confirmation', '确认新密码', 'new-password')}
    </div>
    {errors.form && <p className="account-password-error" role="alert">{errors.form}</p>}
  </Modal>;
}
