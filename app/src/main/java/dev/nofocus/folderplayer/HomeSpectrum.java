package dev.nofocus.folderplayer;

import android.media.audiofx.Visualizer;
import android.util.Base64;

/** A single visible listener, scoped to this app's output. No audio capture in the background. */
final class HomeSpectrum implements AutoCloseable {
    private static volatile HomeSpectrum receiver;
    private final byte[] waveform = new byte[1024];
    private int cursor;
    private Visualizer effect;

    HomeSpectrum(PlayerService.NowPlaying track, boolean audioPermission) {
        java.util.Arrays.fill(waveform, (byte) 128);
        if (track == null) {
            receiver = this;
        } else if (audioPermission) {
            try {
                int session = track.player.getAudioSessionId();
                if (session <= 0) return; // Never attach to device-wide output.
                effect = new Visualizer(session);
                effect.setCaptureSize(waveform.length);
                effect.setEnabled(true);
            } catch (RuntimeException unavailable) { close(); }
        }
    }

    static void accept(byte[] pcm, int length) {
        HomeSpectrum active = receiver;
        if (active != null) active.append(pcm, length);
    }

    private synchronized void append(byte[] pcm, int length) {
        // Wi-Fi PCM is signed little-endian 16-bit stereo. The FFT expects unsigned mono.
        for (int i = 0; i + 3 < length; i += 4) {
            waveform[cursor] = (byte) (128 + (pcm[i + 1] + pcm[i + 3]) / 2);
            cursor = (cursor + 1) % waveform.length;
        }
    }

    synchronized String read() {
        if (effect != null) {
            try {
                if (effect.getWaveForm(waveform) != Visualizer.SUCCESS) return "";
            } catch (RuntimeException unavailable) { return ""; }
        } else if (receiver != this) return "";
        byte[] ordered = new byte[waveform.length];
        System.arraycopy(waveform, cursor, ordered, 0, waveform.length - cursor);
        System.arraycopy(waveform, 0, ordered, waveform.length - cursor, cursor);
        return Base64.encodeToString(ordered, Base64.NO_WRAP);
    }

    @Override public synchronized void close() {
        if (receiver == this) receiver = null;
        if (effect != null) {
            effect.release();
            effect = null;
        }
    }
}
