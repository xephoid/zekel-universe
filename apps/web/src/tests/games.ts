// The site fetches a game's code when a page needs it. A test that reads the
// list of games (GLUES, RULEBOOKS) straight away fetches them first:
// `await loadEveryGame()` at the top of the file.

import { GAME_IDS, loadGame } from '../glue';

export async function loadEveryGame(): Promise<void> {
  await Promise.all(GAME_IDS.map(loadGame));
}
