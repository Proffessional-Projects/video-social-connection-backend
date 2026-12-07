# Email Module - API Usage

## Service Usage

This module provides email service functionality. It's typically used internally by other modules.

### Send Email

```typescript
import { BrevoMailService } from './modules/email/brevo-email.service';

// Inject service
constructor(private readonly emailService: BrevoMailService) {}

// Send email
await this.emailService.sendEmail(
  'recipient@example.com',
  'Welcome',
  '<h1>Welcome to our platform</h1>'
);
```

**Parameters:**
- `to`: string (required) - Recipient email address
- `subject`: string (required) - Email subject
- `html`: string (required) - HTML email content

### Load Template

```typescript
const html = await this.emailService.loadTemplate('welcome', {
  name: 'John Doe',
  activationLink: 'https://example.com/activate'
});
```

**Parameters:**
- `templateName`: string (required) - Template file name (without .hbs extension)
- `context`: object (required) - Template variables
