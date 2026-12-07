/**
 * Manual WebSocket Test Script for Competitors Endpoint
 *
 * Run this script to manually test the WebSocket connection for competitor finder:
 * ts-node -r tsconfig-paths/register test/manual-socket-test-competitors.ts
 */

import { io, Socket } from 'socket.io-client';
import axios from 'axios';

// Configuration
const API_URL = process.env.API_URL || 'https://api.vids.so';
const EMAIL_OR_USERNAME = 'manzar1';
const PASSWORD = 'Manzar123!';

interface JobResponse {
  data: {
    jobId: string;
    status: string;
    type: string;
    wsNamespace: string;
  };
  status: number;
  message: string;
}

async function testCompetitorFinderWebSocket() {
  console.log('🚀 Starting Competitor Finder WebSocket Test...\n');

  try {
    // Step 1: Login
    console.log('1️⃣ Logging in...');
    const loginResponse = await axios.post(`${API_URL}/auth/login`, {
      emailOrUsername: EMAIL_OR_USERNAME,
      password: PASSWORD,
    });

    const accessToken = loginResponse.data.data.token;

    // Decode JWT to get userId
    const payload = JSON.parse(
      Buffer.from(accessToken.split('.')[1], 'base64').toString()
    );
    const userId = payload.sub;

    console.log(`✅ Logged in successfully!`);
    console.log(`   User ID: ${userId}`);
    console.log(`   Token: ${accessToken.substring(0, 20)}...\n`);

    // Step 2: Connect to WebSocket
    console.log('2️⃣ Connecting to WebSocket...');
    const socket: Socket = io(`${API_URL}/jobs`, {
      query: { userId },
      transports: ['polling', 'websocket'],
      reconnection: true,
    });

    // Setup event listeners
    socket.on('connect', () => {
      console.log(`✅ Connected to WebSocket!`);
      console.log(`   Socket ID: ${socket.id}`);
      console.log(`   Transport: ${socket.io.engine.transport.name}`);
      console.log(`   Connected: ${socket.connected}\n`);
    });

    socket.on('connect_error', (error) => {
      console.error(`❌ Connection Error: ${error.message}\n`);
    });

    socket.on('connected', (data) => {
      console.log('✅ Received connected event:', data, '\n');
    });

    socket.on('error', (error) => {
      console.error(`❌ Socket Error:`, error, '\n');
    });

    socket.on('disconnect', (reason) => {
      console.log(`⚠️  Disconnected: ${reason}\n`);
    });

    // Listen to ALL events for debugging
    socket.onAny((eventName, ...args) => {
      console.log(`📡 Event received: ${eventName}`, args.length > 0 ? args[0] : '');
    });

    // Wait for connection
    await new Promise<void>((resolve) => {
      if (socket.connected) {
        resolve();
      } else {
        socket.once('connect', () => resolve());
      }
    });

    // Step 3: Create a competitor finder job
    console.log('3️⃣ Creating competitor finder job...');
    const jobResponse = await axios.post<JobResponse>(
      `${API_URL}/channel-analytics/competitors/async`,
      {
        channelUrl: 'https://www.youtube.com/@Fireship',
      },
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );

    const jobId = jobResponse.data.data.jobId;
    console.log(`✅ Job created!`);
    console.log(`   Job ID: ${jobId}`);
    console.log(`   Status: ${jobResponse.data.data.status}`);
    console.log(`   Type: ${jobResponse.data.data.type}\n`);

    // Step 4: Listen for job updates
    console.log('4️⃣ Listening for job updates...');
    console.log(`   Waiting for events on job: ${jobId}`);
    console.log(`   Socket connected: ${socket.connected}\n`);

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        console.log('\n⏱️  Timeout reached. Checking job status via REST API...');
        axios.get(`${API_URL}/jobs/${jobId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        }).then((response) => {
          console.log(`   Job Status: ${response.data.data.status}`);
          console.log(`   Progress: ${response.data.data.progress}%`);
          console.log(`   Message: ${response.data.data.progressMessage || 'N/A'}`);
          if (response.data.data.status === 'completed') {
            console.log('\n⚠️  Job completed but WebSocket events were not received!');
            console.log('   This indicates a WebSocket event delivery issue.\n');
          }
        }).catch(() => {});
        reject(new Error('Job did not complete within 90 seconds (no WebSocket events)'));
      }, 90000);

      socket.on('job:update', (data) => {
        if (data.jobId !== jobId) return;
        console.log(`📊 Progress: ${data.progress}% - ${data.message}`);
      });

      socket.on('job:complete', (data) => {
        if (data.jobId !== jobId) return;

        clearTimeout(timeout);
        console.log(`\n✅ Job completed successfully!`);
        console.log(`   Target Channel: ${data.result.targetChannel?.channelName || 'N/A'}`);
        console.log(`   Competitors Found: ${data.result.competitors?.length || 0}`);
        console.log(`   Keywords Extracted: ${data.result.extractedKeywords?.length || 0}`);
        console.log(`   From Cache: ${data.result.fromCache}\n`);

        // Verify via REST API
        console.log('5️⃣ Verifying via REST API...');
        axios.get(`${API_URL}/jobs/${jobId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        }).then((response) => {
          console.log(`✅ REST API verification successful!`);
          console.log(`   Status: ${response.data.data.status}`);
          console.log(`   Progress: ${response.data.data.progress}%\n`);

          socket.disconnect();
          console.log('🎉 All tests passed!\n');
          resolve();
        }).catch((error) => {
          reject(error);
        });
      });

      socket.on('job:failed', (data) => {
        if (data.jobId !== jobId) return;

        clearTimeout(timeout);
        console.error(`\n❌ Job failed!`);
        console.error(`   Error: ${data.error}\n`);
        socket.disconnect();
        reject(new Error(data.error));
      });
    });

  } catch (error: any) {
    if (error.response) {
      console.error(`\n❌ API Error: ${error.response.status}`);
      console.error(`   Message: ${error.response.data.message}\n`);
    } else {
      console.error(`\n❌ Error: ${error.message}\n`);
    }
    throw error;
  }
}

// Run the test
testCompetitorFinderWebSocket()
  .then(() => {
    console.log('✨ Test completed successfully!');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Test failed:', error.message);
    process.exit(1);
  });
