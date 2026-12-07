# PayPal Subscription Module - API Usage

## Endpoints

### Create Subscription Checkout
```http
POST /paypal/subscriptions/checkout
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "planId": "P-5ML4271244454362WXNWU5NQ",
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
  "id": "I-BW452GLLEP1G",
  "status": "APPROVAL_PENDING",
  "links": [
    {
      "href": "https://www.paypal.com/webapps/billing/subscriptions?ba_token=...",
      "rel": "approve",
      "method": "GET"
    }
  ]
}
```

### Create Subscription Intent
```http
POST /paypal/subscriptions/intent
Authorization: Bearer <token>
Content-Type: application/json
```

**Note:** PayPal requires buyer approval, so this endpoint may return an error.

**Request Body:**
```json
{
  "planId": "P-5ML4271244454362WXNWU5NQ"
}
```

### Get User Subscription
```http
GET /paypal/subscriptions
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "I-BW452GLLEP1G",
  "status": "ACTIVE",
  "plan_id": "P-5ML4271244454362WXNWU5NQ",
  "start_time": "2024-01-01T00:00:00Z"
}
```

### Get Subscription History
```http
GET /paypal/subscriptions/history
Authorization: Bearer <token>
```

**Response:**
```json
{
  "subscriptions": [
    {
      "id": "I-BW452GLLEP1G",
      "status": "ACTIVE",
      "created_time": "2024-01-01T00:00:00Z"
    }
  ]
}
```

### Get Available Plans
```http
GET /paypal/subscriptions/plans
Authorization: Bearer <token>
```

**Response:**
```json
{
  "plans": [
    {
      "id": "P-5ML4271244454362WXNWU5NQ",
      "name": "Premium Plan",
      "billing_cycles": [
        {
          "frequency": {
            "interval_unit": "MONTH",
            "interval_count": 1
          },
          "pricing_scheme": {
            "fixed_price": {
              "value": "20.00",
              "currency_code": "USD"
            }
          }
        }
      ]
    }
  ]
}
```

### Revise Subscription
```http
PATCH /paypal/subscriptions/revise
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "planId": "P-NEW_PLAN_ID"
}
```

**Response:**
```json
{
  "id": "I-BW452GLLEP1G",
  "status": "ACTIVE",
  "plan_id": "P-NEW_PLAN_ID"
}
```

### Cancel Subscription
```http
POST /paypal/subscriptions/cancel
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "reason": "No longer needed"
}
```

**Response:**
```json
{
  "id": "I-BW452GLLEP1G",
  "status": "CANCELLED"
}
```

### Resume Subscription
```http
POST /paypal/subscriptions/resume
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "note": "Resuming subscription"
}
```

**Response:**
```json
{
  "id": "I-BW452GLLEP1G",
  "status": "ACTIVE"
}
```

### Verify Checkout Session
```http
GET /paypal/subscriptions/verify/:subscriptionId
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "I-BW452GLLEP1G",
  "status": "ACTIVE",
  "plan_id": "P-5ML4271244454362WXNWU5NQ"
}
```

