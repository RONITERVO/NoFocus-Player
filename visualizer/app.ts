import { createVideoRenderer } from './vendor/src/lib/video/VideoRenderer';
import { OfflineSpectrum } from './vendor/src/lib/video/OfflineSpectrum';
import type { MusicLyricTheme } from './vendor/src/types';
import { $, clock, event, native, playback, sleep, status, value, type Song } from './bridge';
import { PluginHost } from './plugins/host';
import { plugins } from './plugins';
type Renderer = Awaited<ReturnType<typeof createVideoRenderer>>;
let song: Song | undefined,
  samples: Float32Array | undefined,
  renderer: Renderer | undefined,
  spectrum: OfflineSpectrum | undefined;
let frame = -1,
  rendering = false,
  exporting = false,
  loading = false,
  panel = 'library',
  lastError = '',
  generation = 0;
let screenAwake = false;
let scrubbing = false;

let foreground = window.Native.visible(),
  hidden = false,
  full = false,
  timer = 0,
  returnPanel = 'library';
let renderVersion = 0;
let wasPlaying = false;
const visible = () => foreground && !document.hidden;
const host: PluginHost = new PluginHost(
  {
    get song() {
      return song;
    },
    get samples() {
      return samples;
    },
    get panel() {
      return panel;
    },
    get visible() {
      return visible();
    },
    show,
    reset,
    importSong,
    list: async () => {
      await list();
    },
    segments: () => host.segments(song),
    busy(active) {
      exporting = active;
      value('libraryButton').disabled = active;
      value('pluginButton').disabled = active;
    },
    async save(fields) {
      song = await native('save', { id: song!.id, ...fields });
      $('songTitle').textContent = song!.title;
      await reset();
    },
  },
  plugins,
);
const config = () => host.preview();
function fullscreen(next: boolean) {
  if (full === next) return;
  full = next;
  document.body.classList.toggle('full', full);
  window.Native.fullscreen(full);
  if (song && !hidden) queueResize();
}
function show(id: string) {
  if (id !== 'listen') fullscreen(false);
  panel = id;
  document.body.dataset.panel = id;
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== id;
  $('pluginButton').hidden = !['library', 'listen'].includes(id);
  $('headerActions').hidden = !['library', 'listen'].includes(id);
  $('libraryButton').hidden = id === 'plugins';
  $('libraryButton').textContent = id === 'library' && song ? 'Now playing' : 'Library';
  value('libraryButton').disabled = id === 'library' && !song;
  window.scrollTo(0, 0);
  status('');
  schedule();
}

function busyImport(busy: boolean) {
  loading = busy;
  for (const control of document.querySelectorAll<HTMLButtonElement>('#library button,header button'))
    control.disabled = busy;
}
async function list() {
  const result = await native('list');
  $('songs').replaceChildren();
  value('volume').value = String(result.volume);

  if (!result.songs.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Your imported songs will appear here.';
    $('songs').append(p);
  }
  for (const item of result.songs as Song[]) {
    const row = document.createElement('div');
    row.className = 'song';
    const open = document.createElement('button');
    open.className = 'open';
    open.textContent = item.title;
    const detail = document.createElement('small');
    detail.textContent = `${clock(item.duration)} · ${item.codec}`;
    open.append(detail);
    open.onclick = () => select(item).catch((error) => status(error.message, true));
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.textContent = 'Remove';
    remove.onclick = async () => {
      if (
        loading ||
        exporting ||
        !confirm('Remove this song from the app library? Your original file and exported videos will remain.')
      )
        return;
      try {
        await native('delete', { id: item.id });
        if (song?.id === item.id) {
          song = undefined;
          samples = undefined;
          renderer?.destroy();
          renderer = undefined;
        }
        await list();
        show('library');
      } catch (error) {
        status((error as Error).message, true);
      }
    };
    row.append(open, remove);
    $('songs').append(row);
  }
  return result;
}
async function select(item: Song) {
  if (loading || exporting) return;
  busyImport(true);
  const version = ++generation;
  try {
    status('Loading visualization…');
    if (song?.id !== item.id || !samples) {
      const response = await fetch(`/analysis/${encodeURIComponent(item.id)}`);
      if (!response.ok) throw new Error('This song’s analysis is missing. Import it again.');
      samples = new Float32Array(await response.arrayBuffer());
    }
    if (version !== generation) return;
    song = await native('select', { id: item.id });
    host.selected(song!);
    await native('load', { id: item.id });
    value('theme').value = song!.theme;
    $('songTitle').textContent = song!.title;
    value('seek').max = String(song!.duration);
    $('duration').textContent = clock(song!.duration);
    await reset();
    show('listen');
    if (playback().playing && !hidden) fullscreen(true);
  } finally {
    busyImport(false);
  }
}
async function reset() {
  clearTimeout(resizeTimer);
  const version = ++renderVersion;
  renderer?.destroy();
  renderer = undefined;
  frame = -1;
  $('stage').replaceChildren();
  $('stage').hidden = hidden;
  $('hideVisuals').textContent = hidden ? 'Show visuals' : 'Hide visuals';
  if (hidden) return;
  if (!song || !samples) return;
  spectrum = new OfflineSpectrum([samples], 44100);
  const size = config();
  if (full) {
    const scale = Math.min(devicePixelRatio, 1080 / Math.max(innerWidth, innerHeight));
    size.width = Math.round(innerWidth * scale);
    size.height = Math.round(innerHeight * scale);
  }
  const output = await createVideoRenderer({
    ...size,
    theme: song.theme,
    title: song.title,
    segments: host.segments(song),
    duration: song.duration,
  });
  if (renderVersion !== version) {
    output.destroy();
    return;
  }
  renderer = output;
  $('stage').replaceChildren(renderer.canvas);
  renderer.draw(0, spectrum);
  frame = 0;
}
async function drawTo(target: number) {
  if (!renderer || !spectrum || !song) return;
  if (target < frame) await reset();
  const current = renderer,
    analysis = spectrum,
    fps = config().fps;
  // Jump to the current audio clock after a long seek or time off screen.
  // A full-screen view follows the live position even on slow devices.
  // Only an export-sized preview rebuilds recent history for pixel parity.
  if (full || target - frame > fps * 2) frame = Math.max(frame, target - 1);
  while (frame < target && current && current === renderer && !exporting && visible() && panel === 'listen') {
    current!.draw(++frame / fps, analysis!);
    if (frame % 8 === 0) await sleep();
  }
}

function awake(active: boolean) {
  if (active !== screenAwake) {
    screenAwake = active;
    window.Native.visualActive(active);
  }
}
function schedule() {
  clearTimeout(timer);
  window.dispatchEvent(new Event('panelchange'));
  if (!visible() || panel !== 'listen') {
    awake(false);
    return;
  }
  timer = window.setTimeout(tick, 0);
}
window.setVisible = (active) => {
  foreground = active;
  schedule();
};
document.addEventListener('visibilitychange', schedule);
async function tick() {
  if (!visible() || panel !== 'listen') return;
  const state = playback();
  awake(!hidden && state.playing);
  if (full && wasPlaying && !state.playing) fullscreen(false);
  wasPlaying = state.playing;
  if (song && !loading && !rendering && !exporting) {
    if (state.error && state.error !== lastError) {
      lastError = state.error;
      status(state.error, true);
    }
    if (state.id === song.id) {
      if (!scrubbing) {
        value('seek').value = String(state.seconds);
        $('position').textContent = clock(state.seconds);
      }
      $('play').textContent = state.playing ? 'Pause' : 'Play';
      rendering = true;
      try {
        if (!hidden)
          await drawTo(
            Math.min(Math.ceil(song.duration * config().fps) - 1, Math.floor(state.seconds * config().fps)),
          );
      } catch (error) {
        status((error as Error).message, true);
      } finally {
        rendering = false;
      }
    }
  }

  clearTimeout(timer);
  if (visible() && panel === 'listen')
    timer = window.setTimeout(tick, state.playing && !hidden ? 1000 / Math.min(30, config().fps) : 250);
}
async function importSong(action: string) {
  if (loading || exporting) return;
  busyImport(true);
  status('Choose your original audio or captured master video.');
  let imported: Song | undefined;
  try {
    imported = await native(action);
    await list();
  } finally {
    busyImport(false);
  }
  if (imported) await select(imported);
}
event('libraryButton', async () => {
  if (exporting) return;
  if (panel === 'library' && song) {
    show('listen');
    return;
  }
  show('library');
  await list();
});
event('importMedia', () => importSong('pickMedia'));
event('play', async () => {
  if (!song || loading) return;
  const state = playback();
  const start = !state.playing || state.id !== song.id;
  await native(start ? 'play' : 'pause', { id: song.id });
  if (start && !hidden) fullscreen(true);
  schedule();
});
value('volume').addEventListener('input', () =>
  native('volume', { value: Number(value('volume').value) }).catch((error) => status(error.message, true)),
);
value('seek').addEventListener('pointerdown', () => {
  scrubbing = true;
});
window.addEventListener('pointerup', () => {
  setTimeout(() => {
    scrubbing = false;
  }, 0);
});
value('seek').addEventListener('pointercancel', () => {
  scrubbing = false;
});
value('seek').addEventListener('input', () => {
  $('position').textContent = clock(Number(value('seek').value));
});
value('seek').addEventListener('change', async () => {
  scrubbing = false;
  if (!song || loading || exporting) return;
  const seconds = Number(value('seek').value),
    resume = playback().playing;
  loading = true;
  try {
    await native('pause', { id: song.id });
    await native('seek', { id: song.id, seconds });
    status('Syncing visualization…');
    await drawTo(Math.floor(seconds * config().fps));
    if (resume) await native('play', { id: song.id });
    status('');
  } catch (error) {
    status((error as Error).message, true);
  } finally {
    loading = false;
  }
});
value('theme').addEventListener('change', async () => {
  if (!song || exporting || loading) return;
  loading = true;
  try {
    song.theme = value('theme').value as MusicLyricTheme;
    await native('save', { id: song.id, theme: song.theme });
    await reset();
  } catch (error) {
    status((error as Error).message, true);
  } finally {
    loading = false;
  }
});

let resizeTimer = 0;
function queueResize() {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (visible() && panel === 'listen') void reset().catch(error => status(error.message, true));
  }, 100);
}
window.addEventListener('resize', () => {
  if (full && visible()) queueResize();
});
event('stage', () => fullscreen(!full));
event('hideVisuals', async () => {
  await native('hideVisuals', { hidden: !hidden });
  hidden = !hidden;
  await reset();
  if (!hidden && playback().playing) fullscreen(true);
});
event('pluginButton', async () => {
  if (loading || exporting) return;
  returnPanel = panel;
  show('plugins');
});
event('closePlugins', async () => {
  if (document.querySelector('#pluginList input:disabled')) return;
  await reset();
  show(returnPanel);
});
window.visualBack = () => {
  if (full) {
    fullscreen(false);
    return true;
  }
  if (exporting || loading || panel === 'library' || panel === 'listen') return false;
  if (panel === 'plugins') $('closePlugins').click();
  else host.back();
  return true;
};
window.openLatest = () => {
  if (!exporting && !loading) host.latest()?.catch((error) => status(error.message, true));
};
list()
  .then(async (result) => {
    hidden = !!result.hidden;
    host.setup(result.plugins || {});
    show('library');
    if (result.latest) await host.latest();
    else {
      const selected = result.songs.find((item: Song) => item.id === (playback().id || result.selected));
      if (selected) await select(selected);
    }
  })
  .catch((error) => status(error.message, true));
