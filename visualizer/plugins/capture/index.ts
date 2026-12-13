import type { Plugin } from '../host';
import { native } from '../../bridge';

export const capture: Plugin = {
  id: 'capture',
  title: 'Video capture',
  detail: 'Record a video or open your latest capture.',
  setup(scope) {
    scope.mount(
      'libraryActions',
      '<button id="capture">Capture video</button><button id="latest">Latest capture</button>',
    );
    scope.onLatest = () => scope.player.importSong('latest');
    scope.click('capture', () => native('capture'));
    scope.click('latest', scope.onLatest);
  },
};
