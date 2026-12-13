# Pick a feature

Start in one row. [Android sources](app/src/main/java/dev/nofocus/folderplayer) use Java. The phone renders local TypeScript in a WebView. The [Windows app](desktop/windows/NoFocus.Desktop) uses C#.

| Change | Start here | Check |
| --- | --- | --- |
| Home animation and tap controls | [HomeVisualsController.java](app/src/main/java/dev/nofocus/folderplayer/HomeVisualsController.java), [HomeVisualizer.java](app/src/main/java/dev/nofocus/folderplayer/HomeVisualizer.java), [HomeSpectrum.java](app/src/main/java/dev/nofocus/folderplayer/HomeSpectrum.java), [live.ts](visualizer/live.ts) | `HomeVisualsTest`, then play a folder track, tap, hide and return from Android Home |
| Synced lyrics | [Parser](visualizer/plugins/synced-lyrics/parse.ts), [tests](visualizer/plugins/synced-lyrics/parse.test.cjs), [editor](visualizer/plugins/synced-lyrics/index.ts) | `npm test` in `visualizer` |
| Capture | [Capture plugin](visualizer/plugins/capture), `CaptureActivity`, `CaptureService` | `CaptureRuntimeTest` |
| Export | [Export settings, encoder and queue](visualizer/plugins/video-export), `VisualMusicExport`, `VisualMusicPc`, [PC server](desktop_export/server.cjs) | `VisualMusicRuntimeTest`, `VisualMusicPcTest` |
| Folder playback and transport | `MainActivity`, `PlayerService` | [Compact screen checks](scripts/check-phone-ui.ps1) |
| Streaming | `WifiStreamService`, `PhoneAudioService`, Windows `AudioEngine.cs`, `PhoneAudioReceiver.cs` | [Protocol and tests](docs/phone-audio.md) |
| Downloads | `SongDownloadActivity`, `SongDownloadService`, Windows `DownloadForm.cs` | `SongDownloadSpecTest` |

## Add a Studio plugin

The [DeepSeek Harness architecture](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) describes plugins that share a context and undo their registrations on unload. Here a small [host](visualizer/plugins/host.ts) gives each built-in feature a player interface, UI slots and a lifetime. Android retains ownership of audio, file access and background work. Code ships in the APK. There is no remote plugin loader.

Create `visualizer/plugins/<feature>/index.ts` and register the exported object in [plugins/index.ts](visualizer/plugins/index.ts). The host creates the **Studio → Plugins** switch and saves its setting using the stable ID. A minimal action looks like this.

```ts
import type { Plugin } from '../host';
import { status } from '../../bridge';

export const info: Plugin = {
  id: 'song-info',
  title: 'Song info',
  detail: 'Show the source audio format.',
  setup(scope) {
    scope.mount('songActions', '<button id="songInfo">Format</button>');
    scope.click('songInfo', () => status(scope.player.song?.codec ?? ''));
  },
};
```

- Mount static markup in `songActions`, `libraryActions`, `headerActions` or `panels`. Display user data with `textContent`. Give each control a unique ID.
- Use `scope.click` or attach listeners with `{ signal: scope.signal }`. Stop timers on abort and on backgrounding. [queue.ts](visualizer/plugins/video-export/queue.ts) shows both.
- Read `scope.player.song` at action time. Use `scope.player.segments()` for visible cues. The stored song retains the original lyrics even while disabled.
- A feature that also appears outside Studio must respect the same ID in Android. The folder view shares the lyrics parser and exposes only the current track's timing data to its local WebView.
- Test enable, disable, reload, and enable again. Check the player with all optional features off.

## Run the checks

From the repository root in PowerShell, use JDK 17+ and Android SDK 36. Node is needed only for changes to the visualizer. The browser checks use Microsoft Edge.

```powershell
npm ci --prefix visualizer
npm test --prefix visualizer
npm run build --prefix visualizer
npm run test:browser --prefix visualizer
.\gradlew.bat :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleDebugAndroidTest
```

Commit the generated files in `app/src/main/assets/visualizer` with their sources. Keep [vendor](visualizer/vendor) unchanged when editing the phone UI. Its hashes and the renderer version protect compatibility with the PC. See [visualizer verification](visualizer/README.md) for device commands.
