package dev.nofocus.folderplayer;

import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** Loopback through the real PC receiver. Only run on an idle test device. */
final class HomeVisualsTest {
    static void run(Instrumentation test) throws Exception {
        Context context = test.getTargetContext();
        SharedPreferences prefs = context.getSharedPreferences(PlayerService.PREFS, 0);
        boolean studio = prefs.getBoolean("ui_visuals", false);
        boolean music = prefs.getBoolean("ui_music_mode", false);
        boolean hidden = prefs.getBoolean("hide_visuals", false);
        prefs.edit().putBoolean("ui_visuals", false).putBoolean("ui_music_mode", false)
                .putBoolean("hide_visuals", false).commit();
        MainActivity home = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try (DatagramSocket sender = new DatagramSocket()) {
            byte[] key = WifiAudioProtocol.keyFromPairingCode(prefs.getString(WifiStreamService.PREF_PAIRING_CODE, ""));
            long session = new java.security.SecureRandom().nextLong();
            byte[] hello = WifiAudioProtocol.createHello(key, session, "Home test");
            InetAddress local = InetAddress.getByName("127.0.0.1");
            context.startForegroundService(new Intent(context, WifiStreamService.class).setAction(WifiStreamService.ACTION_START));
            sender.setSoTimeout(200);
            DatagramPacket ack = new DatagramPacket(new byte[64], 64);
            for (int attempt = 0; attempt < 20; attempt++) {
                sender.send(new DatagramPacket(hello, hello.length, local, WifiAudioProtocol.PORT));
                try { sender.receive(ack); break; } catch (java.net.SocketTimeoutException waiting) { }
            }
            if (!WifiAudioProtocol.isAcknowledgement(ack.getData(), ack.getLength(), key, session))
                throw new AssertionError("PC receiver did not start");
            ByteBuffer pcm = ByteBuffer.allocate(WifiAudioProtocol.PCM_BYTES).order(ByteOrder.LITTLE_ENDIAN);
            for (int i = 0; i < WifiAudioProtocol.FRAMES_PER_PACKET; i++) {
                short sample = (short)(12000 * Math.sin(i * Math.PI / 24));
                pcm.putShort(sample).putShort(sample);
            }
            boolean ready = false;
            for (int n = 0; n < 1800; ++n) {
                byte[] audio = WifiAudioProtocol.encryptAudio(key, session, n, pcm.array());
                sender.send(new DatagramPacket(audio, audio.length, local, WifiAudioProtocol.PORT));
                Thread.sleep(5);
                if (n % 30 != 29) continue;
                CompletableFuture<Boolean> seen = new CompletableFuture<>();
                test.runOnMainSync(() -> {
                    WebView web = canvas(home);
                    if (web == null || web.getAlpha() == 0) seen.complete(false);
                    else web.evaluateJavascript("!!document.querySelector('canvas') && new Set(atob(Live.samples())).size > 4",
                            value -> seen.complete("true".equals(value)));
                });
                if (seen.get(3, TimeUnit.SECONDS)) { ready = true; break; }
            }
            if (!ready) throw new AssertionError("Missing live canvas or silent PCM");
            test.runOnMainSync(() -> canvas(home).evaluateJavascript("document.querySelector('button').click()", null));
            awaitClosed(test, home);
            // After the timeout, control auto-hide must not bring a stale PC session back.
            long deadline = SystemClock.uptimeMillis() + 6000;
            while (WifiStreamService.currentState().getBooleanExtra(WifiStreamService.EXTRA_CONNECTED, false)) {
                if (SystemClock.uptimeMillis() > deadline) throw new AssertionError("Stream did not time out");
                Thread.sleep(100);
            }
            awaitClosed(test, home);
        } finally {
            context.stopService(new Intent(context, WifiStreamService.class));
            test.runOnMainSync(home::finish);
            prefs.edit().putBoolean("ui_visuals", studio).putBoolean("ui_music_mode", music)
                    .putBoolean("hide_visuals", hidden).commit();
        }
    }

    private static WebView canvas(MainActivity home) {
        ViewGroup parent = home.findViewById(android.R.id.content);
        View top = parent.getChildAt(parent.getChildCount() - 1);
        return top instanceof WebView ? (WebView)top : null;
    }

    private static void awaitClosed(Instrumentation test, MainActivity home) throws Exception {
        for (int n = 0; n < 40; ++n) {
            boolean[] closed = {false};
            test.runOnMainSync(() -> closed[0] = canvas(home) == null);
            if (closed[0]) return;
            Thread.sleep(50);
        }
        throw new AssertionError("Live canvas still present");
    }
}
