import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUrl } from 'class-validator';

export class FindCompetitorsDto {
    @ApiProperty({
        description: 'YouTube channel URL',
        example: 'https://www.youtube.com/@channelname',
    })
    @IsString()
    @IsUrl()
    channelUrl: string;
}
