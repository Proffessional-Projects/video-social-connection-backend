import {
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { BackgroundJobsService } from './background-jobs.service';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpResponse, SerializeHttpError } from 'src/utils/serializer';
import { JobStatusResponseDto, JobListResponseDto } from './dto/job-response.dto';

@Controller('jobs')
@ApiTags('Background Jobs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class BackgroundJobsController {
  constructor(private readonly backgroundJobsService: BackgroundJobsService) {}

  @Get(':jobId')
  @ApiOperation({
    summary: 'Get job status',
    description: 'Returns the current status of a background job. Use this for polling fallback when WebSocket is unavailable.',
  })
  @ApiParam({
    name: 'jobId',
    description: 'The unique identifier of the job',
    example: '507f1f77bcf86cd799439011',
  })
  @ApiResponse({
    status: 200,
    description: 'Job status retrieved successfully',
    type: JobStatusResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Job not found',
  })
  async getJob(
    @GetUser('id') userId: string,
    @Param('jobId') jobId: string,
  ) {
    try {
      const job = await this.backgroundJobsService.getJob(jobId, userId);

      if (!job) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Job not found',
        );
      }

      return SerializeHttpResponse(
        {
          jobId: job._id.toString(),
          type: job.type,
          status: job.status,
          progress: job.progress,
          progressMessage: job.progressMessage,
          result: job.result,
          error: job.error,
          createdAt: job.createdAt,
          startedAt: job.startedAt,
          completedAt: job.completedAt,
        },
        HttpStatus.OK,
        'Job status retrieved',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get()
  @ApiOperation({
    summary: 'Get user jobs',
    description: 'Returns a list of background jobs for the authenticated user.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Maximum number of jobs to return (default: 20)',
    example: 20,
  })
  @ApiQuery({
    name: 'offset',
    required: false,
    type: Number,
    description: 'Number of jobs to skip (default: 0)',
    example: 0,
  })
  @ApiResponse({
    status: 200,
    description: 'Jobs retrieved successfully',
    type: JobListResponseDto,
  })
  async getUserJobs(
    @GetUser('id') userId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    try {
      const parsedLimit = limit ? Math.min(parseInt(limit, 10), 100) : 20;
      const parsedOffset = offset ? parseInt(offset, 10) : 0;

      const { jobs, total } = await this.backgroundJobsService.getUserJobs(
        userId,
        parsedLimit,
        parsedOffset,
      );

      const formattedJobs = jobs.map((job) => ({
        jobId: job._id.toString(),
        type: job.type,
        status: job.status,
        progress: job.progress,
        progressMessage: job.progressMessage,
        error: job.error,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
      }));

      return SerializeHttpResponse(
        {
          jobs: formattedJobs,
          total,
          limit: parsedLimit,
          offset: parsedOffset,
        },
        HttpStatus.OK,
        'Jobs retrieved',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}
