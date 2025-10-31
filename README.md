# Xero-HubSpot Invoice Matcher

Automatically match Xero invoices to HubSpot deals with **automatic token management** - no more manual token regeneration!

## 🔑 Key Features

- ✅ **Automatic token refresh** - Never manually regenerate tokens again
- ✅ **Token persistence** - Tokens saved in `xero_tokens.json` and auto-updated
- ✅ **60-day refresh token handling** - Gracefully handles expired refresh tokens
- ✅ **Optimized for 1000+ records** - Batch processing with concurrency control
- ✅ **No 2FA hassle after initial setup** - Refresh tokens work without 2FA

## 🚀 Setup (First Time Only)

### 1. Install Dependencies

```bash
npm install dotenv axios
```

### 2. Configure Xero App

Go to [Xero Developer Portal](https://developer.xero.com/app/manage) and:

1. Create/edit your app
2. Add redirect URI: `http://localhost:3000/callback`
3. Note down:
   - Client ID
   - Client Secret

### 3. Create .env File

```bash
cp .env.example .env
```

Edit `.env` with your credentials:

```env
XERO_CLIENT_ID=your_client_id
XERO_CLIENT_SECRET=your_client_secret
XERO_TENANT_ID=  # Will be auto-filled
HUBSPOT_ACCESS_TOKEN=your_hubspot_token
```

### 4. Generate Initial Token (ONE TIME)

```bash
node token-generator.js
```

This will:
1. Open your browser
2. Ask you to login to Xero (with 2FA)
3. Get tokens and save to `xero_tokens.json`
4. Show your Tenant ID

**Important:** After this, you'll NEVER need to login again (unless refresh token expires after 60 days of inactivity)

### 5. Update .env with Tenant ID

Copy the Tenant ID from terminal output and add to `.env`:

```env
XERO_TENANT_ID=abc123-def456-...
```

## 🎯 Usage

Run the matcher:

```bash
node xero-hubspot-matcher.js
```

That's it! The script will:
- ✅ Load saved tokens from `xero_tokens.json`
- ✅ Auto-refresh access token when needed
- ✅ Save new refresh token automatically
- ✅ Match invoices to deals
- ✅ Associate them in HubSpot

## 🔄 How Token Refresh Works

### Why Your Tokens Were Expiring

Xero uses OAuth 2.0 with these token types:

1. **Access Token** - Expires in 30 minutes
2. **Refresh Token** - Expires after 60 days of **inactivity**

**The Problem:**
- Xero returns a NEW refresh token every time you refresh
- Old refresh token becomes INVALID immediately
- You were not saving the new refresh token
- Next run would fail because old refresh token was expired

### The Solution

This script:

```javascript
// ✅ Automatically saves new tokens
function refreshXeroToken() {
  const res = await axios.post(tokenUrl, data);
  
  config.xero.accessToken = res.data.access_token;
  config.xero.refreshToken = res.data.refresh_token; // ← NEW token
  
  saveTokens(res.data.access_token, res.data.refresh_token); // ← SAVE IT
}
```

## 📁 Files Created

- `xero_tokens.json` - Auto-updated tokens (DO NOT commit to git)
- `matches.json` - Matched invoice-deal pairs
- `association_results.json` - Association results

## 🔐 Security

Add to `.gitignore`:

```
.env
xero_tokens.json
matches.json
association_results.json
```

## ⚠️ Refresh Token Expiry

Refresh tokens expire after **60 days of inactivity**.

To prevent expiry:
- Run the script at least once every 60 days
- OR set up a cron job to run it weekly

If refresh token expires:
```bash
node token-generator.js  # Regenerate (requires 2FA login)
```

## 🐛 Troubleshooting

### "invalid_grant" error

Refresh token expired. Run:
```bash
node token-generator.js
```

### "Failed to refresh Xero token"

Check:
1. Client ID and Secret are correct
2. `xero_tokens.json` exists and has valid refresh_token
3. Your Xero app is not suspended

### No matches found

Check:
1. Xero invoices have Reference field populated
2. Reference matches HubSpot deal name exactly
3. Both systems have data

## 📚 Xero OAuth 2.0 Reference

- [OAuth 2.0 Overview](https://developer.xero.com/documentation/guides/oauth2/overview/)
- [Token Refresh](https://developer.xero.com/documentation/guides/oauth2/auth-flow/#refresh-tokens)
- [Scopes](https://developer.xero.com/documentation/guides/oauth2/scopes/)

## 💡 Tips

1. **Run regularly** - Keeps refresh token active
2. **Check logs** - Script shows token age on each run
3. **Backup tokens** - Keep `xero_tokens.json` backed up securely
4. **Monitor expiry** - Script warns if refresh token is near expiry

## 🎉 Benefits

**Before:**
- ❌ Manual token generation every 30 minutes
- ❌ Browser login + 2FA every time
- ❌ Interrupts workflow
- ❌ Client 2FA code requests

**After:**
- ✅ One-time setup
- ✅ Automatic token refresh
- ✅ No interruptions
- ✅ No 2FA after initial setup
- ✅ Runs in background/cron jobs
