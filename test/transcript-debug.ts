/**
 * Debug script to test transcript fetching
 * Run with: npx ts-node test/transcript-debug.ts
 */

import axios from 'axios';

const INNERTUBE_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';

const INNERTUBE_CLIENTS = [
  {
    name: 'WEB',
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
    name: 'ANDROID',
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
    name: 'IOS',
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

async function testTranscriptFetch(videoId: string, videoTitle: string) {
  console.log(`\n📹 Testing: ${videoTitle} (${videoId})`);
  console.log('='.repeat(60));

  for (const client of INNERTUBE_CLIENTS) {
    console.log(`\n  🔄 Trying ${client.name} client...`);

    try {
      const playerResponse = await axios.post(
        `https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_API_KEY}`,
        {
          videoId: videoId,
          context: client.context,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          },
        },
      );

      const status = playerResponse.data?.playabilityStatus?.status;
      const reason = playerResponse.data?.playabilityStatus?.reason;

      console.log(`     Status: ${status}`);
      if (reason) console.log(`     Reason: ${reason}`);

      if (status !== 'OK') {
        continue;
      }

      const captions = playerResponse.data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

      if (!captions || captions.length === 0) {
        console.log(`     ❌ No captions available`);

        // Check if it's a short
        const videoDetails = playerResponse.data?.videoDetails;
        if (videoDetails) {
          console.log(`     Video length: ${videoDetails.lengthSeconds}s`);
          console.log(`     Is short: ${parseInt(videoDetails.lengthSeconds) <= 60 ? 'Yes' : 'No'}`);
        }
        continue;
      }

      console.log(`     ✅ Found ${captions.length} caption track(s):`);
      captions.forEach((c: any, i: number) => {
        console.log(`        ${i + 1}. ${c.name?.simpleText || 'Unknown'} (${c.languageCode})`);
      });

      // Try to fetch the transcript
      const track = captions.find((c: any) => c.languageCode === 'en') || captions[0];
      const transcriptResponse = await axios.get(track.baseUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://www.youtube.com/',
        },
      });

      const xml = transcriptResponse.data;
      let texts: string[] = [];

      // Try srv3 format first (newer format with <p> and <s> tags)
      const srv3Matches = [...xml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)];
      if (srv3Matches.length > 0) {
        texts = srv3Matches
          .map((m: RegExpMatchArray) => {
            const segmentMatches = [...m[1].matchAll(/<s[^>]*>([^<]*)<\/s>/g)];
            return segmentMatches.map((s: RegExpMatchArray) => s[1]).join('');
          })
          .map((t: string) => t.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim())
          .filter((t: string) => t);
      }

      // Fallback to legacy format
      if (texts.length === 0) {
        const textMatches = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)];
        texts = textMatches.map((m: RegExpMatchArray) => m[1].replace(/\n/g, ' ').trim()).filter((t: string) => t);
      }

      if (texts.length > 0) {
        console.log(`     ✅ Transcript fetched: ${texts.length} segments`);
        const sample = texts.slice(0, 5).join(' ');
        console.log(`     Sample: "${sample.substring(0, 120)}..."`);
        return true;
      } else {
        console.log(`     ❌ No text segments in transcript`);
      }

    } catch (error: any) {
      console.log(`     ❌ Error: ${error.message}`);
    }
  }

  return false;
}

async function getChannelVideos(channelHandle: string): Promise<{videoId: string, title: string}[]> {
  console.log(`\n🔍 Fetching videos from ${channelHandle}...`);

  // Use the YouTube search to find recent videos
  try {
    const response = await axios.get(
      `https://www.youtube.com/${channelHandle}/shorts`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      }
    );

    // Extract video IDs from the page
    const videoIdMatches = response.data.match(/"videoId":"([a-zA-Z0-9_-]{11})"/g) || [];
    const videoIds = [...new Set(videoIdMatches.map((m: string) => m.match(/"videoId":"([^"]+)"/)?.[1]).filter(Boolean))];

    console.log(`   Found ${videoIds.length} video IDs`);

    return videoIds.slice(0, 3).map((id: string) => ({ videoId: id, title: 'Video' }));
  } catch (error: any) {
    console.log(`   Error: ${error.message}`);
    return [];
  }
}

async function main() {
  console.log('🔬 Transcript Fetching Diagnostic Tool');
  console.log('======================================\n');

  const testChannels = [
    '@fitfixx',
    '@swoledogee',
    '@fitblips',
    '@luckystoriess',
  ];

  let totalSuccess = 0;
  let totalFailed = 0;

  for (const channel of testChannels) {
    console.log(`\n${'='.repeat(70)}`);
    console.log(`📺 CHANNEL: ${channel}`);
    console.log('='.repeat(70));

    const videos = await getChannelVideos(channel);

    for (const video of videos) {
      const success = await testTranscriptFetch(video.videoId, video.title);
      if (success) {
        totalSuccess++;
      } else {
        totalFailed++;
      }
    }
  }

  console.log(`\n${'='.repeat(70)}`);
  console.log('📊 SUMMARY');
  console.log('='.repeat(70));
  console.log(`Total videos tested: ${totalSuccess + totalFailed}`);
  console.log(`Transcripts found: ${totalSuccess}`);
  console.log(`Transcripts failed: ${totalFailed}`);

  if (totalFailed > totalSuccess) {
    console.log('\n⚠️  Most videos lack transcripts. This is likely because:');
    console.log('   1. YouTube Shorts often don\'t have auto-generated captions');
    console.log('   2. The channels haven\'t enabled captions on their videos');
    console.log('   3. The videos are too short for YouTube to generate captions');
  }
}

main().catch(console.error);
