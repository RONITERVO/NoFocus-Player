import { $, native, status, type Song } from '../bridge';
import type { Segment } from '../vendor/src/types';

export interface Player {
  readonly song?: Song;
  readonly samples?: Float32Array;
  readonly panel: string;
  readonly visible: boolean;
  show(panel: string): void;
  list(): Promise<void>;
  reset(): Promise<void>;
  importSong(action: string): Promise<void>;
  save(fields: Partial<Song>): Promise<void>;
  busy(active: boolean): void;
  segments(): Segment[];
}

type Slot = 'libraryActions' | 'songActions' | 'headerActions' | 'panels';
type Preview = { width: number; height: number; fps: number };
export interface Plugin {
  id: string;
  title: string;
  detail: string;
  setup(scope: Scope): void;
}

/** All mounted controls, subscriptions and timers belong to one activation. */
export class Scope {
  private lifecycle = new AbortController();
  readonly signal = this.lifecycle.signal;
  onSong?: (song: Song) => void;
  onLatest?: () => Promise<void>;
  onBack?: () => void;
  cues?: (song: Song) => Segment[];
  preview?: () => Preview;

  constructor(readonly player: Player) {}
  mount(slot: Slot, html: string) {
    const template = document.createElement('template');
    template.innerHTML = html; // Only bundled templates. User strings always go through textContent.
    const nodes = [...template.content.children];
    $(slot).append(template.content);
    this.signal.addEventListener('abort', () => nodes.forEach((node) => node.remove()));
  }
  click(id: string, task: () => void | Promise<void>) {
    $(id).addEventListener(
      'click',
      () =>
        Promise.resolve()
          .then(task)
          .catch((error) => {
            if (!this.signal.aborted) status(error.message, true);
          }),
      { signal: this.signal },
    );
  }
  dispose() {
    this.lifecycle.abort();
  }
}

export class PluginHost {
  private active = new Map<string, Scope>();
  constructor(
    private player: Player,
    private plugins: Plugin[],
  ) {
    if (new Set(plugins.map((p) => p.id)).size !== plugins.length) throw new Error('Duplicate plugin ID');
  }
  setup(settings: Record<string, boolean>) {
    for (const plugin of this.plugins) {
      const row = document.createElement('label');
      const title = document.createElement('strong');
      const detail = document.createElement('small');
      const toggle = document.createElement('input');
      row.className = 'plugin';
      title.textContent = plugin.title;
      detail.textContent = plugin.detail;
      toggle.type = 'checkbox';
      toggle.id = 'plugin-' + plugin.id;
      toggle.checked = settings[plugin.id] !== false;
      row.append(title, detail, toggle);
      $('pluginList').append(row);
      if (toggle.checked) this.enable(plugin);
      toggle.onchange = async () => {
        toggle.disabled = true;
        try {
          const enabled = toggle.checked;
          await native('setPlugin', { id: plugin.id, enabled });
          if (enabled) this.enable(plugin);
          else {
            this.active.get(plugin.id)?.dispose();
            this.active.delete(plugin.id);
          }
        } catch (error) {
          toggle.checked = this.active.has(plugin.id);
          status((error as Error).message, true);
        } finally {
          toggle.disabled = false;
        }
      };
    }
  }
  private enable(plugin: Plugin) {
    const scope = new Scope(this.player);
    try {
      plugin.setup(scope);
      if (this.player.song) scope.onSong?.(this.player.song);
      this.active.set(plugin.id, scope);
    } catch (error) {
      scope.dispose();
      throw error;
    }
  }
  selected(song: Song) {
    for (const scope of this.active.values()) scope.onSong?.(song);
  }
  latest() {
    for (const scope of this.active.values()) if (scope.onLatest) return scope.onLatest();
  }
  back() {
    for (const scope of this.active.values()) scope.onBack?.();
  }
  segments(song?: Song) {
    if (song) for (const scope of this.active.values()) if (scope.cues) return scope.cues(song);
    return [];
  }
  preview(): Preview {
    for (const scope of this.active.values()) if (scope.preview) return scope.preview();
    const profile = this.player.song?.profile;
    return { width: profile?.width || 720, height: profile?.height || 1280, fps: profile?.fps || 30 };
  }
}
