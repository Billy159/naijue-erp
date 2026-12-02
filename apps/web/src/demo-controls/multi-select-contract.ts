import type { ReactNode, UIEvent } from 'react';

export interface DemoMultiOption {
  readonly id: string;
  readonly name: string;
  readonly searchTerms?: readonly string[];
  readonly parentId?: string | null;
  readonly disabled?: boolean;
}

export interface DemoMultiSelectActionProps {
  readonly label: string;
  readonly allLabel: string;
  readonly options: readonly DemoMultiOption[];
  readonly selectedOptions?: readonly DemoMultiOption[];
  readonly hierarchy?: 'category-branches';
  readonly value: readonly string[];
  readonly completeUniverse?: boolean;
  readonly disabled?: boolean;
  readonly focusOnMount?: boolean;
  readonly onChange: (ids: readonly string[]) => void;
  readonly onIncompleteSelection?: (option: DemoMultiOption, reason?: 'branch-exclusion') => void;
  readonly open?: boolean;
  readonly onOpen?: (open: boolean) => void;
  readonly search?: string;
  readonly onSearch?: (search: string) => void;
  readonly onMenuScroll?: (event: UIEvent<HTMLElement>) => void;
  readonly renderMenu?: (menu: ReactNode) => ReactNode;
  readonly menuItemLimit?: number;
}
