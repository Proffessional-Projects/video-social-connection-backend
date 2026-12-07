import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BackgroundJobStatus, BackgroundJobType } from '../schemas/background-job.schema';

export class JobCreatedResponseDto {
  @ApiProperty({
    description: 'The unique identifier of the created job',
    example: '507f1f77bcf86cd799439011',
  })
  jobId: string;

  @ApiProperty({
    description: 'The current status of the job',
    enum: BackgroundJobStatus,
    example: BackgroundJobStatus.PENDING,
  })
  status: BackgroundJobStatus;

  @ApiProperty({
    description: 'The type of job',
    enum: BackgroundJobType,
    example: BackgroundJobType.SEMANTIC_SEARCH,
  })
  type: BackgroundJobType;

  @ApiProperty({
    description: 'Message about the job creation',
    example: 'Job created successfully. Connect to WebSocket for real-time updates.',
  })
  message: string;

  @ApiPropertyOptional({
    description: 'WebSocket namespace to connect for updates',
    example: '/jobs',
  })
  wsNamespace?: string;
}

export class JobStatusResponseDto {
  @ApiProperty({
    description: 'The unique identifier of the job',
    example: '507f1f77bcf86cd799439011',
  })
  jobId: string;

  @ApiProperty({
    description: 'The type of job',
    enum: BackgroundJobType,
  })
  type: BackgroundJobType;

  @ApiProperty({
    description: 'The current status of the job',
    enum: BackgroundJobStatus,
  })
  status: BackgroundJobStatus;

  @ApiProperty({
    description: 'Progress percentage (0-100)',
    example: 75,
  })
  progress: number;

  @ApiPropertyOptional({
    description: 'Current progress message',
    example: 'Fetching YouTube content...',
  })
  progressMessage?: string;

  @ApiPropertyOptional({
    description: 'The result of the completed job',
    type: Object,
  })
  result?: Record<string, any>;

  @ApiPropertyOptional({
    description: 'Error message if the job failed',
    example: 'Rate limit exceeded',
  })
  error?: string;

  @ApiProperty({
    description: 'When the job was created',
    example: '2026-02-04T10:00:00.000Z',
  })
  createdAt: Date;

  @ApiPropertyOptional({
    description: 'When the job started processing',
    example: '2026-02-04T10:00:01.000Z',
  })
  startedAt?: Date;

  @ApiPropertyOptional({
    description: 'When the job completed',
    example: '2026-02-04T10:00:30.000Z',
  })
  completedAt?: Date;
}

export class JobListResponseDto {
  @ApiProperty({
    description: 'List of jobs for the user',
    type: [JobStatusResponseDto],
  })
  jobs: JobStatusResponseDto[];

  @ApiProperty({
    description: 'Total number of jobs',
    example: 10,
  })
  total: number;
}

// WebSocket event payloads
export interface JobUpdatePayload {
  jobId: string;
  status: BackgroundJobStatus;
  progress: number;
  message?: string;
}

export interface JobCompletePayload {
  jobId: string;
  type: BackgroundJobType;
  result: Record<string, any>;
}

export interface JobFailedPayload {
  jobId: string;
  type: BackgroundJobType;
  error: string;
}
