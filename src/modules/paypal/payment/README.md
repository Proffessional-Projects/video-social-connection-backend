# PayPal Payment Module - API Usage

## Endpoints

### Create Payment Intent
```http
POST /paypal/payments/intent
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "amount": 20.00,
  "currency": "USD",
  "description": "Product purchase",
  "metadata": {
    "orderId": "ORD-123"
  },
  "guestEmail": "customer@example.com"
}
```

**Response:**
```json
{
  "id": "5O190127TN364715T",
  "status": "CREATED",
  "links": [
    {
      "href": "https://api.paypal.com/v2/checkout/orders/5O190127TN364715T",
      "rel": "self",
      "method": "GET"
    }
  ]
}
```

### Get Payment Intent
```http
GET /paypal/payments/intent/:id
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "5O190127TN364715T",
  "status": "APPROVED",
  "amount": {
    "currency_code": "USD",
    "value": "20.00"
  }
}
```

### Create Checkout Session
```http
POST /paypal/payments/checkout
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "amount": 20.00,
  "currency": "USD",
  "description": "Product purchase",
  "successUrl": "https://yoursite.com/payment/success",
  "cancelUrl": "https://yoursite.com/payment/cancel",
  "guestEmail": "customer@example.com"
}
```

**Response:**
```json
{
  "id": "5O190127TN364715T",
  "status": "CREATED",
  "links": [
    {
      "href": "https://www.paypal.com/checkoutnow?token=...",
      "rel": "approve",
      "method": "GET"
    }
  ]
}
```

### Verify Checkout Session
```http
GET /paypal/payments/verify-session/:orderId
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "5O190127TN364715T",
  "status": "COMPLETED",
  "amount": {
    "currency_code": "USD",
    "value": "20.00"
  }
}
```

