import {
  Controller,
  Sse,
  MessageEvent,
  Param,
  Get,
  Query,
  Res,
  UseGuards,
  Patch,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { Response } from 'express';
import { Observable } from 'rxjs';
import { NotificationsService } from './notifications.service';
import { GetNotificationsDto } from './dto/get-notifications.dto';
import { NOTIFICATION_ROUTES } from './constants/routes';
import { GetUser } from 'src/decorator/user.decorator';

@Controller(NOTIFICATION_ROUTES.BASE)
@ApiBearerAuth()
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  // Each client connects here with their userId
  @Sse(NOTIFICATION_ROUTES.STREAM)
  stream(@Param('userId') userId: string): Observable<MessageEvent> {
    return this.notificationsService.subscribe(userId);
  }

  @Get(NOTIFICATION_ROUTES.USER)
  async getUserNotifications(
    @GetUser('userId') userId: string,
    @Query() getNotificationsDto: GetNotificationsDto,
    @Res() res: Response,
  ) {
    const { page = 1, limit = 10 } = getNotificationsDto;
    const response = await this.notificationsService.getUserNotifications(
      userId,
      page,
      limit,
    );
    return res.status(response.status).json(response);
  }

  @Patch(NOTIFICATION_ROUTES.MARK_ALL_AS_READ)
  async markAllNotificationsAsRead(
    @GetUser('userId') userId: string,
    @Res() res: Response,
  ) {
    const response = await this.notificationsService.markAllAsRead(userId);
    return res.status(response.status).json(response);
  }

  @Get(NOTIFICATION_ROUTES.UNREAD_COUNT)
  @ApiOperation({
    summary: 'Get unread notifications count',
    description:
      'Returns the count of all unread notifications for the authenticated user',
  })
  async getUnreadCount(
    @GetUser('userId') userId: string,
    @Res() res: Response,
  ) {
    const response = await this.notificationsService.getUnreadCount(userId);
    return res.status(response.status).json(response);
  }
}
