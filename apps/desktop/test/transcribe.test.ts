import { describe, expect, it } from 'vitest';
import { transcribeRequest, whisperSettings } from '../src/index.ts';

describe('transcription requests from the page (PRD §15)', () => {
  it('takes a job, an audio path and absolute tool paths only', () => {
    expect(
      transcribeRequest({
        job: 'j1',
        audio: 'Work/2026-11-19 1432 Idea.webm',
        settings: { whisperCli: '/opt/homebrew/bin/whisper-cli', ffmpeg: 'ffmpeg', model: ' ', extra: 1 },
      }),
    ).toEqual({
      job: 'j1',
      audio: 'Work/2026-11-19 1432 Idea.webm',
      settings: { whisperCli: '/opt/homebrew/bin/whisper-cli', ffmpeg: undefined, model: undefined },
    });
    expect(transcribeRequest({ job: 'j1' })).toBeNull();
    expect(transcribeRequest('x')).toBeNull();
    expect(whisperSettings(null)).toEqual({ whisperCli: undefined, ffmpeg: undefined, model: undefined });
  });
});
