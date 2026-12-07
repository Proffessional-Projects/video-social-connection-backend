const youtubeDlExec = require('youtube-dl-exec');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { exec } = require('child_process');

console.log('Checking yt-dlp status...\n');

// Check current version
youtubeDlExec('--version')
  .then((currentVersion) => {
    console.log('Current yt-dlp version:', currentVersion);
    console.log('\nAttempting to update yt-dlp...\n');

    // Try method 1: Use yt-dlp's self-update
    return youtubeDlExec('-U').catch((err) => {
      console.log('Self-update failed (might not have permissions)');
      console.log('Trying alternative methods...\n');
      return null;
    });
  })
  .then((updateResult) => {
    if (updateResult) {
      console.log('✓ Update successful via self-update!');
      console.log(updateResult);

      // Check new version
      return youtubeDlExec('--version').then((newVersion) => {
        console.log('\nNew version:', newVersion);
      });
    }

    // Try method 2: Update via pip
    console.log('Trying pip install method...');
    return new Promise((resolve, reject) => {
      exec('pip install -U yt-dlp', (error, stdout, stderr) => {
        if (error) {
          console.log('pip method failed');
          resolve(null);
        } else {
          console.log('✓ Updated via pip successfully!');
          console.log(stdout);
          resolve(true);
        }
      });
    });
  })
  .then(() => {
    console.log('\n---');
    console.log('Update attempt completed!');
    console.log('\nIf update failed, you can manually update:');
    console.log('  1. Run: pip install -U yt-dlp');
    console.log('  2. Or download from: https://github.com/yt-dlp/yt-dlp/releases/latest');
    console.log('\nAfter updating, restart your server: yarn start:dev');
  })
  .catch((error) => {
    console.error('Error:', error.message);
    console.log('\nManual update required:');
    console.log('  pip install -U yt-dlp');
  });
