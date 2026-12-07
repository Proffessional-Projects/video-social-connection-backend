# PayPal Webhook Module - API Usage

## Endpoint

### Handle Webhook Events
```http
POST /paypal/webhooks
Content-Type: application/json
PayPal-Transmission-Id: <transmission-id>
PayPal-Transmission-Time: <timestamp>
PayPal-Transmission-Sig: <signature>
PayPal-Cert-Url: <cert-url>
PayPal-Auth-Algo: <auth-algo>
```

**Note:** This endpoint is called by PayPal, not by your application directly.

**Handled Events:**
- `CHECKOUT.ORDER.APPROVED` - Order approved by buyer
- `BILLING.SUBSCRIPTION.ACTIVATED` - Subscription activated
- `BILLING.SUBSCRIPTION.CANCELLED` - Subscription cancelled
- `INVOICING.INVOICE.PAID` - Invoice paid

**Response:**
```json
{
  "received": true
}
```

**Error Response:**
```json
{
  "status": 400,
  "message": "Webhook signature verification failed"
}
```

