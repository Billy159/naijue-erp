import type { Ref, ReactNode } from 'react';
export interface DemoSingleSelectFocusHandle { focus(): void }
export interface DemoSingleSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly groupLabel?: string;
}

interface CommonProps {
  readonly label: string;
  readonly value: string;
  readonly options: readonly DemoSingleSelectOption[];
  readonly disabled: boolean;
  readonly open: boolean;
  readonly focusOnMount?: boolean;
  readonly placeholder?: string;
  readonly loading?: boolean;
  readonly allowClear?: boolean;
  readonly onClear?: () => void;
  readonly dropdownRender?: (menu: ReactNode) => ReactNode;
  readonly required?: boolean;
  readonly onSearch?: (value: string) => void;
  readonly focusRef?: Ref<DemoSingleSelectFocusHandle>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChange: (value: string, option: DemoSingleSelectOption) => void;
}

export type DemoSingleSelectActionProps = CommonProps & (
  | { readonly presentation: 'page-size'; readonly popupWidth?: never; readonly placement?: never }
  | { readonly presentation: 'tag' | 'flat'; readonly popupWidth: number; readonly placement?: 'bl' | 'tl' }
);

export function loadDemoSingleSelectAction() {
  return import('./single-select-action.tsx');
}

export { createDemoSingleSelectStyles } from './single-select-styles.ts';
