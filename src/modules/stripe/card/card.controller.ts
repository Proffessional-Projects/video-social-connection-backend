import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Body,
  Param,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { CardService } from './card.service';
import { AddCardDto } from './dto/add-card.dto';
import { CardDocument } from './schemas/card.schema';
import { SerializeHttpResponse, SuccessResponse } from 'src/utils/serializer';
import { STRIPE_SUCCESS } from 'src/constants/api-response/stripe.response';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';

@ApiTags('Stripe Cards')
@Controller('stripe/cards')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class CardController {
  constructor(private readonly cardService: CardService) {}

  @Post()
  @ApiOperation({ summary: 'Add a new card for the current user' })
  async addCard(
    @Body() addCardDto: AddCardDto,
    @GetUser('id') userId: string,
  ): Promise<SuccessResponse<CardDocument>> {
    return this.cardService.addCard(userId, addCardDto);
  }

  @Get()
  @ApiOperation({ summary: 'Get cards for current user' })
  async getCards(
    @GetUser('id') userId: string,
  ): Promise<SuccessResponse<CardDocument[]>> {
    return this.cardService.getCards(userId);
  }

  // TODO: Add proper admin role guard before enabling this endpoint
  // @Get('all')
  // @ApiOperation({ summary: 'Get all cards for all users (admin only)' })
  // async getAllCards(): Promise<SuccessResponse<CardDocument[]>> {
  //   return this.cardService.getAllCards();
  // }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a card' })
  async deleteCard(
    @Param('id') cardId: string,
    @GetUser('id') userId: string,
  ) {
    await this.cardService.deleteCard(userId, cardId);
    return SerializeHttpResponse(
      null,
      HttpStatus.OK,
      STRIPE_SUCCESS.CARD_DELETED,
    );
  }

  @Patch(':id/default')
  @ApiOperation({ summary: 'Set a card as default' })
  async setDefaultCard(
    @Param('id') cardId: string,
    @GetUser('id') userId: string,
  ): Promise<SuccessResponse<CardDocument>> {
    return this.cardService.setDefaultCard(userId, cardId);
  }
}
