# PayPal Invoice Module - API Usage

## Endpoints

### Create Invoice
```http
POST /paypal/invoices
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "customerId": "507f1f77bcf86cd799439011",
  "amount": 20.00,
  "currency": "USD",
  "description": "Service fee",
  "metadata": {
    "orderId": "12345"
  }
}
```

**Response:**
```json
{
  "id": "INV2-5R7J-GM8A-4N9Q-2V4Q",
  "status": "DRAFT",
  "amount": {
    "currency_code": "USD",
    "value": "20.00"
  }
}
```

### Get Invoice By ID
```http
GET /paypal/invoices/:id
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "INV2-5R7J-GM8A-4N9Q-2V4Q",
  "status": "SENT",
  "amount": {
    "currency_code": "USD",
    "value": "20.00"
  },
  "created_time": "2024-01-01T00:00:00Z"
}
```

### Record Manual Payment
```http
POST /paypal/invoices/pay/:id
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "paymentDate": "2024-01-01",
  "paymentMethod": "BANK_TRANSFER",
  "amount": 20.00
}
```

**Response:**
```json
{
  "id": "INV2-5R7J-GM8A-4N9Q-2V4Q",
  "status": "PAID",
  "amount": {
    "currency_code": "USD",
    "value": "20.00"
  }
}
```

