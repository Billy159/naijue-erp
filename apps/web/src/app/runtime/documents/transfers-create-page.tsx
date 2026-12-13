import ListPage from './transfers-list-page.tsx';
import type { Options } from './transfers-page-contracts.ts';

export default function NewTransfer(p: Options) {
  return <ListPage {...p} initialDrawer={{ mode: 'create' }} />;
}
