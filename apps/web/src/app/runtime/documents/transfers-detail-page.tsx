import ListPage from './transfers-list-page.tsx';
import type { Options } from './transfers-page-contracts.ts';

export default function NativeTransfer(p: Options & { id: string }) {
  return <ListPage {...p} initialDrawer={{ mode: 'view', id: p.id }} />;
}
