/**
 * Debug to see actual XML content
 */
import axios from 'axios';

const INNERTUBE_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';

async function main() {
  const videoId = 'm0rwIQaODfQ'; // FitFixx video

  console.log('Fetching player data...');
  const playerResponse = await axios.post(
    `https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_API_KEY}`,
    {
      videoId,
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
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0',
      },
    },
  );

  const captions = playerResponse.data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  console.log('Captions:', JSON.stringify(captions, null, 2));

  if (captions && captions.length > 0) {
    const track = captions[0];
    console.log('\nFetching transcript from:', track.baseUrl);

    const transcriptResponse = await axios.get(track.baseUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://www.youtube.com/',
      },
    });

    console.log('\nRaw XML response (first 2000 chars):');
    console.log(transcriptResponse.data.substring(0, 2000));
    console.log('\n\nFull length:', transcriptResponse.data.length);
  }
}

main().catch(console.error);
