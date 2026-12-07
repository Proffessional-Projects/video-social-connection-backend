import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Types } from 'mongoose';
import { JOB_EVENTS } from './constants/events';
import {
  JobUpdatePayload,
  JobCompletePayload,
  JobFailedPayload,
} from './dto/job-response.dto';

/**
 * Background Jobs WebSocket Gateway
 *
 * This gateway handles real-time job progress updates via Socket.IO.
 *
 * Connection Setup:
 * Clients should connect with userId in query parameter:
 * ```typescript
 * const socket = io('http://localhost:8080/jobs', {
 *   query: { userId: 'user-id-here' }
 * });
 * ```
 *
 * Events:
 * - job:update - Sent when job progress updates
 * - job:complete - Sent when job completes successfully
 * - job:failed - Sent when job fails
 */
@WebSocketGateway({
  cors: {
    origin: '*',
    credentials: true,
  },
  namespace: '/jobs',
  transports: ['websocket', 'polling'],
})
@Injectable()
export class BackgroundJobsGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(BackgroundJobsGateway.name);

  /**
   * Map to store active socket connections by userId
   * Key: userId (string)
   * Value: Set of socket IDs for that user
   */
  private readonly userSockets = new Map<string, Set<string>>();

  /**
   * Map to store socket to user mapping
   * Key: socketId (string)
   * Value: userId (string)
   */
  private readonly socketToUser = new Map<string, string>();

  /**
   * Handle client connection
   */
  async handleConnection(client: Socket) {
    try {
      const userId = client.handshake.query.userId as string;

      if (!userId || !Types.ObjectId.isValid(userId)) {
        this.logger.warn(
          `Invalid userId provided: ${userId} for socket ${client.id}`,
        );
        client.emit(JOB_EVENTS.ERROR, {
          message: 'Invalid user ID. Please provide a valid userId in query parameters.',
          code: 'INVALID_USER_ID',
        });
        client.disconnect();
        return;
      }

      // Store socket connection
      if (!this.userSockets.has(userId)) {
        this.userSockets.set(userId, new Set());
      }
      this.userSockets.get(userId)!.add(client.id);
      this.socketToUser.set(client.id, userId);

      // Store userId in socket data
      client.data.userId = userId;

      // Join user-specific room for targeted updates
      const userRoom = `user:${userId}`;
      await client.join(userRoom);

      this.logger.log(`User ${userId} connected to /jobs namespace (socket ${client.id})`);

      // Emit connection confirmation
      client.emit(JOB_EVENTS.CONNECTED, {
        userId,
        socketId: client.id,
        message: 'Connected to background jobs WebSocket',
      });
    } catch (error) {
      this.logger.error(`Error handling connection: ${error}`);
      client.emit(JOB_EVENTS.ERROR, {
        message: 'Connection error occurred',
        code: 'CONNECTION_ERROR',
      });
      client.disconnect();
    }
  }

  /**
   * Handle client disconnection
   */
  async handleDisconnect(client: Socket) {
    try {
      const userId = client.data.userId || this.socketToUser.get(client.id);

      if (userId) {
        const userSockets = this.userSockets.get(userId);
        if (userSockets) {
          userSockets.delete(client.id);
          if (userSockets.size === 0) {
            this.userSockets.delete(userId);
          }
        }
      }

      this.socketToUser.delete(client.id);
      this.logger.log(`User ${userId || 'unknown'} disconnected from /jobs (socket ${client.id})`);
    } catch (error) {
      this.logger.error(`Error handling disconnection: ${error}`);
    }
  }

  /**
   * Handle subscription to specific job updates
   * Clients can optionally subscribe to specific job IDs
   */
  @SubscribeMessage(JOB_EVENTS.SUBSCRIBE)
  async handleSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { jobId: string },
  ) {
    try {
      const userId = client.data.userId;

      if (!userId) {
        client.emit(JOB_EVENTS.ERROR, {
          message: 'User not authenticated',
          code: 'UNAUTHORIZED',
        });
        return;
      }

      if (!payload.jobId || !Types.ObjectId.isValid(payload.jobId)) {
        client.emit(JOB_EVENTS.ERROR, {
          message: 'Invalid job ID',
          code: 'INVALID_JOB_ID',
        });
        return;
      }

      // Join job-specific room
      const jobRoom = `job:${payload.jobId}`;
      await client.join(jobRoom);

      this.logger.log(`User ${userId} subscribed to job ${payload.jobId}`);

      client.emit('subscribed', { jobId: payload.jobId });
    } catch (error) {
      this.logger.error(`Error in handleSubscribe: ${error}`);
      client.emit(JOB_EVENTS.ERROR, {
        message: 'Failed to subscribe to job',
        code: 'SUBSCRIBE_ERROR',
      });
    }
  }

  /**
   * Emit job progress update to user
   */
  emitJobUpdate(userId: string, payload: JobUpdatePayload) {
    const userRoom = `user:${userId}`;
    const jobRoom = `job:${payload.jobId}`;

    this.server.to(userRoom).to(jobRoom).emit(JOB_EVENTS.JOB_UPDATE, payload);
    this.logger.debug(`Emitted job update for job ${payload.jobId} to user ${userId}`);
  }

  /**
   * Emit job completion to user
   */
  emitJobComplete(userId: string, payload: JobCompletePayload) {
    const userRoom = `user:${userId}`;
    const jobRoom = `job:${payload.jobId}`;

    this.server.to(userRoom).to(jobRoom).emit(JOB_EVENTS.JOB_COMPLETE, payload);
    this.logger.log(`Emitted job complete for job ${payload.jobId} to user ${userId}`);
  }

  /**
   * Emit job failure to user
   */
  emitJobFailed(userId: string, payload: JobFailedPayload) {
    const userRoom = `user:${userId}`;
    const jobRoom = `job:${payload.jobId}`;

    this.server.to(userRoom).to(jobRoom).emit(JOB_EVENTS.JOB_FAILED, payload);
    this.logger.log(`Emitted job failed for job ${payload.jobId} to user ${userId}`);
  }

  /**
   * Check if a user is connected
   */
  isUserConnected(userId: string): boolean {
    const sockets = this.userSockets.get(userId);
    return sockets ? sockets.size > 0 : false;
  }

  /**
   * Cleanup on module destroy
   */
  onModuleDestroy() {
    this.userSockets.clear();
    this.socketToUser.clear();
    this.logger.log('Background jobs gateway cleaned up');
  }
}
