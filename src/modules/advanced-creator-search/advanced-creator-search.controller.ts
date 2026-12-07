import { Controller, Get, Query, UseGuards, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { AdvancedCreatorSearchService } from './advanced-creator-search.service';
import { AdvancedCreatorSearchFiltersDto, CreatorSortBy } from './dto/advanced-creator-search-filters.dto';
import { FeatureLimitsService } from '../stripe/subscription/services/feature-limits.service';
import { SerializeHttpError } from 'src/utils/serializer';

@ApiTags('Advanced Creator Search')
@Controller('advanced-creator-search')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class AdvancedCreatorSearchController {
    constructor(
        private readonly advancedCreatorSearchService: AdvancedCreatorSearchService,
        private readonly featureLimitsService: FeatureLimitsService,
    ) { }

    @Get()
    @ApiOperation({ summary: 'Search and filter YouTube creators in real-time' })
    @ApiResponse({
        status: 200,
        description: 'Returns creators matching filters with metadata',
        schema: {
            properties: {
                data: {
                    type: 'object',
                    properties: {
                        creators: {
                            type: 'array',
                            description: 'Array of creators matching the filters',
                        },
                        totalFound: {
                            type: 'number',
                            description: 'Number of creators returned after filtering',
                        },
                        totalProcessed: {
                            type: 'number',
                            description: 'Total number of channels successfully processed',
                        },
                        errors: {
                            type: 'array',
                            description: 'Channels that failed to process (if any)',
                        },
                    },
                },
                status: { type: 'number' },
                message: { type: 'string' },
            },
        },
    })
    async searchCreators(
        @GetUser('id') userId: string,
        @Query() filters: AdvancedCreatorSearchFiltersDto,
    ) {
        const check = await this.featureLimitsService.canUseAdvancedSearch();
        return SerializeHttpError(
            { feature: 'advancedSearch' },
            HttpStatus.FORBIDDEN,
            check.reason || 'Advanced Search is not available on any plan',
        );
    }
}
