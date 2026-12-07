import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty } from 'class-validator';

export class ToggleSaveVideoDto {
    @ApiProperty({
        description: 'Whether the video should be saved (true) or unsaved (false)',
        example: true,
    })
    @IsNotEmpty()
    @IsBoolean()
    isSaved: boolean;
}
