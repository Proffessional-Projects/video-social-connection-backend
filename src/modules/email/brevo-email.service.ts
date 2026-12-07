import * as fs from 'fs';
import * as path from 'path';
import axios from 'axios';
import * as Handlebars from 'handlebars';
import { ConfigService } from '@nestjs/config';
import { Injectable, Logger } from '@nestjs/common';

import { CONFIG } from 'src/constants/config.constant';

@Injectable()
export class BrevoMailService {
  private readonly logger = new Logger(BrevoMailService.name);
  private readonly apiKey: string;
  private readonly senderEmail: string;
  private readonly senderName: string;

  constructor(private readonly configService: ConfigService) {
    this.apiKey =
      this.configService.get<string>(CONFIG.BREVO_API_KEY)?.trim() ?? '';
    this.senderEmail =
      this.configService
        .get<string>(CONFIG.BREVO_SENDER_EMAIL)
        ?.trim()
        .replace(/\r/g, '') ??
      this.configService
        .get<string>(CONFIG.SENDER_EMAIL)
        ?.trim()
        .replace(/\r/g, '') ??
      '';
    this.senderName =
      this.configService.get<string>(CONFIG.BREVO_SENDER_NAME)?.trim() ||
      'vids.so';
  }

  private maskEmail(email: string) {
    const [localPart, domainPart] = email.split('@');
    if (!localPart || !domainPart) return email;
    const maskedLocal =
      localPart.length <= 2
        ? `${localPart.charAt(0)}***`
        : `${localPart.slice(0, 2)}***`;
    return `${maskedLocal}@${domainPart}`;
  }

  async loadTemplate(templateName: string, context: Record<string, any>) {
    const filePath = path.resolve(`src/email-templates/${templateName}.hbs`);
    const templateSource = fs.readFileSync(filePath, 'utf-8');
    const template = Handlebars.compile(templateSource);
    return template(context);
  }

  async sendEmail(
    to: string,
    subject: string,
    bodyHtml = '',
    bodyText?: string,
  ) {
    const recipient = to?.trim().replace(/\r/g, '');

    if (!recipient) {
      this.logger.error('Recipient email is missing. Email not sent.');
      return null;
    }

    if (!this.apiKey) {
      this.logger.error('BREVO_API_KEY is missing. Email not sent.');
      return null;
    }

    if (!this.senderEmail) {
      this.logger.error('BREVO_SENDER_EMAIL is missing. Email not sent.');
      return null;
    }

    try {
      const payload = {
        sender: {
          email: this.senderEmail,
          name: this.senderName,
        },
        to: [{ email: recipient }],
        subject,
        htmlContent: bodyHtml,
        textContent: bodyText,
      };

      const response = await axios.post(
        'https://api.brevo.com/v3/smtp/email',
        payload,
        {
          headers: {
            'api-key': this.apiKey,
            'content-type': 'application/json',
          },
          timeout: 15000,
        },
      );

      if (!response.data?.messageId) {
        const responseBody =
          typeof response.data === 'string'
            ? response.data
            : JSON.stringify(response.data ?? {});

        this.logger.error(
          `Brevo response missing messageId for to=${this.maskEmail(
            recipient,
          )}, from=${this.senderEmail}`,
          responseBody,
        );
        return null;
      }

      this.logger.log(
        `Brevo accepted email request. messageId=${response.data.messageId}, to=${this.maskEmail(
          recipient,
        )}, from=${this.senderEmail}`,
      );

      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status ?? 'N/A';
        const responseBody = (() => {
          const data = error.response?.data;
          if (!data) return 'No response body';
          if (typeof data === 'string') return data;
          try {
            return JSON.stringify(data);
          } catch {
            return 'Response body is not serializable';
          }
        })();

        this.logger.error(
          `Brevo send failed. status=${status}, to=${this.maskEmail(
            recipient,
          )}, from=${this.senderEmail}, error=${error.message}`,
          responseBody,
        );
      } else {
        const message =
          error instanceof Error ? error.message : 'Unknown Brevo error';
        const stack = error instanceof Error ? error.stack : String(error);
        this.logger.error(
          `Unexpected error while sending Brevo email: ${message}`,
          stack,
        );
      }

      return null;
    }
  }
}
