package dev.nofocus.folderplayer;

import android.Manifest;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityManager;
import android.widget.Button;

/** Owns the home overlay and its six-second control timeout. Only the host owns navigation. */
final class HomeVisualsController {
    private final MainActivity host;
    private final SharedPreferences prefs;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable returnToVisuals = () -> {
        controlsShown = false;
        update();
    };
    private HomeVisualizer live;
    private Button toggle;
    private boolean playing, musicMode, controlsShown;
    private boolean active;
    private boolean prompting;
    private static final int REQUEST_EFFECT = 76;

    HomeVisualsController(MainActivity host, SharedPreferences prefs) {
        this.host = host;
        this.prefs = prefs;
    }

    boolean showing() { return live != null; }

    void update(Button button, boolean resumed, boolean music, boolean playing) {
        toggle = button;
        active = resumed;
        musicMode = music;
        this.playing = playing;
        update();
    }

    void detach() {
        active = false;
        controlsShown = false;
        timer.removeCallbacks(returnToVisuals);
        closeLive();
        toggle = null;
    }

    void touch(int action) {
        if (!controlsShown) return;
        if (action == MotionEvent.ACTION_DOWN) timer.removeCallbacks(returnToVisuals);
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) scheduleVisuals();
    }

    private void update() {
        if (Build.VERSION.SDK_INT < 29 || toggle == null || prompting) return;
        if (!playing) controlsShown = false;
        boolean hidden = host.visualsHidden();
        toggle.setText(hidden ? "Show visuals" : "Hide visuals");
        boolean accessible = host.getSystemService(AccessibilityManager.class).isTouchExplorationEnabled();
        if (!active || hidden || !playing || controlsShown || accessible) {
            closeLive();
            return;
        }
        PlayerService.NowPlaying track = musicMode ? PlayerService.nowPlaying : null;
        if (live != null && live.matches(track)) return;
        if (track != null && !prefs.getBoolean("visual_audio_asked", false)
                && host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            prefs.edit().putBoolean("visual_audio_asked", true).apply();
            askVisualAudio();
            return;
        }
        closeLive();
        live = new HomeVisualizer(host, track, track != null ? track.name : "PC audio");
        host.registerBack();
    }

    void toggleVisuals() {
        boolean enable = host.visualsHidden();
        host.setVisualsHidden(!enable);
        controlsShown = false;
        if (enable && musicMode && host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            prefs.edit().putBoolean("visual_audio_asked", true).apply();
            askVisualAudio();
        } else update();
    }

    private void askVisualAudio() {
        prompting = true;
        new AlertDialog.Builder(host).setTitle("React to music?")
                .setMessage("Android requires audio permission to animate with the beat. NoFocus uses only its own playback. Lyrics work either way.")
                .setPositiveButton("Allow", (d, w) -> host.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_EFFECT))
                .setNegativeButton("Skip", null)
                .setOnDismissListener(d -> { prompting = false; update(); }).show();
    }

    void showControls() {
        controlsShown = true;
        closeLive();
        scheduleVisuals();
    }

    private void closeLive() {
        if (live == null) return;
        live.close();
        live = null;
        host.registerBack();
    }

    private void scheduleVisuals() {
        timer.removeCallbacks(returnToVisuals);
        if (controlsShown && !host.visualsHidden() && active) {
            timer.postDelayed(returnToVisuals, 6000);
        }
    }
}
