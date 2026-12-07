# Stripe Subscription Module - API Usage

## Endpoints

### Create Subscription Checkout
```http
POST /stripe/subscriptions/checkout
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "priceId": "price_1234567890abcdef",
  "successUrl": "https://yoursite.com/subscription/success",
  "cancelUrl": "https://yoursite.com/subscription/cancel",
  "metadata": {
    "source": "website"
  }
}
```

**Response:**
```json
{
  "id": "cs_test_1234567890",
  "url": "https://checkout.stripe.com/subscription/cs_test_...",
  "status": "open"
}
```

### Create Subscription Intent
```http
POST /stripe/subscriptions/intent
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "priceId": "price_1234567890abcdef",
  "metadata": {
    "source": "website"
  }
}
```

**Response:**
```json
{
  "id": "sub_1234567890",
  "status": "active",
  "current_period_end": 1735689600,
  "items": {
    "data": [
      {
        "price": {
          "id": "price_1234567890abcdef"
        }
      }
    ]
  }
}
```

### Get User Subscription
```http
GET /stripe/subscriptions
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "sub_1234567890",
  "status": "active",
  "current_period_start": 1733011200,
  "current_period_end": 1735689600,
  "cancel_at_period_end": false
}
```

### Get Subscription History
```http
GET /stripe/subscriptions/history
Authorization: Bearer <token>
```

**Response:**
```json
{
  "subscriptions": [
    {
      "id": "sub_1234567890",
      "status": "active",
      "created": 1733011200
    }
  ]
}
```

### Get Available Plans
```http
GET /stripe/subscriptions/plans
Authorization: Bearer <token>
```

**Response:**
```json
{
  "plans": [
    {
      "id": "price_1234567890",
      "amount": 2000,
      "currency": "usd",
      "interval": "month",
      "product": {
        "name": "Premium Plan"
      }
    }
  ]
}
```

### Upgrade Subscription
```http
PATCH /stripe/subscriptions/upgrade
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "priceId": "price_new_plan_id"
}
```

**Response:**
```json
{
  "id": "sub_1234567890",
  "status": "active",
  "items": {
    "data": [
      {
        "price": {
          "id": "price_new_plan_id"
        }
      }
    ]
  }
}
```

### Downgrade Subscription
```http
PATCH /stripe/subscriptions/downgrade
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "priceId": "price_lower_plan_id"
}
```

**Response:**
```json
{
  "id": "sub_1234567890",
  "status": "active",
  "cancel_at_period_end": false
}
```

### Cancel Subscription
```http
POST /stripe/subscriptions/cancel
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "cancelAtPeriodEnd": true
}
```

**Response:**
```json
{
  "id": "sub_1234567890",
  "status": "active",
  "cancel_at_period_end": true
}
```

### Resume Subscription
```http
POST /stripe/subscriptions/resume
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "sub_1234567890",
  "status": "active",
  "cancel_at_period_end": false
}
```

### Verify Checkout Session
```http
GET /stripe/subscriptions/verify/:sessionId
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "cs_test_1234567890",
  "status": "complete",
  "subscription": "sub_1234567890"
}
```
