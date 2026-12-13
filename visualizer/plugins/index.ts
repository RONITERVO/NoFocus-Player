import { lyrics } from './synced-lyrics';
import { capture } from './capture';
import { videoExport } from './video-export';

// The only registration point. All code ships with the app.
export const plugins = [lyrics, capture, videoExport];
