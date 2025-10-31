/********************************************************************
 *  Xero Invoices ↔ HubSpot Deals Matcher (OPTIMIZED + AUTO TOKEN REFRESH)
 *  
 *  KEY FEATURES:
 *  - Automatic token refresh and storage (xero_tokens.json)
 *  - No need to manually regenerate tokens
 *  - Handles expired refresh tokens gracefully
 *  - 1000+ deals and invoices optimized
 ********************************************************************/

require("dotenv").config();
const axios = require("axios");
const fs = require("fs");

// ==============================
// Config
// ==============================
const config = {
  xero: {
    baseUrl: "https://api.xero.com/api.xro/2.0",
    tokenUrl: "https://identity.xero.com/connect/token",
    clientId: process.env.XERO_CLIENT_ID,
    clientSecret: process.env.XERO_CLIENT_SECRET,
    refreshToken: null,
    accessToken: null,
    tenantId: process.env.XERO_TENANT_ID,
  },
  hubspot: {
    baseUrl: "https://api.hubapi.com",
    accessToken: process.env.HUBSPOT_ACCESS_TOKEN,
  },
  batchSize: 100,
  concurrency: 5,
  rateLimitDelay: 100,
};

const TOKEN_FILE = "xero_tokens.json";

// ==============================
// Token Storage & Loading
// ==============================
function loadTokens() {
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const data = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
      if (data.refresh_token) {
        config.xero.refreshToken = data.refresh_token;
        config.xero.accessToken = data.access_token;
        console.log("✅ Loaded saved tokens from xero_tokens.json");
        
        // Show when tokens were last updated
        if (data.updated_at) {
          const age = Math.floor((Date.now() - new Date(data.updated_at)) / 1000 / 60);
          console.log(`   Last updated: ${age} minutes ago`);
        }
        return true;
      }
    }
  } catch (err) {
    console.log("⚠️ Could not load tokens from file:", err.message);
  }
  return false;
}

function saveTokens(accessToken, refreshToken) {
  try {
    const data = {
      access_token: accessToken,
      refresh_token: refreshToken,
      updated_at: new Date().toISOString(),
    };
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(data, null, 2));
    console.log("💾 Tokens saved to xero_tokens.json");
  } catch (err) {
    console.error("⚠️ Failed to save tokens:", err.message);
  }
}

// ==============================
// Refresh Xero Token
// ==============================
async function refreshXeroToken() {
  try {
    console.log("🔄 Refreshing Xero access token...");
    
    if (!config.xero.refreshToken) {
      throw new Error("No refresh token available. Please run token-generator.js first.");
    }
    
    const data = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: config.xero.refreshToken,
      client_id: config.xero.clientId,
      client_secret: config.xero.clientSecret,
    });

    const res = await axios.post(config.xero.tokenUrl, data, {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });

    config.xero.accessToken = res.data.access_token;
    
    // IMPORTANT: Xero ALWAYS returns a new refresh token
    // Old refresh token becomes invalid immediately
    if (res.data.refresh_token) {
      config.xero.refreshToken = res.data.refresh_token;
      saveTokens(res.data.access_token, res.data.refresh_token);
    }
    
    const expiresInMinutes = Math.floor(res.data.expires_in / 60);
    console.log(`✅ Token refreshed successfully (expires in ${expiresInMinutes} minutes)`);
    
  } catch (err) {
    console.error("❌ Failed to refresh Xero token:", err.response?.data || err.message);
    
    if (err.response?.data?.error === "invalid_grant") {
      console.error("\n⚠️  Your refresh token has expired (60-day limit).");
      console.error("   Please run: node token-generator.js");
      console.error("   This will guide you through getting a new token.\n");
    }
    
    throw err;
  }
}

// ==============================
// Utility Functions
// ==============================
function chunkArray(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

async function processConcurrently(items, handler, concurrency) {
  const results = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const batchResults = await Promise.all(batch.map(handler));
    results.push(...batchResults);
  }
  return results;
}

// ==============================
// Xero Client with Auto-Retry
// ==============================
const xero = axios.create({
  baseURL: config.xero.baseUrl,
  headers: {
    "xero-tenant-id": config.xero.tenantId,
    Accept: "application/json",
  },
});

xero.interceptors.request.use(async (cfg) => {
  if (!config.xero.accessToken) await refreshXeroToken();
  cfg.headers.Authorization = `Bearer ${config.xero.accessToken}`;
  return cfg;
});

xero.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    
    // Auto-retry on 401 (token expired)
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      console.log("⚠️ Access token expired, refreshing...");
      await refreshXeroToken();
      originalRequest.headers.Authorization = `Bearer ${config.xero.accessToken}`;
      return xero(originalRequest);
    }
    
    return Promise.reject(error);
  }
);

// ==============================
// HubSpot Client
// ==============================
const hubspot = axios.create({
  baseURL: config.hubspot.baseUrl,
  headers: {
    Authorization: `Bearer ${config.hubspot.accessToken}`,
    "Content-Type": "application/json",
  },
});

// ==============================
// Get ALL Xero Invoices
// ==============================
async function getAllXeroInvoices() {
  try {
    console.log("📄 Fetching Xero invoices...");
    
    // Fetch only SALES invoices (ACCPAY = Bills, ACCREC = Sales Invoices)
    const params = {
      page: 1,
      where: 'Type=="ACCREC"'  // Only sales invoices, not bills
    };
    
    const firstPage = await xero.get("/Invoices", { params });
    let allInvoices = [...(firstPage.data.Invoices || [])];
    
    if (firstPage.data.Invoices?.length === 100) {
      const totalPages = Math.ceil(allInvoices.length / 100) + 10;
      const pageNumbers = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
      
      const remainingPages = await processConcurrently(
        pageNumbers,
        async (page) => {
          try {
            const res = await xero.get("/Invoices", { 
              params: { page, where: 'Type=="ACCREC"' } 
            });
            return res.data.Invoices || [];
          } catch (err) {
            if (err.response?.status === 404) return [];
            throw err;
          }
        },
        config.concurrency
      );
      
      remainingPages.forEach(pageInvoices => {
        if (pageInvoices.length > 0) allInvoices.push(...pageInvoices);
      });
    }

    // Filter out DELETED and VOIDED invoices
    const validInvoices = allInvoices.filter(inv => 
      inv.Status !== "DELETED" && inv.Status !== "VOIDED"
    );

    console.log(`✅ Fetched ${allInvoices.length} total invoices`);
    console.log(`   📋 Valid invoices (excluding deleted/voided): ${validInvoices.length}`);
    
    return validInvoices.map((inv) => ({
      invoiceNumber: inv.InvoiceNumber,
      reference: (inv.Reference || "").trim(),
      contactName: inv.Contact?.Name || "",
      amountDue: inv.AmountDue,
      amountPaid: inv.AmountPaid,
      status: inv.Status,
    }));
  } catch (err) {
    console.error("❌ Failed to fetch Xero invoices:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Get ALL HubSpot Deals
// ==============================
async function getAllHubSpotDeals() {
  try {
    console.log("📦 Fetching HubSpot deals...");
    let after = null;
    let all = [];

    while (true) {
      const res = await hubspot.get("/crm/v3/objects/deals", {
        params: {
          properties: "dealname",
          limit: 100,
          ...(after && { after }),
        },
      });

      const deals = res.data.results || [];
      all.push(...deals);

      if (!res.data.paging?.next?.after) break;
      after = res.data.paging.next.after;
    }

    console.log(`✅ Fetched ${all.length} HubSpot deals`);
    
    const dealsMap = new Map();
    all.forEach(d => {
      const dealname = (d.properties.dealname || "").trim();
      if (dealname) {
        dealsMap.set(dealname, d.id);
      }
    });
    
    return dealsMap;
  } catch (err) {
    console.error("❌ Failed to fetch HubSpot deals:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Smart Matching Logic
// ==============================
function findMatchingDeal(invoice, dealsMap) {
  const reference = invoice.reference;
  const contactName = invoice.contactName;
  
  // 1. Exact match
  if (dealsMap.has(reference)) {
    return dealsMap.get(reference);
  }
  
  // 2. Extract numbers from reference (e.g., "339997508798" from "Prangnell - 339997508798/1")
  const referenceNumbers = reference.match(/\d{6,}/g); // Find numbers with 6+ digits
  
  if (referenceNumbers && referenceNumbers.length > 0) {
    // 3. Try to match by number in deal name
    for (const [dealName, dealId] of dealsMap.entries()) {
      for (const num of referenceNumbers) {
        if (dealName.includes(num)) {
          // Also check contact name similarity
          const contactParts = contactName.split(/[\|\s]/).map(p => p.trim().toLowerCase());
          const dealNameLower = dealName.toLowerCase();
          
          // Check if any part of contact name is in deal name
          const hasContactMatch = contactParts.some(part => 
            part.length > 2 && dealNameLower.includes(part)
          );
          
          if (hasContactMatch || contactParts.length === 0) {
            return dealId;
          }
        }
      }
    }
  }
  
  // 4. Extract reference code (e.g., "SDC3715" from "SDC3715/1")
  const referenceCode = reference.split(/[\/\-\s]/)[0].trim();
  
  // 5. Try to find deal that starts with reference code
  for (const [dealName, dealId] of dealsMap.entries()) {
    // Check if deal name contains reference code
    if (dealName.includes(referenceCode) && referenceCode.length > 2) {
      // Also check contact name similarity
      const contactFirstName = contactName.split(/[\|\s]/)[0].trim().toLowerCase();
      const dealNameLower = dealName.toLowerCase();
      
      if (dealNameLower.includes(contactFirstName) || contactFirstName.length === 0) {
        return dealId;
      }
    }
  }
  
  // 6. Try reverse: check if reference contains any deal code
  for (const [dealName, dealId] of dealsMap.entries()) {
    const dealCode = dealName.split(/[\-\s]/)[0].trim();
    if (reference.includes(dealCode) && dealCode.length > 3) {
      return dealId;
    }
  }
  
  return null;
}

// ==============================
// Match Invoices to Deals
// ==============================
async function matchAndLog() {
  const [xeroInvoices, hubspotDealsMap] = await Promise.all([
    getAllXeroInvoices(),
    getAllHubSpotDeals(),
  ]);

  console.log("\n🔍 Matching invoices to deals (with smart fuzzy matching)...");
  const matches = [];

  for (const inv of xeroInvoices) {
    if (!inv.reference) continue;

    const dealId = findMatchingDeal(inv, hubspotDealsMap);
    if (dealId) {
      matches.push({
        hubspotDealId: dealId,
        xeroInvoiceNumber: inv.invoiceNumber,
        reference: inv.reference,
        contactName: inv.contactName,
        amountDue: inv.amountDue,
        amountPaid: inv.amountPaid,
        status: inv.status,
      });
    }
  }

  console.log(`✅ Found ${matches.length} matches`);
  
  if (matches.length > 0 && matches.length <= 10) {
    console.table(matches);
  } else if (matches.length > 10) {
    console.log("First 10 matches:");
    console.table(matches.slice(0, 10));
    console.log(`... and ${matches.length - 10} more`);
  }

  fs.writeFileSync("matches.json", JSON.stringify(matches, null, 2));
  console.log("💾 Saved to matches.json");

  return matches;
}

// ==============================
// Batch Search HubSpot Invoices
// ==============================
async function batchSearchHubSpotInvoices(invoiceNumbers) {
  const chunks = chunkArray(invoiceNumbers, config.batchSize);
  const allResults = [];

  for (const chunk of chunks) {
    try {
      const searches = await Promise.all(
        chunk.map(async (invNum) => {
          try {
            const res = await hubspot.post("/crm/v3/objects/invoices/search", {
              filterGroups: [
                {
                  filters: [
                    {
                      propertyName: "hs_number",
                      operator: "EQ",
                      value: invNum,
                    },
                  ],
                },
              ],
              properties: ["hs_number"],
              limit: 1,
            });
            
            if (res.data.total > 0) {
              return {
                xeroInvoiceNumber: invNum,
                hubspotInvoiceId: res.data.results[0].id,
              };
            }
            return null;
          } catch (err) {
            console.error(`⚠️ Search failed for ${invNum}:`, err.message);
            return null;
          }
        })
      );

      allResults.push(...searches.filter(Boolean));
      await new Promise(resolve => setTimeout(resolve, config.rateLimitDelay));
    } catch (err) {
      console.error("❌ Batch search error:", err.message);
    }
  }

  return allResults;
}

// ==============================
// Associate Invoices to Deals
// ==============================
async function associateWithHubSpotInvoice(matches) {
  if (matches.length === 0) {
    console.log("⚠️ No matches to associate");
    return;
  }

  console.log(`\n🔗 Starting association for ${matches.length} matches...`);

  try {
    console.log("🔍 Searching for HubSpot invoices...");
    const invoiceMap = await batchSearchHubSpotInvoices(
      matches.map(m => m.xeroInvoiceNumber)
    );

    console.log(`✅ Found ${invoiceMap.length}/${matches.length} HubSpot invoices`);

    if (invoiceMap.length === 0) {
      console.log("⚠️ No HubSpot invoices found to associate");
      return;
    }

    const invoiceLookup = new Map(
      invoiceMap.map(inv => [inv.xeroInvoiceNumber, inv.hubspotInvoiceId])
    );

    const associations = matches
      .map(m => ({
        match: m,
        hubspotInvoiceId: invoiceLookup.get(m.xeroInvoiceNumber),
      }))
      .filter(a => a.hubspotInvoiceId);

    console.log(`🔗 Associating ${associations.length} invoice-deal pairs...`);

    let successCount = 0;
    let failCount = 0;

    const results = await processConcurrently(
      associations,
      async (assoc) => {
        try {
          await hubspot.put(
            `/crm/v4/objects/invoices/${assoc.hubspotInvoiceId}/associations/deals/${assoc.match.hubspotDealId}`,
            [
              {
                associationCategory: "HUBSPOT_DEFINED",
                associationTypeId: 175,
              },
            ]
          );
          successCount++;
          return { success: true, xeroInvoiceNumber: assoc.match.xeroInvoiceNumber };
        } catch (err) {
          failCount++;
          console.error(
            `❌ Failed: ${assoc.match.xeroInvoiceNumber} - ${err.response?.data?.message || err.message}`
          );
          return { success: false, xeroInvoiceNumber: assoc.match.xeroInvoiceNumber };
        }
      },
      config.concurrency
    );

    console.log(`\n📈 Association Summary:`);
    console.log(`   ✅ Success: ${successCount}`);
    console.log(`   ❌ Failed: ${failCount}`);
    console.log(`   📊 Success Rate: ${((successCount / associations.length) * 100).toFixed(1)}%`);

    fs.writeFileSync("association_results.json", JSON.stringify(results, null, 2));
    console.log("💾 Detailed results saved to association_results.json");

  } catch (err) {
    console.error("❌ Association process failed:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Validate Environment
// ==============================
function validateEnv() {
  const required = [
    "XERO_CLIENT_ID",
    "XERO_CLIENT_SECRET",
    "XERO_TENANT_ID",
    "HUBSPOT_ACCESS_TOKEN",
  ];

  const missing = required.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    console.error("❌ Missing required environment variables:");
    missing.forEach((key) => console.error(`   - ${key}`));
    console.error("\nPlease create a .env file with these variables.");
    process.exit(1);
  }
  
  // Try to load saved tokens first
  const tokensLoaded = loadTokens();
  
  // If no saved tokens and no env token, exit
  if (!tokensLoaded && !process.env.XERO_REFRESH_TOKEN) {
    console.error("❌ No Xero refresh token found!");
    console.error("   Please run: node token-generator.js");
    console.error("   Or set XERO_REFRESH_TOKEN in .env file\n");
    process.exit(1);
  }
  
  // Use env token as fallback
  if (!config.xero.refreshToken && process.env.XERO_REFRESH_TOKEN) {
    config.xero.refreshToken = process.env.XERO_REFRESH_TOKEN;
    console.log("✅ Using refresh token from .env file");
  }
}

// ==============================
// Main Execution
// ==============================
(async () => {
  const startTime = Date.now();
  
  try {
    console.log("🚀 Starting Xero-HubSpot Invoice Matcher\n");
    console.log("📝 Features:");
    console.log("   - Automatic token refresh");
    console.log("   - Token persistence (no manual regeneration needed)");
    console.log("   - Optimized for 1000+ records\n");
    
    validateEnv();
    
    const matches = await matchAndLog();

    if (matches.length > 0) {
      console.log(`\n📌 Processing ${matches.length} matches...`);
      await associateWithHubSpotInvoice(matches);
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      console.log(`\n✅ Process completed in ${duration}s`);
    } else {
      console.log("\n⚠️ No matches found. Nothing to associate.");
    }
  } catch (err) {
    console.error("\n❌ Fatal Error:", err.response?.data || err.message);
    process.exit(1);
  }
})();
