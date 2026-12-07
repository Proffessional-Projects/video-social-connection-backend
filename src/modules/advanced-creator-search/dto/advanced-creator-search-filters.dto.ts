import { ApiProperty } from '@nestjs/swagger';
import {
    IsString,
    IsOptional,
    IsNumber,
    IsEnum,
    Min,
    Max,
    registerDecorator,
    ValidationOptions,
    ValidationArguments,
} from 'class-validator';
import { Type } from 'class-transformer';

// Custom validator to check if min <= max for range filters
function IsLessThanOrEqual(property: string, validationOptions?: ValidationOptions) {
    return function (object: Object, propertyName: string) {
        registerDecorator({
            name: 'isLessThanOrEqual',
            target: object.constructor,
            propertyName: propertyName,
            constraints: [property],
            options: validationOptions,
            validator: {
                validate(value: any, args: ValidationArguments) {
                    const [relatedPropertyName] = args.constraints;
                    const relatedValue = (args.object as any)[relatedPropertyName];
                    if (value === undefined || relatedValue === undefined) return true;
                    return typeof value === 'number' && typeof relatedValue === 'number' && value <= relatedValue;
                },
                defaultMessage(args: ValidationArguments) {
                    const [relatedPropertyName] = args.constraints;
                    return `${args.property} must be less than or equal to ${relatedPropertyName}`;
                },
            },
        });
    };
}

export enum CreatorSortBy {
    AVERAGE_VIEWS = 'average_views',
    SUBSCRIBERS = 'subscribers',
    GROWTH = 'growth',
    LAST_UPLOAD = 'last_upload',
}

export class AdvancedCreatorSearchFiltersDto {
    @ApiProperty({
        description: 'Niche to search for (e.g., Gaming, Technology)',
        example: 'Gaming',
        required: false,
    })
    @IsOptional()
    @IsString()
    niche?: string;

    @ApiProperty({
        description: 'Minimum subscriber count',
        example: 10000,
        required: false,
    })
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    @IsLessThanOrEqual('maxSubscribers', {
        message: 'minSubscribers must be less than or equal to maxSubscribers',
    })
    minSubscribers?: number;

    @ApiProperty({
        description: 'Maximum subscriber count',
        example: 1000000,
        required: false,
    })
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    maxSubscribers?: number;

    @ApiProperty({
        description: 'Minimum average views',
        example: 100000,
        required: false,
    })
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    minAvgViews?: number;

    @ApiProperty({
        description: 'Minimum upload frequency (uploads per day)',
        example: 0.5,
        required: false,
    })
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    minUploadFrequency?: number;

    @ApiProperty({
        description: 'Maximum upload frequency (uploads per day)',
        example: 2,
        required: false,
    })
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    maxUploadFrequency?: number;

    @ApiProperty({
        description: 'Sort by field',
        enum: CreatorSortBy,
        default: CreatorSortBy.AVERAGE_VIEWS,
        required: false,
    })
    @IsOptional()
    @IsEnum(CreatorSortBy)
    sortBy?: CreatorSortBy = CreatorSortBy.AVERAGE_VIEWS;

    @ApiProperty({
        description: 'Maximum number of results to return (1-50)',
        example: 20,
        default: 10,
        required: false,
        minimum: 1,
        maximum: 50,
    })
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(1)
    @Max(50)
    maxResults?: number = 10;
}
