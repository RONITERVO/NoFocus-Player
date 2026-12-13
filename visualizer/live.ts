import { createVideoRenderer, type VideoRenderOptions } from './vendor/src/lib/video/VideoRenderer';
import { OfflineSpectrum } from './vendor/src/lib/video/OfflineSpectrum';
import { parseLyrics } from './plugins/synced-lyrics/parse';

declare global {
  interface Window {
    Live: { ready(): void; song(): string | null; seconds(): number; samples(): string; controls(): void };
    startLive(): void;
  }
}

const surface = document.querySelector('button')!;
surface.onclick = () => window.Live.controls();
const pcm = new Float32Array(1024);
class LiveSpectrum extends OfflineSpectrum {
  at() {
    const data = atob(window.Live.samples());
    for (let i = 0; i < data.length; ++i) pcm[i] = (data.charCodeAt(i) - 128) / 128;
    super.at(1024 / 44100);
  }
}
const spectrum = new LiveSpectrum([pcm], 44100);
let generation = 0;
let renderer: Awaited<ReturnType<typeof createVideoRenderer>> | undefined;
let timer = 0;
function stop() {
  generation++;
  clearTimeout(timer);
  renderer?.destroy();
  renderer = undefined;
}
async function start() {
  const song = window.Live.song();
  if (!song || document.hidden) return;
  stop();
  const version = generation;
  const data: VideoRenderOptions & { lyrics?: string } = JSON.parse(song);
  data.segments ??= [];
  try {
    if (data.lyrics) data.segments = parseLyrics(data.lyrics, data.duration, data.title).segments;
  } catch {
    /* An invalid sidecar leaves the instrumental view available. */
  }
  const scale = Math.min(devicePixelRatio, 1080 / Math.max(innerWidth, innerHeight));
  const output = await createVideoRenderer({
    ...data,
    width: Math.round(innerWidth * scale),
    height: Math.round(innerHeight * scale),
    fps: 24,
  });
  if (version !== generation) return output.destroy();
  renderer = output;
  surface.replaceChildren(output.canvas);
  function frame() {
    if (document.hidden || version !== generation) return;
    const began = performance.now();
    output.draw(window.Live.seconds(), spectrum);
    timer = window.setTimeout(frame, Math.max(4, 1000 / 24 - (performance.now() - began)));
  }
  frame();
  window.Live.ready();
}
window.startLive = () => start().catch(() => window.Live.controls());
window.onresize = window.startLive;
document.onvisibilitychange = () => (document.hidden ? stop() : window.startLive());
window.startLive();
