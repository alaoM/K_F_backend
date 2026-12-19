import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

@Injectable()
export class PushNotificationService {
  private readonly logger = new Logger(PushNotificationService.name);

  async sendPush(userId: string, title: string, body: string, data?: Record<string, any>) {
    const webhookUrl = process.env.PUSH_WEBHOOK_URL;
    if (!webhookUrl) {
      this.logger.debug(
        `Push provider not configured (PUSH_WEBHOOK_URL unset); skipping push for user ${userId}: [${title}]`,
      );
      return { success: false, skipped: true };
    }

    try {
      await axios.post(
        webhookUrl,
        { userId, title, body, data },
        {
          headers: process.env.PUSH_WEBHOOK_SECRET
            ? { Authorization: `Bearer ${process.env.PUSH_WEBHOOK_SECRET}` }
            : undefined,
          timeout: 5000,
        },
      );
      return { success: true };
    } catch (error: any) {
      this.logger.warn(`Push dispatch failed for user ${userId}: ${error?.message}`);
      return { success: false };
    }
  }
}
