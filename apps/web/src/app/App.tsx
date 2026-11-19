import type { CommandCatalog } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { Dialogs } from './Dialogs.tsx';
import { MemoList } from './MemoList.tsx';
import { PlayerBar } from './PlayerBar.tsx';
import { StatusBar } from './StatusBar.tsx';
import { Toolbar } from './Toolbar.tsx';

/** The window (PRD §6): the toolbar row, the memo list, the player, the status bar. */
export function App({ app, catalog }: { readonly app: AppController; readonly catalog: CommandCatalog }) {
  return (
    <div class="vx-app">
      <Toolbar app={app} catalog={catalog} />
      <MemoList app={app} />
      <PlayerBar app={app} catalog={catalog} />
      <StatusBar app={app} />
      <Dialogs app={app} catalog={catalog} />
    </div>
  );
}
