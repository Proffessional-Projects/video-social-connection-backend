import { Controller, Post } from '@nestjs/common';

import { BrevoMailService } from './brevo-email.service';

@Controller('email')
export class EmailController {
  constructor(private readonly brevoMailService: BrevoMailService) {}

  @Post('test')
  async sendTestEmail() {
    const toEmail = 'manzar@geeksofkolachi.com';

    const subject = 'Test Email from vids.so Backend (Brevo)';
    const bodyText =
      'This is a test email sent from the vids.so NestJS backend using Brevo.';
    const bodyHtml = `
      <html>
        <head>
          <style>
            body {
              font-family: Arial, sans-serif;
              line-height: 1.6;
              color: #333;
            }
            .container {
              max-width: 600px;
              margin: 0 auto;
              padding: 20px;
              background-color: #f4f4f4;
            }
            .content {
              background-color: white;
              padding: 30px;
              border-radius: 8px;
            }
            h1 {
              color: #4a5568;
            }
            .info {
              background-color: #edf2f7;
              padding: 15px;
              border-radius: 5px;
              margin: 20px 0;
            }
            .success {
              color: #38a169;
              font-weight: bold;
            }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="content">
              <h1>🎉 Brevo Email Test</h1>
              <p>This is a test email sent from the <strong>vids.so</strong> NestJS backend.</p>

              <div class="info">
                <p><strong>Service:</strong> Brevo (Transactional Email)</p>
                <p><strong>Sent to:</strong> ${toEmail}</p>
                <p><strong>Timestamp:</strong> ${new Date().toISOString()}</p>
              </div>

              <p class="success">✓ If you're reading this, Brevo is configured correctly!</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const response = await this.brevoMailService.sendEmail(
      toEmail,
      subject,
      bodyHtml,
      bodyText,
    );

    if (!response) {
      return { success: false };
    }

    return { success: true, response };
  }
}
