import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import {
  Notification,
  NotificationSchema,
} from 'src/modules/notifications/schemas/notification.schema';
import {
  NotificationReadStatus,
  NotificationReadStatusSchema,
} from 'src/modules/notifications/schemas/notification-read-status.schema';
import { ConfigService } from '@nestjs/config';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      {
        name: NotificationReadStatus.name,
        schema: NotificationReadStatusSchema,
      },
    ]),
  ],
  providers: [NotificationsService, ConfigService],
  controllers: [NotificationsController],
  exports: [NotificationsService],
})
export class NotificationsModule {}
