const youtubeDlExec = require('youtube-dl-exec');
const axios = require('axios');

const testUrl = process.argv[2] || 'https://www.tiktok.com/@01.93.h/video/7596344104393461010';

console.log('Testing TikTok download for:', testUrl);
console.log('---\n');

async function expandUrl(url) {
  if (url.includes('vm.tiktok.com') || url.includes('vt.tiktok.com')) {
    console.log('Shortened URL detected, expanding...');
    try {
      const response = await axios.get(url, {
        maxRedirects: 5,
        validateStatus: () => true,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      const expanded = response.request?.res?.responseUrl || url;
      console.log('Expanded to:', expanded);
      return expanded;
    } catch (err) {
      console.log('Failed to expand:', err.message);
      return url;
    }
  }
  return url;
}

async function testConfig(name, url, options) {
  console.log(`\n=== Testing: ${name} ===`);
  try {
    const result = await youtubeDlExec(url, options);
    console.log('✓ Success!');
    console.log('Title:', result.title);
    console.log('Video ID:', result.id);
    console.log('Duration:', result.duration, 'seconds');

    if (result.url) {
      console.log('Direct URL found:', result.url.substring(0, 100) + '...');
      return result.url;
    }

    if (result.formats && result.formats.length > 0) {
      console.log('Formats available:', result.formats.length);
      const videoFormats = result.formats.filter(f => f.vcodec !== 'none' && f.height);
      console.log('Video formats:', videoFormats.length);

      if (videoFormats.length > 0) {
        const best = videoFormats.sort((a, b) => (b.height || 0) - (a.height || 0))[0];
        console.log('Best format:', best.format_id, `(${best.height}p)`, best.ext);
        console.log('URL:', best.url.substring(0, 100) + '...');
        return best.url;
      }
    }

    console.log('⚠ No download URL found');
    return null;
  } catch (error) {
    console.log('✗ Failed:', error.message);
    return null;
  }
}

async function main() {
  const expandedUrl = await expandUrl(testUrl);

  const configs = [
    {
      name: 'Standard config',
      options: {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        format: 'best',
        addHeader: [
          'referer:https://www.tiktok.com/',
          'user-agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ],
      },
    },
    {
      name: 'Mobile user-agent',
      options: {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        format: 'best',
        addHeader: [
          'referer:https://www.tiktok.com/',
          'user-agent:TikTok 26.2.0 rv:262018 (iPhone; iOS 14.4.2; en_US) Cronet',
        ],
      },
    },
    {
      name: 'With cookies',
      options: {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        format: 'best',
        cookies: 'cookies.txt', // Will fail if file doesn't exist, but worth trying
        addHeader: ['referer:https://www.tiktok.com/'],
      },
    },
  ];

  let success = false;
  for (const config of configs) {
    const url = await testConfig(config.name, expandedUrl, config.options);
    if (url) {
      success = true;
      console.log('\n✓✓✓ Working configuration found! ✓✓✓');
      break;
    }
  }

  if (!success) {
    console.log('\n✗✗✗ All configurations failed ✗✗✗');
    console.log('\nPossible reasons:');
    console.log('1. Video is private or deleted');
    console.log('2. Video is region-locked');
    console.log('3. TikTok requires login for this video');
    console.log('4. TikTok API has changed (report to yt-dlp)');
    console.log('\nTry testing with a different public TikTok video.');
  }

  console.log('\n---');
  console.log('Test completed');
}

main().catch(console.error);
