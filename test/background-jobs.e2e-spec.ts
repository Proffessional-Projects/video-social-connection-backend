import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { AppModule } from '../src/app.module';

/**
 * E2E Tests for Background Jobs WebSocket
 *
 * Tests the complete flow:
 * 1. User authentication
 * 2. WebSocket connection to /jobs namespace
 * 3. Creating background jobs (semantic search & competitor finder)
 * 4. Receiving real-time progress updates via WebSocket
 * 5. Job completion verification
 */
describe('Background Jobs WebSocket (e2e)', () => {
  let app: INestApplication;
  let socket: Socket;
  let accessToken: string;
  let userId: string;
  let baseUrl: string;

  // Test credentials
  const credentials = {
    emailOrUsername: 'manzar1',
    password: 'Manzar123!',
  };

  beforeAll(async () => {
    // Create testing module
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    await app.listen(0); // Listen on random available port

    // Get the actual server address
    const server = app.getHttpServer();
    const address = server.address();
    const port = typeof address === 'string' ? address : address.port;
    baseUrl = `http://localhost:${port}`;

    console.log(`Test server running on: ${baseUrl}`);
  });

  afterAll(async () => {
    if (socket) {
      socket.disconnect();
    }
    await app.close();
  });

  describe('Authentication', () => {
    it('should login successfully and get access token', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send(credentials)
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data).toHaveProperty('token');

      accessToken = response.body.data.token;

      // Decode JWT to get userId (simple base64 decode)
      const payload = JSON.parse(
        Buffer.from(accessToken.split('.')[1], 'base64').toString()
      );
      userId = payload.sub;

      expect(userId).toBeDefined();
      console.log(`✅ Logged in as user: ${userId}`);
    });

    it('should have valid credentials stored', () => {
      expect(accessToken).toBeDefined();
      expect(userId).toBeDefined();
    });
  });

  describe('WebSocket Connection', () => {
    it('should connect to /jobs namespace successfully', (done) => {
      socket = io(`${baseUrl}/jobs`, {
        query: { userId },
        transports: ['websocket', 'polling'],
        reconnection: false,
        timeout: 5000,
      });

      socket.on('connect', () => {
        console.log(`✅ Connected to WebSocket with ID: ${socket.id}`);
        expect(socket.connected).toBe(true);
        done();
      });

      socket.on('connect_error', (error) => {
        done(new Error(`WebSocket connection failed: ${error.message}`));
      });

      socket.on('connected', (data) => {
        console.log('✅ Received connected event:', data);
        expect(data.userId).toBe(userId);
      });
    }, 10000);

    it('should reject connection with invalid userId', (done) => {
      const invalidSocket = io(`${baseUrl}/jobs`, {
        query: { userId: 'invalid-user-id' },
        transports: ['websocket'],
        reconnection: false,
        timeout: 3000,
      });

      invalidSocket.on('connect', () => {
        invalidSocket.disconnect();
        done(new Error('Should not connect with invalid userId'));
      });

      invalidSocket.on('error', (error: any) => {
        console.log('✅ Correctly rejected invalid userId:', error.message);
        expect(error.code).toBe('INVALID_USER_ID');
        invalidSocket.disconnect();
        done();
      });

      invalidSocket.on('disconnect', () => {
        invalidSocket.disconnect();
        done();
      });
    }, 10000);
  });

  describe('Semantic Search Background Job', () => {
    let jobId: string;

    it('should create a semantic search job', async () => {
      const response = await request(app.getHttpServer())
        .post('/viral-content/semantic-search/async')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          query: 'fitness motivation workout',
          platforms: ['tiktok'],
          limit: 10,
        })
        .expect(202);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data).toHaveProperty('jobId');
      expect(response.body.data.status).toBe('pending');
      expect(response.body.data.type).toBe('semantic_search');

      jobId = response.body.data.jobId;
      console.log(`✅ Created semantic search job: ${jobId}`);
    });

    it('should receive WebSocket updates for the job', (done) => {
      if (!socket || !socket.connected) {
        return done(new Error('Socket not connected'));
      }

      const updates: any[] = [];
      let completed = false;

      // Listen for progress updates
      socket.on('job:update', (data) => {
        console.log(`📊 Progress update: ${data.progress}% - ${data.message}`);
        expect(data.jobId).toBe(jobId);
        expect(data.progress).toBeGreaterThanOrEqual(0);
        expect(data.progress).toBeLessThanOrEqual(100);
        updates.push(data);
      });

      // Listen for completion
      socket.on('job:complete', (data) => {
        if (data.jobId !== jobId) return;

        console.log(`✅ Job completed with ${data.result.results?.length || 0} results`);
        expect(data.jobId).toBe(jobId);
        expect(data.type).toBe('semantic_search');
        expect(data.result).toHaveProperty('results');
        expect(updates.length).toBeGreaterThan(0); // Should have received progress updates
        completed = true;
        done();
      });

      // Listen for failures
      socket.on('job:failed', (data) => {
        if (data.jobId !== jobId) return;
        console.error('❌ Job failed:', data.error);
        done(new Error(`Job failed: ${data.error}`));
      });

      // Timeout after 60 seconds
      setTimeout(() => {
        if (!completed) {
          done(new Error('Job did not complete within 60 seconds'));
        }
      }, 60000);
    }, 65000); // 65 second timeout for test

    it('should be able to retrieve job status via REST API', async () => {
      const response = await request(app.getHttpServer())
        .get(`/jobs/${jobId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.data).toHaveProperty('jobId', jobId);
      expect(response.body.data.status).toBe('completed');
      expect(response.body.data).toHaveProperty('result');
      console.log(`✅ Retrieved job status via REST: ${response.body.data.status}`);
    });
  });

  describe('Competitor Finder Background Job', () => {
    let jobId: string;

    it('should create a competitor finder job', async () => {
      const response = await request(app.getHttpServer())
        .post('/channel-analytics/competitors/async')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          channelUrl: 'https://www.youtube.com/@MrBeast',
        })
        .expect(202);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data).toHaveProperty('jobId');
      expect(response.body.data.status).toBe('pending');
      expect(response.body.data.type).toBe('competitor_finder');

      jobId = response.body.data.jobId;
      console.log(`✅ Created competitor finder job: ${jobId}`);
    });

    it('should receive WebSocket updates for competitor finder job', (done) => {
      if (!socket || !socket.connected) {
        return done(new Error('Socket not connected'));
      }

      const updates: any[] = [];
      let completed = false;

      socket.on('job:update', (data) => {
        if (data.jobId !== jobId) return;
        console.log(`📊 Competitor finder progress: ${data.progress}% - ${data.message}`);
        expect(data.progress).toBeGreaterThanOrEqual(0);
        expect(data.progress).toBeLessThanOrEqual(100);
        updates.push(data);
      });

      socket.on('job:complete', (data) => {
        if (data.jobId !== jobId) return;

        console.log(`✅ Competitor analysis completed`);
        expect(data.jobId).toBe(jobId);
        expect(data.type).toBe('competitor_finder');
        expect(data.result).toHaveProperty('competitors');
        expect(data.result).toHaveProperty('targetChannel');
        expect(updates.length).toBeGreaterThan(0);
        completed = true;
        done();
      });

      socket.on('job:failed', (data) => {
        if (data.jobId !== jobId) return;
        console.error('❌ Competitor finder job failed:', data.error);
        done(new Error(`Job failed: ${data.error}`));
      });

      setTimeout(() => {
        if (!completed) {
          done(new Error('Competitor finder job did not complete within 90 seconds'));
        }
      }, 90000);
    }, 95000);

    it('should retrieve competitor finder results via REST API', async () => {
      const response = await request(app.getHttpServer())
        .get(`/jobs/${jobId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.data).toHaveProperty('jobId', jobId);
      expect(response.body.data.status).toBe('completed');
      expect(response.body.data.result).toHaveProperty('competitors');
      console.log(`✅ Retrieved competitor finder results via REST`);
    });
  });

  describe('Job Listing', () => {
    it('should list user jobs', async () => {
      const response = await request(app.getHttpServer())
        .get('/jobs')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.data).toHaveProperty('jobs');
      expect(response.body.data).toHaveProperty('total');
      expect(Array.isArray(response.body.data.jobs)).toBe(true);
      expect(response.body.data.total).toBeGreaterThanOrEqual(2); // At least 2 jobs created

      console.log(`✅ Retrieved ${response.body.data.total} total jobs`);
    });

    it('should support pagination', async () => {
      const response = await request(app.getHttpServer())
        .get('/jobs?limit=1&offset=0')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.data.jobs).toHaveLength(1);
      expect(response.body.data.limit).toBe(1);
      console.log(`✅ Pagination working correctly`);
    });
  });

  describe('WebSocket Reconnection', () => {
    it('should handle reconnection gracefully', (done) => {
      const reconnectSocket = io(`${baseUrl}/jobs`, {
        query: { userId },
        transports: ['websocket'],
        reconnection: true,
        reconnectionAttempts: 3,
        reconnectionDelay: 1000,
      });

      let connectCount = 0;

      reconnectSocket.on('connect', () => {
        connectCount++;
        console.log(`✅ Connection attempt ${connectCount}`);

        if (connectCount === 1) {
          // Disconnect to test reconnection
          reconnectSocket.disconnect();
          setTimeout(() => reconnectSocket.connect(), 500);
        } else if (connectCount === 2) {
          // Reconnection successful
          expect(connectCount).toBe(2);
          reconnectSocket.disconnect();
          done();
        }
      });

      reconnectSocket.on('connect_error', (error) => {
        done(new Error(`Reconnection failed: ${error.message}`));
      });
    }, 15000);
  });

  describe('Error Handling', () => {
    it('should handle job not found', async () => {
      const fakeJobId = '507f1f77bcf86cd799439011';
      await request(app.getHttpServer())
        .get(`/jobs/${fakeJobId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(404);

      console.log(`✅ Correctly returned 404 for non-existent job`);
    });

    it('should require authentication', async () => {
      await request(app.getHttpServer())
        .get('/jobs')
        .expect(401);

      console.log(`✅ Correctly required authentication`);
    });

    it('should validate request body for semantic search', async () => {
      const response = await request(app.getHttpServer())
        .post('/viral-content/semantic-search/async')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          // Missing required 'query' field
          platforms: ['tiktok'],
        })
        .expect(400);

      console.log(`✅ Correctly validated request body`);
    });
  });
});
