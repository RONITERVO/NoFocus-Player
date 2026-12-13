package dev.nofocus.folderplayer;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import androidx.webkit.*;
import org.json.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;

/** Local-only WebView. No remote documents or picked files ever execute JavaScript. */
final class VisualMusicPanel {
    // Preserve selections and exports from the standalone VisualMusicActivity.
    private static final String PREFS = "VisualMusicActivity";
    private final MainActivity host;
    private final SharedPreferences preferences;
    private boolean openLatest;
    static boolean enabled(Context context, String plugin) {
        return context.getSharedPreferences(PREFS, 0).getBoolean("plugin." + plugin, true);
    }
    static final String ORIGIN = "https://appassets.androidplatform.net";
    final WebView web;
    private VisualMusicLibrary library;
    private VisualMusicPc pc;
    private volatile boolean pcTransfer;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile DownloadRuntime importer;
    private volatile VisualMusicExport export;
    private volatile boolean destroyed;
    private String pickerRequest;
    private boolean pickerMedia;
    private String lastExportUri = "", lastExtension = "";
    private boolean visualActive;
    private volatile boolean visible;
    void visible(boolean active) {
        visible = active;
        if (active) web.onResume();
        script("window.setVisible?.(" + active + ")");
        if (!active) {
            web.onPause();
            visualActive = false;
            host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }
    private boolean binaryFrames;
    private int cancelGeneration;
    private final ExecutorService frameWorker = Executors.newSingleThreadExecutor();
    private final java.util.concurrent.atomic.AtomicBoolean framePending = new java.util.concurrent.atomic.AtomicBoolean();

    @android.annotation.SuppressLint("RequiresFeature") // binaryFrames checks both WebView capabilities before registration.
    VisualMusicPanel(MainActivity host, boolean openLatest) {
        this.host = host;
        this.openLatest = openLatest;
        preferences = host.getSharedPreferences(PREFS, 0);
        library = new VisualMusicLibrary(host);
        pc = new VisualMusicPc(library);
        web = localView(host, library);
        web.addJavascriptInterface(new Bridge(), "Native");
        binaryFrames = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER);
        if (binaryFrames) WebViewCompat.addWebMessageListener(web, "NativeFrames", Collections.singleton(ORIGIN), (view, msg, origin, mainFrame, reply) -> {
            if (!mainFrame || !ORIGIN.equals(origin.toString()) || msg.getType() != WebMessageCompat.TYPE_ARRAY_BUFFER) return;
            byte[] packet = msg.getArrayBuffer();
            VisualMusicExport job = export;
            if (job == null || packet.length != job.width * job.height * 4 + 40 || !framePending.compareAndSet(false, true)) {
                reply.postMessage("Invalid or concurrent frame."); return;
            }
            frameWorker.execute(() -> {
                String result = "";
                try {
                    String id = new String(packet, 0, 36, java.nio.charset.StandardCharsets.US_ASCII);
                    int index = java.nio.ByteBuffer.wrap(packet, 36, 4).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt();
                    if (export != job || !job.id.equals(id)) throw new IOException("Export cancelled.");
                    job.frameBytes(index, Arrays.copyOfRange(packet, 40, packet.length));
                } catch (Throwable error) { result = message(error); }
                finally { framePending.set(false); }
                String response = result;
                host.runOnUiThread(() -> { if (!destroyed) reply.postMessage(response); });
            });
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(host).setMessage(message).setPositiveButton("Remove", (d, w) -> result.confirm())
                        .setNegativeButton("Cancel", (d, w) -> result.cancel()).setOnCancelListener(d -> result.cancel()).show(); return true;
            }
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                android.util.Log.d("VisualMusicWeb", message.message() + " @" + message.lineNumber()); return true;
            }
        });
        web.loadUrl(ORIGIN + "/visualizer/index.html");
    }
    static WebView localView(Activity host, VisualMusicLibrary library) {
        WebView web = new WebView(host); web.setBackgroundColor(Color.rgb(13, 23, 27));
        WebSettings settings = web.getSettings(); settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true); settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false); settings.setSupportMultipleWindows(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    Uri uri = request.getUrl();
                    if (!"https".equals(uri.getScheme()) || !"appassets.androidplatform.net".equals(uri.getHost()) || !"GET".equals(request.getMethod())) return blocked();
                    String path = uri.getPath();
                    if (library != null && path != null && path.matches("/analysis/[a-f0-9-]{36}"))
                        return response("application/octet-stream", new FileInputStream(new File(library.song(uri.getLastPathSegment()), "analysis.f32")));
                    if (path == null || !path.startsWith("/visualizer/") || path.contains("..") || !path.matches("/[a-zA-Z0-9_./-]+")) return blocked();
                    String mime = path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".ttf") ? "font/ttf" : path.endsWith(".html") ? "text/html" : "text/plain";
                    return response(mime, host.getAssets().open(path.substring(1)));
                } catch (Exception error) { return blocked(); }
            }
        });
        return web;
    }
    private static WebResourceResponse response(String mime, InputStream input) {
        return new WebResourceResponse(mime, "UTF-8", 200, "OK", Collections.singletonMap("Cache-Control", "no-store"), input);
    }
    private static WebResourceResponse blocked() { return new WebResourceResponse("text/plain", "UTF-8", 404, "Not found", Collections.emptyMap(), new ByteArrayInputStream(new byte[0])); }
    private void script(String js) { host.runOnUiThread(() -> { if (!destroyed) web.evaluateJavascript(js, null); }); }
    private void reply(String id, Object data, Throwable error) {
        script("window.nativeReply(" + JSONObject.quote(id) + "," + (data == null ? "null" : data.toString()) + "," + (error == null ? "null" : JSONObject.quote(message(error))) + ")");
    }
    private static String message(Throwable error) {
        while (error.getCause() != null) error = error.getCause();
        return error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
    }
    private void progress(String text) { script("window.nativeProgress(" + JSONObject.quote(text) + ")"); }
    private void busy() {
        VisualMusicWorkService.cancel = this::cancel;
        host.runOnUiThread(() -> {
            if (destroyed) return;
            host.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            Intent intent = new Intent(host, VisualMusicWorkService.class);
            if (Build.VERSION.SDK_INT >= 26) host.startForegroundService(intent); else host.startService(intent);
        });
    }
    private void idle() {
        VisualMusicWorkService.cancel = null;
        host.runOnUiThread(() -> { if (!visualActive) host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); host.stopService(new Intent(host, VisualMusicWorkService.class)); });
    }
    private void cancel() {
        synchronized (this) { cancelGeneration++; if (pc != null) pc.cancelIo(); }
        DownloadRuntime importing = importer; if (importing != null) importing.cancel();
        VisualMusicExport job = export; export = null;
        if (job != null) { job.cancel(); worker.execute(job::close); }
        script("window.nativeCancelled()"); idle();
    }
    final class Bridge {
        @JavascriptInterface public boolean visible() { return visible && !destroyed; }
        @JavascriptInterface public void fullscreen(boolean full) {
            host.runOnUiThread(() -> { if (!destroyed) host.studioFullscreen(full && visible); });
        }
        @JavascriptInterface public void visualActive(boolean active) {
            host.runOnUiThread(() -> {
                if (destroyed) return;
                if (!visible && active) return;
                visualActive = active;
                if (active || export != null || importer != null || pcTransfer) host.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
        @JavascriptInterface public void send(String id, String action, String json) {
            if (destroyed || id.length() > 80) return;
            if (json.length() > 2 * 1024 * 1024) { reply(id, null, new IOException("Song data is too large. Import one song with less than 2 MB of timing data.")); return; }
            if ("cancel".equals(action)) { cancel(); reply(id, "true", null); return; }
            final int generation;
            synchronized (VisualMusicPanel.this) { generation = cancelGeneration; }
            worker.execute(() -> {
                try {
                    synchronized (VisualMusicPanel.this) {
                        if (generation != cancelGeneration) throw new IOException("Operation cancelled.");
                        if (action.startsWith("pc")) pc.startOperation();
                    }
                    Object result = handle(id, action, new JSONObject(json)); if (result != null) reply(id, result, null);
                }
                catch (Throwable error) { reply(id, null, error); }
            });
        }
        @JavascriptInterface public String state() {
            try { return new JSONObject().put("id", VisualMusicPlayback.songId).put("playing", VisualMusicPlayback.playing)
                    .put("seconds", VisualMusicPlayback.position()).put("error", VisualMusicPlayback.error).toString(); }
            catch (JSONException error) { return "{}"; }
        }
        @JavascriptInterface public String frame(String id, int index, String base64) {
            try {
                VisualMusicExport job = export;
                if (job == null || !job.id.equals(id)) throw new IOException("Export cancelled.");
                job.frame(index, base64); return "";
            } catch (Throwable error) { return message(error); }
        }
    }
    private JSONObject pluginSettings() throws JSONException {
        JSONObject settings = new JSONObject();
        for (String key : preferences.getAll().keySet()) {
            if (key.startsWith("plugin.")) settings.put(key.substring(7), preferences.getBoolean(key, true));
        }
        return settings;
    }
    private Object handle(String request, String action, JSONObject data) throws Exception {
        if (Build.VERSION.SDK_INT < 29) throw new IOException("Visual music needs Android 10 or newer.");
        switch (action) {
            case "list": return new JSONObject().put("songs", library.list()).put("selected", preferences.getString("selected", ""))
                    .put("plugins", pluginSettings())
                    .put("hidden", host.visualsHidden())
                    .put("volume", host.getSharedPreferences(PlayerService.PREFS, 0).getFloat(PlayerService.PREF_VOLUME, 1))
                    .put("latest", openLatest);
            case "hideVisuals":
                host.setVisualsHidden(data.getBoolean("hidden"));
                return "true";
            case "setPlugin":
                String plugin = data.getString("id");
                if (!plugin.matches("[a-z][a-z0-9-]{0,63}")) throw new IOException("Invalid plugin ID.");
                preferences.edit().putBoolean("plugin." + plugin, data.getBoolean("enabled")).apply();
                return "true";
            case "volume":
                float volume = (float)Math.max(0, Math.min(1, data.getDouble("value")));
                host.getSharedPreferences(PlayerService.PREFS, 0).edit().putFloat(PlayerService.PREF_VOLUME, volume).apply();
                VisualMusicPlayback.volume(volume); return "true";
            case "select": preferences.edit().putString("selected", data.getString("id")).apply(); return library.read(data.getString("id"));
            case "pickMedia": case "pickLyrics":
                if (pickerRequest != null) throw new IOException("Finish the open file picker first.");
                pickerRequest = request; pickerMedia = action.equals("pickMedia");
                // Providers often use a generic or vendor MIME type for LRC and subtitles.
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                if (pickerMedia) picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"audio/*", "video/*", "application/octet-stream"});
                host.runOnUiThread(() -> host.startActivityForResult(picker, 75));
                return null;
            case "latest":
                String latest = host.getSharedPreferences(CaptureService.PREFS, 0).getString("master", "");
                if (latest.isEmpty()) throw new IOException("Capture a song first, or choose Import audio / video.");
                openLatest = false;
                if (latest.equals(preferences.getString("latestUri", ""))) {
                    try { return library.read(preferences.getString("latestId", "")); } catch (Exception ignored) { }
                }
                JSONObject imported = importUri(Uri.parse(latest));
                preferences.edit().putString("latestUri", latest).putString("latestId", imported.getString("id")).apply(); return imported;
            case "save":
                JSONObject song = library.read(data.getString("id"));
                for (String key : new String[]{"title", "theme", "segments", "lyrics", "guide"}) if (data.has(key)) song.put(key, data.get(key));
                library.save(song);
                if (data.has("theme")) preferences.edit().putString("theme", song.getString("theme")).apply();
                return song;
            case "delete":
                String deleted = data.getString("id");
                if (pc.usesSong(deleted)) throw new IOException("Finish or remove this song's PC export before removing it from the library.");
                if (deleted.equals(VisualMusicPlayback.songId)) host.runOnUiThread(() -> host.stopService(new Intent(host, VisualMusicPlayback.class)));
                DownloadRuntime.removeTree(library.song(deleted)); return "true";
            case "load": case "play": case "pause": case "seek":
                Intent player = new Intent(host, VisualMusicPlayback.class).setAction(action).putExtra("id", data.optString("id"))
                        .putExtra("seconds", data.optDouble("seconds", 0));
                host.runOnUiThread(() -> { if (Build.VERSION.SDK_INT >= 26 && (action.equals("play") || action.equals("load"))) host.startForegroundService(player); else if (action.equals("play") || action.equals("load") || VisualMusicPlayback.instance != null) host.startService(player); });
                return "true";
            case "beginExport":
                if (export != null || importer != null || pcTransfer) throw new IOException("Finish or cancel the current operation first.");
                JSONObject selected = library.read(data.getString("id"));
                selected.put("profile", data); library.save(selected);
                data.put("raw", binaryFrames && data.optBoolean("raw"));
                if (!data.optBoolean("raw") && "hardware".equals(data.optString("encoder")) && !"lossless".equals(data.optString("mode")))
                    throw new IOException("Hardware export needs an updated Android System WebView. Choose Automatic for compatibility.");
                VisualMusicExport job = new VisualMusicExport(library, selected, data); export = job; busy();
                try {
                    String encoder = job.ready.get(45, TimeUnit.SECONDS);
                    return new JSONObject().put("id", job.id).put("total", job.total).put("extension", job.extension).put("raw", job.raw).put("encoder", encoder);
                } catch (Exception error) { job.close(); export = null; idle(); throw error; }
            case "finishExport":
                VisualMusicExport finishing = export;
                if (finishing == null || !finishing.id.equals(data.getString("id"))) throw new IOException("Export cancelled.");
                try {
                    JSONObject result = finishing.finish(); lastExportUri = result.getString("uri"); lastExtension = result.getString("extension");
                    preferences.edit().putString("lastExport", lastExportUri).putString("lastExtension", lastExtension).apply(); return result;
                } finally { finishing.close(); export = null; idle(); }
            case "pcSettings": return pc.settings();
            case "pcPair": return pc.pair(data.getString("code"));
            case "pcForget": pc.forget(); return pc.settings();
            case "pcTarget": pc.target(data.getString("target")); return "true";
            case "pcAvailable": return pc.available();
            case "pcStatus": return pc.status(data.optString("jobId"));
            case "pcQueue": return pc.queue();
            case "pcPause": return pc.pause(data.getString("jobId"));
            case "pcRemove": pc.remove(data.optString("jobId")); return "true";
            case "pcBegin": case "pcResume": case "pcDownload":
                if (export != null || importer != null || pcTransfer) throw new IOException("Finish or cancel the current operation first.");
                pcTransfer = true; busy();
                try {
                    if (action.equals("pcResume")) return pc.resume(data.optString("jobId"), this::progress);
                    if (action.equals("pcDownload")) {
                        JSONObject result = pc.download(data.optString("jobId"), this::progress);
                        preferences.edit().putString("lastExport", result.getString("uri")).putString("lastExtension", result.getString("extension")).apply();
                        return result;
                    }
                    JSONObject pcSong = library.read(data.getString("id"));
                    pcSong.put("profile", data); library.save(pcSong);
                    // Project cues only into the new job snapshot, never the saved song or old jobs.
                    if (!data.optBoolean("includeLyrics", true)) pcSong.put("segments", new JSONArray());
                    return pc.begin(pcSong, data, this::progress);
                } finally { pcTransfer = false; idle(); }
            case "shareExport":
                String value = preferences.getString("lastExport", "");
                if (value.isEmpty()) throw new IOException("Export a video first.");
                share(Uri.parse(value), "mp4".equals(preferences.getString("lastExtension", "")) ? "video/mp4" : "video/x-matroska"); return "true";
            case "shareGemini":
                String video = host.getSharedPreferences(CaptureService.PREFS, 0).getString("gemini", "");
                if (video.isEmpty()) throw new IOException("Capture a lyrics video first."); share(Uri.parse(video), "video/mp4"); return "true";
            case "prompt":
                String prompt;
                try (InputStream in = host.getAssets().open("visualizer/gemini-prompt.txt")) { prompt = VisualMusicLibrary.text(in); }
                final String copy = prompt;
                host.runOnUiThread(() -> host.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Gemini lyrics prompt", copy))); return "true";
            case "capture": host.runOnUiThread(() -> host.startActivity(new Intent(host, CaptureActivity.class))); return "true";
            default: throw new IOException("Unknown command.");
        }
    }
    private JSONObject importUri(Uri uri) throws Exception {
        if (importer != null || export != null || pcTransfer) throw new IOException("Finish the current operation first.");
        DownloadRuntime runtime = new DownloadRuntime(host); importer = runtime; busy();
        try { return library.importMedia(uri, runtime, this::progress); }
        finally { importer = null; idle(); }
    }
    private void share(Uri uri, String mime) {
        host.runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.setClipData(ClipData.newRawUri("Visual music", uri)); host.startActivity(Intent.createChooser(intent, "Share video"));
        });
    }
    void onActivityResult(int request, int result, Intent data) {
        if (request != 75 || pickerRequest == null) return;
        String id = pickerRequest; pickerRequest = null; boolean media = pickerMedia;
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) { reply(id, null, new IOException("File selection cancelled.")); return; }
        Uri uri = data.getData();
        worker.execute(() -> {
            try {
                if (media) reply(id, importUri(uri), null);
                else try (InputStream in = host.getContentResolver().openInputStream(uri)) {
                    if (in == null) throw new IOException("Cannot open lyrics.");
                    reply(id, new JSONObject().put("text", VisualMusicLibrary.text(in)), null);
                }
            } catch (Throwable error) { reply(id, null, error); }
        });
    }
    void requestLatest() {
        openLatest = true;
        script("window.openLatest?.()");
    }
    void requestLeave(Runnable leave) {
        if (export != null || importer != null || pcTransfer) {
            new AlertDialog.Builder(host).setMessage("Cancel the current operation and leave? PC jobs can be resumed from Export.")
                    .setNegativeButton("Stay", null).setPositiveButton("Cancel and leave", (d, w) -> leave.run()).show();
        } else leave.run();
    }
    void back(Runnable leave) {
        web.evaluateJavascript("window.visualBack?.() === true", handled -> {
            if (!destroyed && !"true".equals(handled)) requestLeave(leave);
        });
    }
    void onStop() {
        if (export != null) { cancel(); progress("Phone export cancelled. Keep this screen open during export."); }
        if (pcTransfer) { cancel(); progress("PC transfer paused. Return to Export to resume."); }
    }
    void destroy() {
        destroyed = true;
        visualActive = false;
        cancel();
        if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
        web.removeJavascriptInterface("Native");
        web.destroy();
        worker.shutdown();
        frameWorker.shutdown();
    }
}
