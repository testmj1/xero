/********************************************************************
 *  Xero Token Generator
 *  
 *  Run this ONLY ONCE (or when refresh token expires after 60 days)
 *  to get initial tokens via OAuth 2.0 authorization code flow
 ********************************************************************/

require("dotenv").config();
const axios = require("axios");
const fs = require("fs");
const http = require("http");
const url = require("url");
const { exec } = require("child_process");

const config = {
  clientId: process.env.XERO_CLIENT_ID,
  clientSecret: process.env.XERO_CLIENT_SECRET,
  redirectUri: "http://localhost:3000/callback",
  scopes: "offline_access accounting.transactions accounting.contacts",
};

const TOKEN_FILE = "xero_tokens.json";

// ==============================
// Step 1: Generate Authorization URL
// ==============================
function getAuthUrl() {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scopes,
  });

  return `https://login.xero.com/identity/connect/authorize?${params.toString()}`;
}

// ==============================
// Step 2: Exchange Code for Tokens
// ==============================
async function exchangeCodeForTokens(code) {
  try {
    console.log("\n🔄 Exchanging authorization code for tokens...");

    const data = new URLSearchParams({
      grant_type: "authorization_code",
      code: code,
      redirect_uri: config.redirectUri,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    });

    const res = await axios.post("https://identity.xero.com/connect/token", data, {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });

    return {
      access_token: res.data.access_token,
      refresh_token: res.data.refresh_token,
      expires_in: res.data.expires_in,
    };
  } catch (err) {
    console.error("❌ Failed to exchange code:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Step 3: Get Tenant ID
// ==============================
async function getTenantId(accessToken) {
  try {
    console.log("🔍 Fetching Xero tenant/organization ID...");

    const res = await axios.get("https://api.xero.com/connections", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    });

    if (res.data && res.data.length > 0) {
      return res.data[0].tenantId;
    }

    throw new Error("No Xero organizations found");
  } catch (err) {
    console.error("❌ Failed to get tenant ID:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Step 4: Save Tokens
// ==============================
function saveTokens(tokens, tenantId) {
  try {
    const data = {
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      tenant_id: tenantId,
      updated_at: new Date().toISOString(),
    };

    fs.writeFileSync(TOKEN_FILE, JSON.stringify(data, null, 2));
    console.log(`\n✅ Tokens saved to ${TOKEN_FILE}`);
    console.log(`✅ Tenant ID: ${tenantId}`);
    console.log(`✅ Token expires in: ${Math.floor(tokens.expires_in / 60)} minutes`);

    // Update .env file suggestion
    console.log("\n📝 IMPORTANT: Add this to your .env file:");
    console.log(`XERO_TENANT_ID=${tenantId}`);
    console.log(`XERO_REFRESH_TOKEN=${tokens.refresh_token}`);
    console.log("\n⚠️  The refresh token will expire in 60 days of inactivity.");
    console.log("   Run your script regularly to keep it fresh!\n");
  } catch (err) {
    console.error("❌ Failed to save tokens:", err.message);
    throw err;
  }
}

// ==============================
// Step 5: Start Local Server
// ==============================
function startCallbackServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const parsedUrl = url.parse(req.url, true);

      if (parsedUrl.pathname === "/callback") {
        const code = parsedUrl.query.code;

        if (!code) {
          res.writeHead(400, { "Content-Type": "text/html" });
          res.end("<h1>❌ Error: No authorization code received</h1>");
          server.close();
          reject(new Error("No authorization code"));
          return;
        }

        try {
          // Exchange code for tokens
          const tokens = await exchangeCodeForTokens(code);

          // Get tenant ID
          const tenantId = await getTenantId(tokens.access_token);

          // Save everything
          saveTokens(tokens, tenantId);

          // Success response
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(`
            <html>
              <head>
                <style>
                  body { font-family: Arial; text-align: center; padding: 50px; }
                  h1 { color: #28a745; }
                  code { background: #f4f4f4; padding: 10px; display: block; margin: 20px auto; max-width: 600px; }
                </style>
              </head>
              <body>
                <h1>✅ Success!</h1>
                <p>Tokens have been saved successfully.</p>
                <p>You can now close this window and return to your terminal.</p>
                <h3>Next Steps:</h3>
                <p>Add this to your .env file:</p>
                <code>XERO_TENANT_ID=${tenantId}</code>
                <p>Then run your main script:</p>
                <code>node xero-hubspot-matcher.js</code>
              </body>
            </html>
          `);

          server.close();
          resolve();
        } catch (err) {
          res.writeHead(500, { "Content-Type": "text/html" });
          res.end(`<h1>❌ Error: ${err.message}</h1>`);
          server.close();
          reject(err);
        }
      }
    });

    server.listen(3000, () => {
      console.log("🌐 Local callback server started on http://localhost:3000");
    });

    server.on("error", (err) => {
      console.error("❌ Server error:", err.message);
      reject(err);
    });
  });
}

// ==============================
// Step 6: Open Browser
// ==============================
function openBrowser(url) {
  const platform = process.platform;
  let command;

  if (platform === "win32") {
    command = `start "" "${url}"`;
  } else if (platform === "darwin") {
    command = `open ${url}`;
  } else {
    command = `xdg-open ${url}`;
  }

  exec(command, (err) => {
    if (err) {
      console.log("⚠️ Could not auto-open browser. Please open this URL manually:");
      console.log(url);
    }
  });
}

// ==============================
// Main
// ==============================
(async () => {
  try {
    console.log("🚀 Xero Token Generator\n");

    // Validate env
    if (!config.clientId || !config.clientSecret) {
      console.error("❌ Missing XERO_CLIENT_ID or XERO_CLIENT_SECRET in .env");
      process.exit(1);
    }

    console.log("📋 Setup Instructions:");
    console.log("1. Make sure your Xero app has this redirect URI:");
    console.log(`   ${config.redirectUri}`);
    console.log("2. A browser window will open");
    console.log("3. Login to Xero and authorize the app");
    console.log("4. You'll be redirected back (don't close the terminal)");
    console.log("\nPress Ctrl+C to cancel...\n");

    // Wait 3 seconds
    await new Promise((resolve) => setTimeout(resolve, 3000));

    // Generate auth URL
    const authUrl = getAuthUrl();
    console.log("🔗 Authorization URL:");
    console.log(authUrl);
    console.log("\n🌐 Opening browser...\n");

    // Start server
    const serverPromise = startCallbackServer();

    // Open browser
    openBrowser(authUrl);

    // Wait for callback
    await serverPromise;

    console.log("\n✅ Setup complete! You can now run:");
    console.log("   node xero-hubspot-matcher.js\n");
  } catch (err) {
    console.error("\n❌ Error:", err.message);
    process.exit(1);
  }
})();
