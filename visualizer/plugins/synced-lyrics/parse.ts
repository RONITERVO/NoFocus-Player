import type { Segment } from '../../vendor/src/types';
import { parseTranscript } from '../../vendor/src/lib/parser';
import { convertGeminiJson, isGeminiWordJson, readGeminiJson } from '../../vendor/src/lib/geminiImport';

type Row = Record<string, any>;
type Cue = { start: number; end: number; primary: string };
const invalid = 'Use timed lyrics within this song. Choose LRC, SRT, WebVTT or timed JSON.';

function seconds(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !/^(?:\d+|(?:\d+:)?\d+:[0-5]\d)(?:[.,]\d+)?$/.test(value)) return NaN;
  return value
    .replace(',', '.')
    .split(':')
    .reduce((n, part) => n * 60 + Number(part), 0);
}

function lrc(text: string, duration: number): Cue[] {
  const offset = Number(text.match(/^\[offset:\s*([+-]?\d+)\]/im)?.[1] ?? 0) / 1000;
  const lines = new Map<number, string>();
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    const stamps: number[] = [];
    let stamp;
    while ((stamp = line.match(/^\[(\d+:[0-5]\d(?:[.,]\d+)?)\]/))) {
      stamps.push(Math.max(0, seconds(stamp[1]) - offset));
      line = line.slice(stamp[0].length).trimStart();
    }
    if (!stamps.length && line && !/^\[[a-z]+:.*\]$/i.test(line)) throw new Error(invalid);
    for (const start of stamps) lines.set(start, [lines.get(start), line].filter(Boolean).join(' '));
  }
  // An empty timestamp ends the preceding line. Repeated tags repeat a chorus.
  const sorted = [...lines].sort(([a], [b]) => a - b);
  return sorted
    .map(([start, primary], i) => ({ start, primary, end: sorted[i + 1]?.[0] ?? duration }))
    .filter((cue) => cue.primary);
}

function subtitles(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of text.split(/\n[ \t]*\n+/)) {
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue;
    const lines = block.split('\n');
    const index = lines.findIndex((line) => line.includes('-->'));
    if (index < 0 && block.startsWith('WEBVTT')) continue;
    const times = lines[index]?.trim().match(/^(\S+)\s+-->\s+(\S+)/);
    if (!times) throw new Error(invalid);
    const primary = lines
      .slice(index + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    cues.push({ start: seconds(times[1]), end: seconds(times[2]), primary });
  }
  return cues;
}

function timed(item: Row) {
  return {
    start: seconds(item.start ?? item.startTime ?? item.start_time ?? item.t0),
    end: seconds(item.end ?? item.endTime ?? item.end_time ?? item.t1),
  };
}

function check(start: number, end: number, duration: number) {
  if (
    !(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end && end <= duration + 0.05)
  )
    throw new Error(invalid);
}

function jsonCues(data: Row, duration: number): Row[] {
  const rows = Array.isArray(data)
    ? data
    : (data.segments ??
      data.raw_segments ??
      data.transcript ??
      data.captions ??
      data.cues ??
      data.lines ??
      data.items ??
      data.words);
  if (!Array.isArray(rows) || rows.length > 10000) throw new Error(invalid);
  const cues: Row[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error(invalid);
    const { start, end } = timed(row);
    check(start, end, duration);
    const primary =
      row.primary ||
      row.text ||
      row.content ||
      row.lyric ||
      row.raw ||
      row.word ||
      row.value ||
      row.active_lines?.map((l: Row) => l.text).join(' ');
    if (typeof primary !== 'string' || !primary.trim()) throw new Error(invalid);
    const phrase = row.phrase_id ?? row.phraseId;
    if (phrase !== undefined && !row.words) {
      const word = { value: primary, start, end };
      const last = cues.at(-1);
      if (last && last.phrase === phrase) {
        last.primary += ' ' + primary;
        last.end = Math.max(last.end, end);
        last.words.push(word);
      } else cues.push({ phrase, start, end, primary, words: [word] });
    } else {
      const words = (row.words ?? []).map((word: Row) => {
        const times = timed(word);
        check(times.start, times.end, duration);
        return { ...word, ...times };
      });
      cues.push({ ...row, start, end, primary, words });
    }
  }
  return cues;
}

export function parseLyrics(source: string, duration: number, title = '', guide = '') {
  const text = source.replace(/\r\n?/g, '\n').trim();
  if (!text) return { segments: [] as Segment[], review: '' };
  if (text.length > 1500000) throw new Error('Choose a smaller lyrics file.');
  let document: Row;
  let lineTimed = true;
  let review = '';
  if (/^\[\d+:\d\d|^\[(?:ar|ti|al|offset|by|length):/im.test(text)) {
    document = { segments: lrc(text, duration) };
  } else if (text.startsWith('WEBVTT') || text.includes('-->')) {
    document = { segments: subtitles(text) };
  } else {
    if (!/^[\[{`]/.test(text)) throw new Error(invalid);
    let data;
    try {
      data = readGeminiJson(text);
    } catch {
      throw new Error('Could not read the timed JSON. Check the complete file.');
    }
    const rows: Row[] = Array.isArray(data) ? data : data?.words || data?.phrases || [];
    const language = (row: Row) => row?.language ?? row?.language_code ?? row?.lang;
    // Unlabelled short captions are valid in any language. Reserve the bilingual
    // adapter for labelled responses or an explicit legacy reference.
    const bilingual =
      Array.isArray(rows) &&
      (data?.phrases ||
        rows.some(
          (r) => r?.phrase_id != null || r?.phraseId != null || r?.uncertain !== undefined || guide.trim(),
        )) &&
      rows.every((r) => !language(r) || /^(en|es|english|spanish|español)$/i.test(language(r)));
    if (bilingual && isGeminiWordJson(text)) {
      const result = convertGeminiJson(text, { title, lyrics: guide, duration });
      document = result;
      lineTimed = false;
      if (result.reviewNotes.uncertainEntries)
        review = String(result.reviewNotes.uncertainEntries) + ' uncertain words. Check the preview.';
    } else document = { segments: jsonCues(data, duration) };
  }
  for (const cue of document.segments) check(cue.start, cue.end, duration);
  const segments = parseTranscript(JSON.stringify(document), 'json').segments;
  if (!segments.length || segments.length > 10000) throw new Error(invalid);
  for (const cue of segments) {
    check(cue.start, cue.end, duration);
    // Line timestamps say when the entire line becomes readable. Avoid a
    // word-by-word reveal stretched across a long instrumental break.
    if (lineTimed && !cue.words.length && cue.primary) {
      cue.words = cue.primary
        .trim()
        .split(/\s+/u)
        .map((value) => ({
          value,
          start: cue.start,
          end: Math.min(cue.end, cue.start + 0.04),
        }));
    }
    if (cue.primary.length > 20000 || cue.words.length > 2000 || (cue.translationWords?.length ?? 0) > 2000)
      throw new Error(invalid);
    for (const word of [...cue.words, ...(cue.translationWords || [])]) {
      check(word.start, word.end, duration);
      if (word.value.length > 2000) throw new Error(invalid);
    }
  }
  return { segments, review };
}
