/**
 * Script Rewriter Baseline Prompt Exporter
 *
 * Builds a single stitched prompt per testcase using:
 * - Script rewriter system rules
 * - Raw channel samples (titles/descriptions/transcripts)
 * - Original input script
 *
 * No OpenAI calls are made. This is for manual provider comparison in web apps.
 *
 * Run with:
 *   YOUTUBE_API_KEY=... npx ts-node test/script-rewriter-test.ts
 *
 * Output:
 *   test/script-rewriter-prompts.json
 */

import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';

const INNERTUBE_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const INNERTUBE_CLIENTS = [
  {
    context: {
      client: {
        hl: 'en',
        gl: 'US',
        clientName: 'WEB',
        clientVersion: '2.20231219.04.00',
      },
    },
  },
  {
    context: {
      client: {
        hl: 'en',
        gl: 'US',
        clientName: 'ANDROID',
        clientVersion: '19.09.37',
        androidSdkVersion: 30,
      },
    },
  },
  {
    context: {
      client: {
        hl: 'en',
        gl: 'US',
        clientName: 'IOS',
        clientVersion: '19.09.3',
        deviceModel: 'iPhone14,3',
      },
    },
  },
];

const YOUTUBE_BASE_URL = 'https://www.googleapis.com/youtube/v3';

const REWRITE_SYSTEM_PROMPT =
  'You are a script rewriter that MUST follow strict rules. You will FAIL if you: (1) start with a question, (2) use complex vocabulary, (3) use onomatopoeias like "zap" or "boom". Use simple 5th-grade words only. This is for voiceover - no sound effects. Output belongs to the USER, not the reference channel.';

const TEST_CASES = [
  {
    id: 'test-case-1',
    name: 'Electric Hammer Challenge',
    inputScript:
      "This hammer tests if you're brave but it's secretly dangerous! In this challenge, all you have to do is hold on to this hammer for 5 seconds to win a prize! But although it seems like an easy task, people freak out when they touch it. Because the hammer secretly sends a huge wave of safe electricity through your body, paralyzing you for about 2 seconds!…",
    referenceChannelUrl: 'https://youtube.com/@fitfixx',
  },
  {
    id: 'test-case-2',
    name: 'Wedding Rooftop Story',
    inputScript:
      'These girls saw a wedding taking place on the roof of a hotel right next to them. So they wrote congratulations on a huge sign. But everyone at the wedding saw it and started to scream and wave at them. With the groom even telling them his phone number only using his fingers. They wrote it down and texted him, and he instantly invited them to the wedding. So they put on their dresses and went to congratulate the couple! And they became best friends!',
    referenceChannelUrl: 'https://youtube.com/@swoledogee',
  },
  {
    id: 'test-case-3',
    name: 'Electric Hammer (Short Version)',
    inputScript:
      "This hammer looks harmless, but it's actually a test of bravery. All you have to do is hold it for 5 seconds to win a prize. It sounds easy, but the second you grab it, a powerful electric wave runs through your body, shocking you for about 2 seconds. But would you try this?",
    referenceChannelUrl: 'https://youtube.com/@fitblips',
  },
  {
    id: 'test-case-4',
    name: 'German Beer Boot Challenge',
    inputScript:
      "In Germany they have a strange tradition thats secretly dangerous! When this woman went to a bar, they forced her to take off her shoe in exchange for one huge glass of beer. But the catch is that if she can't finish this entire drink in under 5 minutes, they keep her shoe forever. And if she beat the clock, not only would she get her shoe back, but she wouldn't have to pay! but the reason this challenge is so dangerous is because this boot holds over 100 ounces of fluid. And by the end, most people can't stand up!",
    referenceChannelUrl: 'https://youtube.com/@luckystoriess',
  },
];

interface TestCase {
  id: string;
  name: string;
  inputScript: string;
  referenceChannelUrl: string;
}

interface PromptOutputEntry {
  test_case_name: string;
  input_prompt: string;
}

type PromptOutput = Record<string, PromptOutputEntry>;

function extractChannelId(url: string): string {
  const patterns = [
    /youtube\.com\/channel\/([^/?]+)/,
    /youtube\.com\/@([^/?]+)/,
    /youtube\.com\/c\/([^/?]+)/,
    /youtube\.com\/user\/([^/?]+)/,
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1];
  }

  return url;
}

async function getChannelDetails(channelId: string, youtubeApiKey: string) {
  let response;

  if (channelId.startsWith('UC')) {
    response = await axios.get(`${YOUTUBE_BASE_URL}/channels`, {
      params: {
        part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails',
        id: channelId,
        key: youtubeApiKey,
      },
    });
  }

  if (!response || !response.data.items || response.data.items.length === 0) {
    response = await axios.get(`${YOUTUBE_BASE_URL}/channels`, {
      params: {
        part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails',
        forHandle: channelId,
        key: youtubeApiKey,
      },
    });
  }

  if (!response.data.items || response.data.items.length === 0) {
    const searchResponse = await axios.get(`${YOUTUBE_BASE_URL}/search`, {
      params: {
        part: 'snippet',
        q: channelId,
        type: 'channel',
        maxResults: 1,
        key: youtubeApiKey,
      },
    });

    if (!searchResponse.data.items || searchResponse.data.items.length === 0) {
      throw new Error(`Channel not found for: ${channelId}`);
    }

    const foundId = searchResponse.data.items[0].snippet.channelId;
    return getChannelDetails(foundId, youtubeApiKey);
  }

  const channel = response.data.items[0];
  return {
    channelName: channel.snippet.title,
    description: channel.snippet.description || '',
    uploadsPlaylistId: channel.contentDetails.relatedPlaylists.uploads,
  };
}

async function getPlaylistVideoIds(
  playlistId: string,
  youtubeApiKey: string,
  maxResults: number,
): Promise<string[]> {
  const response = await axios.get(`${YOUTUBE_BASE_URL}/playlistItems`, {
    params: {
      part: 'contentDetails,snippet',
      playlistId,
      maxResults,
      key: youtubeApiKey,
    },
  });

  return (response.data.items || []).map((item: any) => item.contentDetails.videoId);
}

function parseDuration(duration: string): number {
  const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;

  const hours = parseInt(match[1], 10) || 0;
  const minutes = parseInt(match[2], 10) || 0;
  const seconds = parseInt(match[3], 10) || 0;
  return hours * 3600 + minutes * 60 + seconds;
}

async function getVideosDetailsBatch(videoIds: string[], youtubeApiKey: string): Promise<any[]> {
  if (videoIds.length === 0) return [];

  const response = await axios.get(`${YOUTUBE_BASE_URL}/videos`, {
    params: {
      part: 'snippet,statistics,contentDetails',
      id: videoIds.join(','),
      key: youtubeApiKey,
    },
  });

  return (response.data.items || []).map((video: any) => ({
    videoId: video.id,
    title: video.snippet.title,
    description: video.snippet.description,
    duration: parseDuration(video.contentDetails.duration),
  }));
}

async function getChannelVideos(uploadsPlaylistId: string, youtubeApiKey: string): Promise<any[]> {
  const shortIds = await getPlaylistVideoIds(uploadsPlaylistId, youtubeApiKey, 20);
  const shortCandidates = await getVideosDetailsBatch(shortIds, youtubeApiKey);
  const shorts = shortCandidates.filter((video) => video.duration < 60);

  const recentIds = await getPlaylistVideoIds(uploadsPlaylistId, youtubeApiKey, 10);
  const recentVideos = await getVideosDetailsBatch(recentIds, youtubeApiKey);

  const seen = new Set<string>();
  const videos: any[] = [];

  for (const video of shorts) {
    if (!seen.has(video.videoId)) {
      seen.add(video.videoId);
      videos.push(video);
    }
  }

  for (const video of recentVideos) {
    if (!seen.has(video.videoId) && videos.length < 20) {
      seen.add(video.videoId);
      videos.push(video);
    }
  }

  return videos;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n/g, ' ')
    .trim();
}

async function fetchTranscript(videoId: string): Promise<string | null> {
  for (const client of INNERTUBE_CLIENTS) {
    try {
      const playerResponse = await axios.post(
        `https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_API_KEY}`,
        {
          videoId,
          context: client.context,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          },
        },
      );

      if (playerResponse.data?.playabilityStatus?.status !== 'OK') continue;

      const captions =
        playerResponse.data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

      if (!captions || captions.length === 0) continue;

      const track = captions.find((c: any) => c.languageCode === 'en') || captions[0];

      const transcriptResponse = await axios.get(track.baseUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Referer: 'https://www.youtube.com/',
        },
      });

      const xml = transcriptResponse.data;
      if (!xml || xml.length === 0) continue;

      let texts: string[] = [];

      const srv3Matches = [...xml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)];
      if (srv3Matches.length > 0) {
        texts = srv3Matches
          .map((m: RegExpMatchArray) => {
            const seg = [...m[1].matchAll(/<s[^>]*>([^<]*)<\/s>/g)];
            return seg.map((s: RegExpMatchArray) => s[1]).join('');
          })
          .map((t: string) => decodeHtmlEntities(t))
          .filter(Boolean);
      }

      if (texts.length === 0) {
        const textMatches = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)];
        texts = textMatches
          .map((m: RegExpMatchArray) => decodeHtmlEntities(m[1]))
          .filter(Boolean);
      }

      if (texts.length === 0) continue;
      return texts.join(' ');
    } catch {
      continue;
    }
  }

  return null;
}

async function buildContentSamples(videos: any[]): Promise<string[]> {
  const videosToAnalyze = videos.slice(0, 20);
  const samples: string[] = [];

  for (const video of videosToAnalyze) {
    let sample = `Title: ${video.title}\nDescription: ${video.description}`;

    try {
      const transcript = await fetchTranscript(video.videoId);
      if (transcript) {
        sample += `\nTranscript: ${transcript.substring(0, 1000)}...`;
      }
    } catch {
      // Keep metadata-only sample
    }

    samples.push(sample);
  }

  return samples;
}

function buildBaselineUserPrompt(inputScript: string, channelDescription: string, contentSamples: string[]): string {
  const rawSamples = contentSamples.join('\n\n---\n\n');

  return `You MUST follow these rules EXACTLY. Failure to follow ANY rule means failure.

########## MANDATORY RULES - READ FIRST ##########

RULE 1: NEVER START WITH A QUESTION
- BANNED: "What if...", "What would...", "Have you ever...", "Did you know...", "Can you imagine...", "Picture this..."
- REQUIRED: Start with a BOLD DECLARATIVE STATEMENT
- GOOD: "This hammer looks ordinary. But it hides a shocking secret."
- BAD: "What if I told you this hammer could shock you?"

RULE 2: USE ONLY SIMPLE WORDS (5th Grade Level)
BANNED WORDS (never use these):
innocuous, tantalizing, colossal, monumental, enigmatic, perplexing, ubiquitous,
treacherous, perilous, facades, unbridled, whirlwind, potent, sensational,
spectacle, extraordinary, astounding, remarkable, phenomenal, unprecedented,
immense, formidable, captivating, mesmerizing, enthralling, riveting

USE INSTEAD: simple, tempting, huge, big, mysterious, confusing, everywhere,
dangerous, risky, front, wild, storm, strong, amazing, show, great, surprising,
big, tough, interesting, cool, exciting, gripping

RULE 3: NO ONOMATOPOEIAS OR SOUND EFFECTS
BANNED: zap, boom, whoosh, bang, crack, splash, pow, wham, thud, crash, pop
This is for VOICEOVER. Humans don't say sound effects.
- BAD: "...and then-zap!-electricity hit him"
- GOOD: "...and then electricity surged through his body"

RULE 4: STRUCTURE = HOOK -> BUILD-UP -> PAYOFF
- HOOK: Bold statement that hints at outcome WITHOUT spoiling
- BUILD-UP: Context + twist/complication
- PAYOFF: Resolution

##################################################

REFERENCE CHANNEL RAW DATA (infer style from this):

Channel Description:
${channelDescription}

Samples (titles/descriptions/transcripts):
${rawSamples}

TASK:
1. Infer a transferable style profile from the reference channel raw data above
2. Keep the EXACT story/message from original script
3. Adapt tone, energy, pacing to the inferred style
4. Keep under 60 seconds spoken
5. NO channel-specific CTAs or brand mentions

Original Script:
"${inputScript}"

BEFORE RESPONDING, VERIFY:
[ ] First word is NOT a question word (What/How/Did/Have/Can/Picture)
[ ] No banned complex words used
[ ] No onomatopoeias (zap/boom/whoosh/etc)
[ ] Structure follows hook->build-up->payoff

Respond with JSON only:
{
  "rewrittenScript": "the rewritten script",
  "styleChanges": {
    "tone": ["Changed X, because Y"],
    "structure": ["Changed X, because Y"],
    "pacing": ["Changed X, because Y"]
  }
}`;
}

async function buildPromptForTestCase(youtubeApiKey: string, testCase: TestCase): Promise<string> {
  const channelId = extractChannelId(testCase.referenceChannelUrl);
  const channel = await getChannelDetails(channelId, youtubeApiKey);
  const videos = await getChannelVideos(channel.uploadsPlaylistId, youtubeApiKey);

  if (videos.length === 0) {
    throw new Error(`No videos found for channel: ${testCase.referenceChannelUrl}`);
  }

  const contentSamples = await buildContentSamples(videos);
  if (contentSamples.length === 0) {
    throw new Error(`No content samples collected for channel: ${testCase.referenceChannelUrl}`);
  }

  const userPrompt = buildBaselineUserPrompt(
    testCase.inputScript,
    channel.description || '',
    contentSamples,
  );

  return ['SYSTEM PROMPT:', REWRITE_SYSTEM_PROMPT, '', 'USER PROMPT:', userPrompt].join('\n');
}

async function main() {
  const youtubeApiKey = process.env.YOUTUBE_API_KEY || '';
  const outputFile = process.env.OUTPUT_FILE || 'script-rewriter-prompts.json';

  if (!youtubeApiKey) {
    console.error('YOUTUBE_API_KEY is required');
    process.exit(1);
  }

  const output: PromptOutput = {};

  for (let i = 0; i < TEST_CASES.length; i++) {
    const testCase = TEST_CASES[i];
    const key = `testcase_${i + 1}`;

    console.log(`Building baseline prompt for ${testCase.name}...`);
    const stitchedPrompt = await buildPromptForTestCase(youtubeApiKey, testCase);

    output[key] = {
      test_case_name: testCase.name,
      input_prompt: stitchedPrompt,
    };
  }

  const outputPath = path.join(__dirname, outputFile);
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));

  console.log(`\nSaved prompt export: ${outputPath}`);
}

main().catch((error) => {
  console.error('Prompt export failed:', error.message);
  process.exit(1);
});
