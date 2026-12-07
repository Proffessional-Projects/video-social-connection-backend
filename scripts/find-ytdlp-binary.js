const path = require('path');
const fs = require('fs');

console.log('Searching for yt-dlp binary...\n');

// Method 1: Check youtube-dl-exec module structure
try {
  const youtubeDlExecPath = require.resolve('youtube-dl-exec');
  console.log('1. youtube-dl-exec module path:', youtubeDlExecPath);

  const moduleDir = path.dirname(youtubeDlExecPath);
  console.log('   Module directory:', moduleDir);

  // Check for bin directory
  const binDir = path.join(moduleDir, 'bin');
  console.log('   Checking bin directory:', binDir);
  console.log('   Bin directory exists:', fs.existsSync(binDir));

  if (fs.existsSync(binDir)) {
    const files = fs.readdirSync(binDir);
    console.log('   Files in bin directory:', files);
  }

  // Check parent directories
  const parentDir = path.dirname(moduleDir);
  console.log('   Parent directory:', parentDir);

  const possibleBinDirs = [
    path.join(moduleDir, 'bin'),
    path.join(parentDir, 'bin'),
    path.join(parentDir, '.bin'),
  ];

  for (const dir of possibleBinDirs) {
    if (fs.existsSync(dir)) {
      console.log(`\n   Checking directory: ${dir}`);
      const files = fs.readdirSync(dir);
      const ytdlpFiles = files.filter(f => f.includes('yt-dlp') || f.includes('youtube-dl'));
      if (ytdlpFiles.length > 0) {
        console.log('   ✓ Found binaries:', ytdlpFiles);
        ytdlpFiles.forEach(f => {
          const fullPath = path.join(dir, f);
          console.log(`     - ${fullPath}`);
        });
      }
    }
  }
} catch (error) {
  console.error('Method 1 failed:', error.message);
}

// Method 2: Check binaryPath property
console.log('\n2. Checking binaryPath property:');
try {
  const youtubeDlExec = require('youtube-dl-exec');
  console.log('   binaryPath:', youtubeDlExec.binaryPath);
} catch (error) {
  console.error('   Failed:', error.message);
}

// Method 3: Check node_modules/.bin
console.log('\n3. Checking node_modules/.bin:');
try {
  const nodeModulesBin = path.join(process.cwd(), 'node_modules', '.bin');
  if (fs.existsSync(nodeModulesBin)) {
    const files = fs.readdirSync(nodeModulesBin);
    const ytdlpFiles = files.filter(f => f.includes('yt-dlp') || f.includes('youtube-dl'));
    console.log('   Found binaries:', ytdlpFiles);
  } else {
    console.log('   Directory does not exist');
  }
} catch (error) {
  console.error('   Failed:', error.message);
}

// Method 4: Try executing youtube-dl-exec to see what it does
console.log('\n4. Testing youtube-dl-exec execution:');
const youtubeDlExec = require('youtube-dl-exec');
youtubeDlExec('--version')
  .then(version => {
    console.log('   ✓ Successfully executed, version:', version);

    // Try to get more info
    return youtubeDlExec('--help').catch(() => 'help failed');
  })
  .then(() => {
    console.log('\n5. Recommendation:');
    console.log('   youtube-dl-exec is working correctly.');
    console.log('   For direct streaming, we should use youtube-dl-exec\'s API');
    console.log('   instead of spawning the binary manually.');
  })
  .catch(error => {
    console.error('   Failed:', error.message);
  });
