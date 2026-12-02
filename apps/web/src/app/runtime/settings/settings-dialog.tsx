import { Modal } from '@arco-design/web-react';
import type { ComponentProps } from 'react';

type SettingsDialogProps = Omit<ComponentProps<typeof Modal>, 'maskClosable' | 'cancelText'>;

export function SettingsDialog(props: SettingsDialogProps) {
  return <Modal {...props} maskClosable={false} cancelText="取消"/>;
}
