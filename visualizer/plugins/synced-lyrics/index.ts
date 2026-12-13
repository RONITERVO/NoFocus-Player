import type { Plugin } from '../host';
import { native, status, value } from '../../bridge';
import { parseLyrics } from './parse';
import panel from './panel.html';

export const lyrics: Plugin = {
  id: 'synced-lyrics',
  title: 'Synced lyrics',
  detail: 'Show timed lines and words with the music.',
  setup(scope) {
    const { player } = scope;
    scope.mount('songActions', '<button id="editLyrics">Lyrics</button>');
    scope.mount('panels', panel);
    scope.cues = (song) => song.segments;
    scope.click('editLyrics', async () => {
      const { song } = player;
      if (!song) return;
      await native('pause', { id: song.id });
      value('titleInput').value = song.title;
      value('jsonInput').value = song.lyrics;
      value('guideInput').value = song.guide;
      player.show('lyrics');
    });
    scope.click('copyPrompt', async () => {
      await native('prompt');
      status('Prompt copied.');
    });
    scope.click('shareGemini', () => native('shareGemini'));
    scope.click('pickLyrics', async () => {
      value('jsonInput').value = (await native('pickLyrics')).text;
      status('File loaded. Save to preview.');
    });
    scope.click('saveLyrics', async () => {
      const { song } = player;
      if (!song) return;
      const lyrics = value('jsonInput').value.trim(),
        guide = value('guideInput').value;
      const title = value('titleInput').value.trim() || song.title;
      const { segments, review } = parseLyrics(lyrics, song.duration, title, guide);
      await player.save({ title, lyrics, guide, segments });
      player.show('listen');
      status(review);
    });
    scope.click('closeLyrics', () => player.show('listen'));
    scope.onBack = () => {
      if (player.panel === 'lyrics') player.show('listen');
    };
  },
};
