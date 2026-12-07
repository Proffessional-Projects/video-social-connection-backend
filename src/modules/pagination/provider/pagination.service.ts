import { Injectable } from '@nestjs/common';
import { PaginationDto } from '../dto/pagination.dto';
import { Model, PipelineStage } from 'mongoose';
import { Paginated } from '../interface/paginated';

/**
 * Service to handle pagination for Mongoose queries.
 * Supports both simple filter objects and complex aggregation pipelines.
 */
@Injectable()
export class PaginationProvider {
  public async paginateQuery<T = any>(
    paginationQuery: PaginationDto,
    model: Model<T>,
    filters: Record<string, any> = {},
    pipeline?: PipelineStage[],
  ): Promise<Paginated<T>> {
    // Default to page 1 and limit 10 if not provided
    const page = paginationQuery.page ?? 1;
    const limit = paginationQuery.limit ?? 10;
    const skip = (page - 1) * limit; // Calculate skip for pagination

    let results: any[] = []; // Initialize results array
    let totalItems = 0; // Initialize total items count

    if (pipeline && pipeline.length > 0) {
      // Handle aggregation pipeline
      const countPipeline = [...pipeline, { $count: 'total' }];
      const countResult = await model.aggregate(countPipeline);
      totalItems = countResult.length > 0 ? countResult[0].total : 0;

      // Add pagination stages to pipeline
      const paginatedPipeline: PipelineStage[] = [
        ...pipeline,
        { $sort: { views: -1, fetchedAt: -1 } },
        { $skip: skip },
        { $limit: limit },
      ];

      results = await model.aggregate(paginatedPipeline);
    } else {
      // Handle simple query
      totalItems = await model.countDocuments(filters);
      results = await model
        .find(filters)
        .sort({ views: -1, fetchedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean();
    }

    // Prepare pagination metadata
    const itemsPerPage = limit;
    const currentPage = page;
    const totalPages = Math.ceil(totalItems / limit); // Calculate total pages

    // Return structured response with data and metadata
    return {
      data: results,
      meta: {
        itemsPerPage,
        totalItems,
        currentPage,
        totalPages,
      },
    };
  }
}
