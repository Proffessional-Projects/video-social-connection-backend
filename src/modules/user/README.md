# User Module - API Usage

## Endpoints

### Create User
```http
POST /users
Authorization: Bearer <token>
Content-Type: multipart/form-data
```

**Request Body (Form Data):**
- `name`: string (required)
- `email`: string (required)
- `phone`: string (required)
- `role`: enum (required) - OWNER | ADMIN | MEMBER
- `organization`: string (optional)
- `avatar`: file (optional)

**Response:**
```json
{
  "id": "user-id",
  "name": "John Doe",
  "email": "john@example.com",
  "role": "MEMBER"
}
```

### Get All Users
```http
GET /users
Authorization: Bearer <token>
```

**Response:**
```json
{
  "users": [
    {
      "id": "user-id",
      "name": "John Doe",
      "email": "john@example.com"
    }
  ]
}
```

### Get All Users (Organization)
```http
GET /users/all
Authorization: Bearer <token>
```

**Response:**
```json
{
  "users": [
    {
      "id": "user-id",
      "name": "John Doe",
      "email": "john@example.com",
      "organization": "org-id"
    }
  ]
}
```

### Get User By ID
```http
GET /users/:id
Authorization: Bearer <token>
```

**Response:**
```json
{
  "id": "user-id",
  "name": "John Doe",
  "email": "john@example.com",
  "phone": "+1234567890",
  "role": "MEMBER"
}
```

### Change Email
```http
PATCH /users/change-email
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body:**
```json
{
  "email": "newemail@example.com",
  "password": "currentpassword"
}
```

### Update User
```http
PATCH /users/:id
Authorization: Bearer <token>
Content-Type: multipart/form-data
```

**Request Body (Form Data):**
- `name`: string (optional)
- `email`: string (optional)
- `phone`: string (optional)
- `role`: enum (optional)
- `password`: string (optional, min 6 chars)
- `avatar`: file (optional)

**Response:**
```json
{
  "id": "user-id",
  "name": "Updated Name",
  "email": "updated@example.com"
}
```

### Delete User
```http
DELETE /users/:id
Authorization: Bearer <token>
```

**Response:**
```json
{
  "message": "User deleted successfully"
}
```

