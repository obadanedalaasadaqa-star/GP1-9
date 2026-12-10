# Nexus receipt API

For the person who connects an old till to Nexus. Your till sends each bill to the Nexus app of the customer, who sees it live under your business name.

Placeholders used below: `<host>` is your Nexus server, `nxs_sk_<your key>` is your store key, `NXS-XXXXX-XXXXX` is a customer's serial.

Base URL: `https://<host>/api/store`

## 1. Get a store key

1. Sign in to Nexus POS as the owner and open **Settings**.
2. In the **Receipt API** card, press **Create store key**, then confirm.
3. Copy the key at once. It is shown one time and Nexus keeps only a fingerprint of it.

Pressing **Create store key** again replaces the key and **the old key stops working at once**. If you think someone else made or saw a key, create a new one in Settings.

Keep the key on the till's server. Never put it in a web page or a phone app, and never commit it to a repository. The key only works after Nexus approves your business.

## 2. Authentication

Send the key in the `X-Store-Key` header on every call.

| Reply | Meaning |
|---|---|
| 401 | The key is missing or wrong. |
| 403 | The key is real, but the business is not approved yet (or it is suspended). |

## 3. `GET /me`

Checks the key. 200 returns `{ "id": "...", "name": "<business name>", "category": "<category>" }`. It returns 403 while the business is pending or suspended.

## 4. `POST /receipts`

Sends one receipt to one customer.

```
POST https://<host>/api/store/receipts
X-Store-Key: nxs_sk_<your key>
Content-Type: application/json
```

| Field | Rule |
|---|---|
| `customerSerial` | The customer's Nexus serial, `NXS-XXXXX-XXXXX` (letters and digits `0-9A-F`, case does not matter). |
| `items` | 1 to 100 items. |
| `items[].name` | 1 to 80 characters. |
| `items[].qty` | A whole number from 1 to 999. |
| `items[].unitPrice` | In JD, from 0.001 to 10,000, with at most 3 decimals. |
| `totalAmount` | A number. It must equal the sum of `qty x unitPrice` within 0.005 JD, and the total can't pass 10,000 JD. |
| `emailCopy` | Optional, `true` to email the customer a copy. |

Example:

```bash
curl -X POST "https://<host>/api/store/receipts" \
  -H "X-Store-Key: nxs_sk_<your key>" \
  -H "Content-Type: application/json" \
  -d '{"customerSerial":"NXS-XXXXX-XXXXX","items":[{"name":"Milk","qty":2,"unitPrice":0.85}],"totalAmount":1.7}'
```

### Replies

201 (the receipt is saved):

```json
{ "receiptId": "...", "customerFirstName": "Lina", "totalAmount": 1.7, "pointsEarned": 1, "createdAt": "2026-12-11T09:30:00.000Z" }
```

| Status | When |
|---|---|
| 400 | A rule above is broken. The body is `{ "error": "<what to fix>" }`, for example `Item 2 is invalid.` or `totalAmount does not match the items.` |
| 401 | Missing or wrong `X-Store-Key`. |
| 403 | The business is not approved, or is suspended. |
| 404 | No customer has this serial. |
| 429 | Too many calls. Two limits apply: 20 refused keys (401 or 403) per 15 minutes per IP address, and 60 receipts per minute per store. |
| 500 | Nexus could not save the receipt. |

## 5. What a receipt does

- It shows live in the customer's Nexus app under your business name.
- It earns the customer lifetime Nexus points (1 per JD).
- It does **not** earn your business's own loyalty points, create a bill in Nexus POS, count in the POS dashboard, or get refunded from the POS.

## 6. Retries

Nexus has no idempotency key. If a call times out, the receipt may still have been saved, so a retry can create it twice. Check the customer's app before you send it again.

## Credit

Product names and photos that Nexus POS fills in come from [Open Food Facts](https://world.openfoodfacts.org), under the ODbL licence.
