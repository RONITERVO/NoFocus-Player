import type { Plugin } from '../host';
import { $, native, status, value } from '../../bridge';
import panels from './panels.html';
import { setupQueue } from './queue';
import { encode } from './encode';

export const videoExport: Plugin = {
  id: 'video-export',
  title: 'Video export',
  detail: 'Render on this phone or a paired PC.',
  setup(scope) {
    const { player, signal } = scope;
    const event = scope.click.bind(scope);
    scope.mount('headerActions', '<button id="queueButton" class="quiet" hidden>PC queue</button>');
    scope.mount('songActions', '<button id="showExport">Export video</button>');
    scope.mount('panels', panels);
    let exporting = false,
      cancelled = false;
    window.addEventListener(
      'cancelled',
      () => {
        cancelled = true;
      },
      { signal },
    );
    const config = () => {
      const [width, height] = value('size').value.split('x').map(Number);
      return { width, height, fps: Number(value('fps').value) };
    };

    scope.preview = config;
    scope.onSong = (song) => {
      const p = song.profile;
      value('size').value = p ? p.width + 'x' + p.height : '720x1280';
      value('fps').value = String(p?.fps || 30);
      value('videoQuality').value = p?.mode || 'publish';
      value('audioQuality').value = p?.audio || 'preserve';
      value('phoneEncoder').value = p?.encoder || 'auto';
    };
    scope.onBack = () => {
      if (player.panel === 'export') $('closeExport').click();
      if (player.panel === 'queue') $('closeQueue').click();
    };
    const { refreshPc, exportBusy } = setupQueue(scope, setBusy);
    event('showExport', async () => {
      const { song } = player;
      if (!song) return;
      await native('pause', { id: song.id });
      player.show('export');
      status('');
      await refreshPc();
      $('audioInfo').textContent =
        `${song.codec} · ${song.rate.toLocaleString()} Hz · ${song.channels} channels`;
    });
    event('closeExport', async () => {
      if (exporting) return;
      await player.reset();
      player.show('listen');
    });
    event('cancelExport', async () => {
      cancelled = true;
      await native('cancel');
    });
    event('shareExport', () => native('shareExport'));
    function setBusy(busy: boolean) {
      exporting = busy;
      player.busy(busy);
      for (const id of ['exportOptions', 'startExport', 'shareExport', 'closeExport']) $(id).hidden = busy;
      $('cancelExport').hidden = !busy;
    }
    event('startExport', async () => {
      const { song, samples } = player;
      if (!song || !samples || exporting) return;
      exportBusy(true);
      cancelled = false;
      $('cancelExport').textContent = 'Cancel export';
      $('exportStats').hidden = true;
      $('exportProgress').textContent = 'Choosing export destination…';
      $('progress').hidden = false;
      const progress = $('progress') as HTMLProgressElement;
      progress.value = 0;

      try {
        const settings = config();
        const options = {
          id: song.id,
          includeLyrics: player.segments().length > 0,
          ...settings,
          mode: value('videoQuality').value,
          audio: value('audioQuality').value,
          encoder: value('phoneEncoder').value,
        };
        const target = value('exportTarget').value;
        await native('pcTarget', { target });
        const pc = target === 'phone' ? { available: false } : await native('pcAvailable');
        if (cancelled) throw new Error('Export cancelled.');
        if (target === 'pc' && !pc.available)
          throw new Error(`PC unavailable: ${pc.reason}. Start the companion and connect to the same Wi-Fi.`);
        if (pc.available) {
          $('cancelExport').textContent = 'Pause transfer';
          $('exportProgress').textContent = 'Sending source to paired PC…';
          await native('pcBegin', options);
          $('exportProgress').textContent =
            'Upload finished. You can leave this screen while the PC renders.';
          status('Export queued on the paired PC. Prepare another song, or open PC queue to check progress.');
          return;
        }
        status(target === 'auto' ? `Using this phone. ${pc.reason || ''}` : 'Rendering on this phone.');

        await encode({ ...song, segments: player.segments() }, samples, settings, options, () => cancelled);
      } catch (error) {
        await native('cancel');
        $('exportProgress').textContent = '';
        status((error as Error).message, true);
      } finally {
        exportBusy(false);
        await refreshPc();
      }
    });
  },
};
