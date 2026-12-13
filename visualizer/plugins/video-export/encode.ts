import { createVideoRenderer } from '../../vendor/src/lib/video/VideoRenderer';
import { OfflineSpectrum } from '../../vendor/src/lib/video/OfflineSpectrum';
import { $, clock, native, sleep, status, value, type Song } from '../../bridge';

function binaryFrame(packet: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const bridge = window.NativeFrames!;
    const timeout = setTimeout(() => {
      bridge.onmessage = null;
      reject(new Error('Frame transfer timed out.'));
    }, 60000);
    bridge.onmessage = (event) => {
      clearTimeout(timeout);
      bridge.onmessage = null;
      event.data ? reject(new Error(event.data)) : resolve();
    };
    try {
      bridge.postMessage(packet.buffer as ArrayBuffer);
    } catch (error) {
      clearTimeout(timeout);
      bridge.onmessage = null;
      reject(error);
    }
  });
}

export async function encode(
  song: Song,
  samples: Float32Array,
  settings: { width: number; height: number; fps: number },
  options: object,
  cancelled: () => boolean,
) {
  const progress = $('progress') as HTMLProgressElement;
  const analysis = new OfflineSpectrum([samples], 44100);
  const output = await createVideoRenderer({
    ...settings,
    theme: song.theme,
    title: song.title,
    segments: song.segments,
    duration: song.duration,
  });
  try {
    const job = await native('beginExport', { ...options, raw: !!window.NativeFrames });
    const began = performance.now();
    let drawMs = 0,
      readMs = 0,
      sendMs = 0,
      lastProgress = 0;
    const packet = job.raw ? new Uint8Array(settings.width * settings.height * 4 + 40) : undefined;
    if (packet) packet.set(new TextEncoder().encode(job.id), 0);
    for (let index = 0; index < job.total; index++) {
      if (cancelled()) throw new Error('Export cancelled.');
      const drawing = performance.now();
      output.draw(index / settings.fps, analysis);
      drawMs += performance.now() - drawing;
      const reading = performance.now();
      let png = '';
      if (packet) {
        new DataView(packet.buffer).setUint32(36, index, true);
        packet.set(output.pixels(), 40);
      } else png = output.canvas.toDataURL('image/png').split(',')[1];
      readMs += performance.now() - reading;
      const sending = performance.now();
      if (packet) await binaryFrame(packet);
      else {
        const error = window.Native.frame(job.id, index, png);
        if (error) throw new Error(error);
      }
      sendMs += performance.now() - sending;
      if (performance.now() - lastProgress > 200 || index + 1 === job.total) {
        progress.value = (index + 1) / job.total;
        const elapsed = (performance.now() - began) / 1000,
          remaining = (elapsed / (index + 1)) * (job.total - index - 1);
        $('exportProgress').textContent =
          `${job.encoder} · ${Math.floor(progress.value * 100)}% · ${clock(elapsed)} elapsed · about ${clock(remaining)} left`;
        lastProgress = performance.now();
        await sleep();
      }
    }
    $('exportProgress').textContent = 'Saving video…';
    const result = await native('finishExport', { id: job.id });
    $('exportProgress').textContent =
      `Saved ${result.extension.toUpperCase()} in Download/NoFocus. ${job.encoder} · ${clock(result.elapsedMs / 1000)}.`;
    $('exportStatsText').textContent =
      `Per frame: draw ${Math.round(drawMs / job.total)} ms · read pixels ${Math.round(readMs / job.total)} ms · transfer/encoder wait ${Math.round(sendMs / job.total)} ms. ` +
      (drawMs > sendMs
        ? 'Drawing takes most of the time. A smaller canvas or paired PC can help.'
        : 'Encoding and transfer take most of the time. Try hardware H.264 or a paired PC.');
    $('exportStats').hidden = false;
    status(
      'Video exported. Your original audio was ' +
        (value('audioQuality').value === 'preserve'
          ? 'preserved without re-encoding.'
          : 'encoded as AAC 320 kbps.'),
    );
  } finally {
    output.destroy();
  }
}
