import type { MusicLyricTheme, Segment } from './vendor/src/types';
declare global {
  interface Window {
    visualBack(): boolean;
    setVisible(visible: boolean): void;
    openLatest(): void;
    NativeFrames?: {
      postMessage(data: ArrayBuffer): void;
      onmessage: ((event: MessageEvent<string>) => void) | null;
    };
    Native: {
      fullscreen(full: boolean): void;
      visible(): boolean;
      send(id: string, action: string, json: string): void;
      state(): string;
      frame(id: string, index: number, base64: string): string;
      visualActive(active: boolean): void;
    };
    nativeReply: (id: string, result: any, error?: string) => void;
    nativeProgress: (text: string) => void;
    nativeCancelled: () => void;
  }
}
export interface Song {
  id: string;
  title: string;
  duration: number;
  rate: number;
  codec: string;
  channels: number;
  theme: MusicLyricTheme;
  segments: Segment[];
  cueCount?: number;
  lyrics: string;
  guide: string;
  profile?: { width: number; height: number; fps: number; mode: string; audio: string; encoder?: string };
}
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const value = (id: string) => $(id) as HTMLInputElement;
const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>();
let sequence = 0;
export function native(action: string, data: object = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = String(++sequence);
    pending.set(id, { resolve, reject });
    window.Native.send(id, action, JSON.stringify(data));
  });
}
window.nativeReply = (id, data, error) => {
  const call = pending.get(id);
  if (!call) return;
  pending.delete(id);
  error ? call.reject(new Error(error)) : call.resolve(data);
};
export const status = (text: string, error = false) => {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
};
window.nativeProgress = (text) => status(text);
window.nativeCancelled = () => window.dispatchEvent(new Event('cancelled'));
export const sleep = () => new Promise((resolve) => setTimeout(resolve, 0));
export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export const playback = (): { id: string; playing: boolean; seconds: number; error: string } =>
  JSON.parse(window.Native.state());
export function event(id: string, task: () => void | Promise<void>) {
  $(id).addEventListener('click', () =>
    Promise.resolve()
      .then(task)
      .catch((error) => status(error.message, true)),
  );
}
