import { ScriptRewriterService } from './script-rewriter.service';
import { SCRIPT_REWRITER_ERRORS } from 'src/constants/api-response/script-rewriter.response';

type TranscriptParserAccess = {
  extractTranscriptTexts: (xml: string) => string[];
  selectBestTranscriptCandidate: (
    candidates: Array<{ transcript: string; languageCode: string; kind?: string }>,
  ) => { transcript: string; languageCode: string; kind?: string };
};

describe('ScriptRewriterService transcript parsing', () => {
  const service = Object.create(
    ScriptRewriterService.prototype,
  ) as TranscriptParserAccess;

  it('parses srv3 transcripts with <s> segments', () => {
    const xml =
      '<transcript><p t="0" d="1200"><s>First</s><s> line</s></p><p t="1200" d="1200"><s>Second line</s></p></transcript>';

    expect(service.extractTranscriptTexts(xml)).toEqual([
      'First line',
      'Second line',
    ]);
  });

  it('parses srv3 transcripts with direct text in <p> (no <s> tags)', () => {
    const xml =
      '<transcript><p t="0" d="1200">Push &amp; pull harder</p><p t="1200" d="1200">Stay consistent</p></transcript>';

    expect(service.extractTranscriptTexts(xml)).toEqual([
      'Push & pull harder',
      'Stay consistent',
    ]);
  });

  it('parses legacy <text> transcripts and decodes numeric entities', () => {
    const xml =
      '<transcript><text start="0" dur="1.2">Leg day &#x1F525;</text><text start="1.2" dur="1.2">Don&#39;t skip</text></transcript>';

    const fireEmoji = String.fromCodePoint(0x1f525);

    expect(service.extractTranscriptTexts(xml)).toEqual([
      `Leg day ${fireEmoji}`,
      "Don't skip",
    ]);
  });

  it('selects longest English transcript when multiple tracks exist', () => {
    const selected = service.selectBestTranscriptCandidate([
      { transcript: 'short english', languageCode: 'en' },
      {
        transcript:
          'this is a significantly longer english transcript candidate',
        languageCode: 'en',
      },
      {
        transcript:
          'este es un transcript en espanol que tambien es largo pero no debe ganar si hay ingles',
        languageCode: 'es',
      },
    ]);

    expect(selected.languageCode).toBe('en');
    expect(selected.transcript).toContain('significantly longer english');
  });

  it('falls back to longest non-English transcript when English is unavailable', () => {
    const selected = service.selectBestTranscriptCandidate([
      { transcript: 'corto', languageCode: 'es' },
      {
        transcript: 'transcripto mas largo en espanol para usar como fallback',
        languageCode: 'es',
      },
      { transcript: 'kurz', languageCode: 'de' },
    ]);

    expect(selected.languageCode).toBe('es');
    expect(selected.transcript).toContain('mas largo');
  });
});

describe('ScriptRewriterService channel transcript backfill', () => {
  type ServiceAccess = {
    logger: {
      debug: jest.Mock;
      log: jest.Mock;
      warn: jest.Mock;
      error: jest.Mock;
    };
    youtubeApiService: {
      extractChannelId: jest.Mock;
      getChannelDetails: jest.Mock;
      getRecentVideos: jest.Mock;
    };
    fetchTranscript: jest.Mock;
    getChannelTranscripts: (channelUrl: string, n?: number) => Promise<any>;
  };

  it('continues scanning videos until requested transcript count is met', async () => {
    const service = Object.create(
      ScriptRewriterService.prototype,
    ) as ServiceAccess;

    service.logger = {
      debug: jest.fn(),
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    service.youtubeApiService = {
      extractChannelId: jest.fn().mockReturnValue('FitFixx'),
      getChannelDetails: jest.fn().mockResolvedValue({
        channelId: 'UC3NJVkGUkPwvWwWpQG-67Ag',
        channelName: 'FitFix',
        uploadsPlaylistId: 'UU3NJVkGUkPwvWwWpQG-67Ag',
      }),
      getRecentVideos: jest.fn().mockResolvedValue([
        {
          videoId: 'v1',
          videoUrl: 'https://www.youtube.com/watch?v=v1',
          title: 'Top Video 1',
          views: 4000,
        },
        {
          videoId: 'v2',
          videoUrl: 'https://www.youtube.com/watch?v=v2',
          title: 'Top Video 2',
          views: 3000,
        },
        {
          videoId: 'v3',
          videoUrl: 'https://www.youtube.com/watch?v=v3',
          title: 'Top Video 3',
          views: 2000,
        },
        {
          videoId: 'v4',
          videoUrl: 'https://www.youtube.com/watch?v=v4',
          title: 'Top Video 4',
          views: 1000,
        },
      ]),
    };

    service.fetchTranscript = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('Transcript for v3')
      .mockResolvedValueOnce('Transcript for v4');

    const response = await service.getChannelTranscripts(
      'https://www.youtube.com/@FitFixx',
      2,
    );

    expect(response.success).toBe(true);
    expect(response.status).toBe(200);
    expect(response.data.requestedVideos).toBe(2);
    expect(response.data.videosScanned).toBe(4);
    expect(response.data.transcriptsFound).toBe(2);
    expect(response.data.transcriptsUnavailable).toBe(2);
    expect(response.data.transcripts).toHaveLength(2);
    expect(response.data.transcripts[0].videoId).toBe('v3');
    expect(response.data.transcripts[1].videoId).toBe('v4');
    expect(service.fetchTranscript).toHaveBeenCalledTimes(4);
  });

  it('returns no-videos error when channel has no videos', async () => {
    const service = Object.create(
      ScriptRewriterService.prototype,
    ) as ServiceAccess;

    service.logger = {
      debug: jest.fn(),
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    service.youtubeApiService = {
      extractChannelId: jest.fn().mockReturnValue('FitFixx'),
      getChannelDetails: jest.fn().mockResolvedValue({
        channelId: 'UC3NJVkGUkPwvWwWpQG-67Ag',
        channelName: 'FitFix',
        uploadsPlaylistId: 'UU3NJVkGUkPwvWwWpQG-67Ag',
      }),
      getRecentVideos: jest.fn().mockResolvedValue([]),
    };

    service.fetchTranscript = jest.fn();

    await expect(
      service.getChannelTranscripts('https://www.youtube.com/@FitFixx', 2),
    ).rejects.toMatchObject({
      response: {
        message: SCRIPT_REWRITER_ERRORS.NO_VIDEOS_FOUND,
        status: 400,
        success: false,
      },
      status: 400,
    });
  });
});
