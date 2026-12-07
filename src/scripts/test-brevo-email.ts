import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { BrevoMailService } from '../modules/email/brevo-email.service';

/**
 * Test script to send a test email via Brevo.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register src/scripts/test-brevo-email.ts
 *
 * Or add to package.json scripts:
 *   "test:email": "ts-node -r tsconfig-paths/register src/scripts/test-brevo-email.ts"
 *
 * This will send a test email from the configured BREVO_SENDER_EMAIL
 * to the configured recipient below.
 */

async function sendTestEmail() {
  console.log('Starting Brevo email test...\n');

  const app = await NestFactory.createApplicationContext(AppModule);

  try {
    const brevoMailService = app.get(BrevoMailService);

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

    console.log(`Sending test email to: ${toEmail}`);
    console.log(`Subject: ${subject}\n`);

    const response = await brevoMailService.sendEmail(
      toEmail,
      subject,
      bodyHtml,
      bodyText,
    );

    if (response) {
      console.log('✓ Email sent successfully!');
      console.log(`Message ID: ${response.messageId ?? 'N/A'}`);
      console.log(`\nCheck your inbox at ${toEmail}`);
      console.log('(Note: Check spam folder if not received within a few minutes)');
    } else {
      console.error('✗ Failed to send email');
      console.error('Check the error logs above for details');
      process.exit(1);
    }
  } catch (error) {
    console.error('Error sending test email:', error);
    throw error;
  } finally {
    await app.close();
  }
}

sendTestEmail()
  .then(() => {
    console.log('\nTest completed successfully!');
    process.exit(0);
  })
  .catch((error) => {
    console.error('\nTest failed:', error.message);
    process.exit(1);
  });
