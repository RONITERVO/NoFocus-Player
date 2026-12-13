package dev.nofocus.folderplayer;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import android.view.*;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;
import org.json.JSONObject;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Full-bleed layer over the existing home controls. Its lifetime is strictly foreground-only. */
final class HomeVisualizer {
    private final MainActivity host;
    private final FrameLayout surface;
    private final PlayerService.NowPlaying track;
    private final HomeSpectrum spectrum;
    private final ExecutorService loader = Executors.newSingleThreadExecutor();
    private final long started = SystemClock.elapsedRealtime();
    private volatile boolean closed;
    private volatile String song;
    private static final String DEFAULT_THEME = "sketchbook";
    final WebView web;

    HomeVisualizer(MainActivity host, PlayerService.NowPlaying track, String name) {
        this.host = host;
        this.track = track;
        spectrum = new HomeSpectrum(track, host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
        surface = host.findViewById(android.R.id.content);
        web = VisualMusicPanel.localView(host, null);
        web.setContentDescription("Show player controls");
        web.setAlpha(0f);
        // A tap during font loading should also return to the controls.
        web.setOnTouchListener((view, event) -> {
            if (view.getAlpha() > 0) return false;
            if (event.getActionMasked() == MotionEvent.ACTION_UP) view.performClick();
            return true;
        });
        web.setOnClickListener(v -> host.showControls());
        web.addJavascriptInterface(new Live(), "Live");
        surface.addView(web, new FrameLayout.LayoutParams(-1, -1));
        immersive(host, true);
        loader.execute(() -> {
            JSONObject data = new JSONObject();
            try {
                data.put("title", name.replaceFirst("\\.[^.]+$", ""));
                data.put("duration", track == null ? 86400 : Math.max(1, track.duration / 1000.0));
                data.put("theme", host.getSharedPreferences("VisualMusicActivity", 0).getString("theme", DEFAULT_THEME));
                if (track != null && VisualMusicPanel.enabled(host, "synced-lyrics")) {
                    JSONObject song = new VisualMusicLibrary(host).matchingSong(track);
                    if (song != null) {
                        data.put("theme", song.getString("theme"));
                        data.put("segments", song.getJSONArray("segments"));
                    }
                    if (track.lyrics != null && (song == null || song.getJSONArray("segments").length() == 0)) {
                        try (InputStream input = host.getContentResolver().openInputStream(track.lyrics)) {
                            if (input != null) data.put("lyrics", VisualMusicLibrary.text(input));
                        }
                    }
                }
            } catch (Exception ignored) { /* Unreadable lyrics must never interrupt audio. */ }
            song = data.toString();
            host.runOnUiThread(() -> {
                if (!closed) web.evaluateJavascript("window.startLive?.()", null);
            });
        });
        web.loadUrl(VisualMusicPanel.ORIGIN + "/visualizer/live.html");
    }

    boolean matches(PlayerService.NowPlaying current) { return current == track; }

    private final class Live {
        @JavascriptInterface public void ready() {
            host.runOnUiThread(() -> { if (!closed) web.setAlpha(1f); });
        }
        @JavascriptInterface public String song() { return song; }
        @JavascriptInterface public String samples() { return closed ? "" : spectrum.read(); }
        @JavascriptInterface public double seconds() {
            if (closed) return 0;
            if (track == null) return (SystemClock.elapsedRealtime() - started) / 1000.0;
            try { return track.player.getCurrentPosition() / 1000.0; }
            catch (IllegalStateException stopped) { return 0; }
        }
        @JavascriptInterface public void controls() {
            host.runOnUiThread(() -> { if (!closed) host.showControls(); });
        }
    }

    void close() {
        closed = true;
        loader.shutdownNow();
        spectrum.close();
        surface.removeView(web);
        web.destroy();
        immersive(host, false);
    }

    static void immersive(MainActivity host, boolean full) {
        Window window = host.getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller == null) return;
            if (full) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            } else controller.show(WindowInsets.Type.systemBars());
        } else if (Build.VERSION.SDK_INT >= 26) {
            window.getDecorView().setSystemUiVisibility(full
                    ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
    }
}
