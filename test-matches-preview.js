/********************************************************************
 *  Xero-HubSpot Match Preview (READ-ONLY TEST)
 *  
 *  ✅ Only reads and shows matches
 *  ❌ Does NOT update/associate anything
 *  
 *  Use this to test before running the actual update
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
  concurrency: 5,
};

const TOKEN_FILE = "xero_tokens.json";

// ==============================
// Token Management
// ==============================
function loadTokens() {
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const data = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
      if (data.refresh_token) {
        config.xero.refreshToken = data.refresh_token;
        config.xero.accessToken = data.access_token;
        console.log("✅ Loaded tokens from xero_tokens.json\n");
        return true;
      }
    }
  } catch (err) {
    console.log("⚠️ Could not load tokens:", err.message);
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
  } catch (err) {
    console.error("⚠️ Failed to save tokens:", err.message);
  }
}

async function refreshXeroToken() {
  try {
    console.log("🔄 Refreshing Xero token...");
    
    if (!config.xero.refreshToken) {
      throw new Error("No refresh token. Run: node token-generator.js");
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
    if (res.data.refresh_token) {
      config.xero.refreshToken = res.data.refresh_token;
      saveTokens(res.data.access_token, res.data.refresh_token);
    }
    
    console.log("✅ Token refreshed\n");
  } catch (err) {
    console.error("❌ Token refresh failed:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Utility
// ==============================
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
// Xero Client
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
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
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
// Fetch Xero Invoices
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
    console.log(`   📋 Valid invoices (excluding deleted/voided): ${validInvoices.length}\n`);
    
    return validInvoices.map((inv) => ({
      invoiceNumber: inv.InvoiceNumber,
      invoiceID: inv.InvoiceID,
      type: inv.Type,
      reference: (inv.Reference || "").trim(),
      contactName: inv.Contact?.Name || "",
      amountDue: inv.AmountDue,
      amountPaid: inv.AmountPaid,
      total: inv.Total,
      status: inv.Status,
      date: inv.Date,
      dueDate: inv.DueDate,
    }));
  } catch (err) {
    console.error("❌ Failed to fetch Xero invoices:", err.response?.data || err.message);
    throw err;
  }
}

// ==============================
// Fetch HubSpot Deals
// ==============================
async function getAllHubSpotDeals() {
  try {
    console.log("📦 Fetching HubSpot deals...");
    let after = null;
    let all = [];

    while (true) {
      const res = await hubspot.get("/crm/v3/objects/deals", {
        params: {
          properties: "dealname,amount,dealstage",
          limit: 100,
          ...(after && { after }),
        },
      });

      const deals = res.data.results || [];
      all.push(...deals);

      if (!res.data.paging?.next?.after) break;
      after = res.data.paging.next.after;
    }

    console.log(`✅ Fetched ${all.length} HubSpot deals\n`);
    
    // Return as HashMap for fast lookup
    const dealsMap = new Map();
    all.forEach(d => {
      const dealname = (d.properties.dealname || "").trim();
      if (dealname) {
        dealsMap.set(dealname, {
          id: d.id,
          name: dealname,
          amount: d.properties.amount,
          stage: d.properties.dealstage,
        });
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
    return { deal: dealsMap.get(reference), matchType: "exact" };
  }
  
  // 2. Extract numbers from reference (e.g., "339997508798" from "Prangnell - 339997508798/1")
  const referenceNumbers = reference.match(/\d{6,}/g); // Find numbers with 6+ digits
  
  if (referenceNumbers && referenceNumbers.length > 0) {
    // 3. Try to match by number in deal name
    for (const [dealName, deal] of dealsMap.entries()) {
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
            return { deal, matchType: "fuzzy-number" };
          }
        }
      }
    }
  }
  
  // 4. Extract reference code (e.g., "SDC3715" from "SDC3715/1")
  const referenceCode = reference.split(/[\/\-\s]/)[0].trim();
  
  // 5. Try to find deal that starts with reference code
  for (const [dealName, deal] of dealsMap.entries()) {
    // Check if deal name contains reference code
    if (dealName.includes(referenceCode) && referenceCode.length > 2) {
      // Also check contact name similarity
      const contactFirstName = contactName.split(/[\|\s]/)[0].trim().toLowerCase();
      const dealNameLower = dealName.toLowerCase();
      
      if (dealNameLower.includes(contactFirstName) || contactFirstName.length === 0) {
        return { deal, matchType: "fuzzy-code" };
      }
    }
  }
  
  // 6. Try reverse: check if reference contains any deal code
  for (const [dealName, deal] of dealsMap.entries()) {
    const dealCode = dealName.split(/[\-\s]/)[0].trim();
    if (reference.includes(dealCode) && dealCode.length > 3) {
      return { deal, matchType: "partial" };
    }
  }
  
  return null;
}

// ==============================
// Match and Display Results
// ==============================
async function previewMatches() {
  console.log("🔍 Starting match preview...\n");
  console.log("=" .repeat(70));
  console.log("\n");

  const [xeroInvoices, hubspotDealsMap] = await Promise.all([
    getAllXeroInvoices(),
    getAllHubSpotDeals(),
  ]);

  console.log("🔎 Analyzing matches (with smart fuzzy matching)...\n");

  const matches = [];
  const noReferenceInvoices = [];
  const unmatchedInvoices = [];

  for (const inv of xeroInvoices) {
    // Case 1: No reference
    if (!inv.reference) {
      noReferenceInvoices.push(inv);
      continue;
    }

    // Case 2: Try to find deal with smart matching
    const matchResult = findMatchingDeal(inv, hubspotDealsMap);
    
    if (matchResult) {
      matches.push({
        invoiceNumber: inv.invoiceNumber,
        invoiceID: inv.invoiceID,
        reference: inv.reference,
        contactName: inv.contactName,
        xeroAmount: inv.total,
        xeroStatus: inv.status,
        hubspotDealId: matchResult.deal.id,
        hubspotDealName: matchResult.deal.name,
        hubspotAmount: matchResult.deal.amount,
        hubspotStage: matchResult.deal.stage,
        matchType: matchResult.matchType,  // exact, fuzzy, or partial
      });
    } else {
      unmatchedInvoices.push(inv);
    }
  }

  // ==============================
  // Display Results
  // ==============================
  console.log("=" .repeat(70));
  console.log("📊 MATCH PREVIEW RESULTS");
  console.log("=" .repeat(70));
  console.log("\n");

  // Count match types
  const matchTypes = {
    exact: matches.filter(m => m.matchType === "exact").length,
    fuzzyNumber: matches.filter(m => m.matchType === "fuzzy-number").length,
    fuzzyCode: matches.filter(m => m.matchType === "fuzzy-code").length,
    partial: matches.filter(m => m.matchType === "partial").length,
  };

  console.log("📈 Summary:");
  console.log(`   Total Xero Invoices: ${xeroInvoices.length}`);
  console.log(`   Total HubSpot Deals: ${hubspotDealsMap.size}`);
  console.log(`   ✅ Matched: ${matches.length}`);
  console.log(`      - Exact matches: ${matchTypes.exact}`);
  console.log(`      - Fuzzy (by number): ${matchTypes.fuzzyNumber}`);
  console.log(`      - Fuzzy (by code): ${matchTypes.fuzzyCode}`);
  console.log(`      - Partial matches: ${matchTypes.partial}`);
  console.log(`   ⚠️  No Reference: ${noReferenceInvoices.length}`);
  console.log(`   ❌ Unmatched: ${unmatchedInvoices.length}`);
  console.log("\n");

  // Show matched items
  if (matches.length > 0) {
    console.log("=" .repeat(70));
    console.log("✅ MATCHED INVOICES (These will be updated)");
    console.log("=" .repeat(70));
    console.log("\n");

    if (matches.length <= 20) {
      console.table(matches.map(m => ({
        "Invoice #": m.invoiceNumber,
        "Reference": m.reference,
        "Contact": m.contactName.substring(0, 20),
        "Xero Amount": `$${m.xeroAmount}`,
        "Status": m.xeroStatus,
        "HubSpot Deal": m.hubspotDealName.substring(0, 30),
        "Match": m.matchType,
      })));
    } else {
      console.log("First 20 matches:");
      console.table(matches.slice(0, 20).map(m => ({
        "Invoice #": m.invoiceNumber,
        "Reference": m.reference,
        "Contact": m.contactName.substring(0, 20),
        "Xero Amount": `$${m.xeroAmount}`,
        "Status": m.xeroStatus,
        "HubSpot Deal": m.hubspotDealName.substring(0, 30),
        "Match": m.matchType,
      })));
      console.log(`\n... and ${matches.length - 20} more matches\n`);
    }
  }

  // Show no reference invoices
  if (noReferenceInvoices.length > 0) {
    console.log("\n");
    console.log("=" .repeat(70));
    console.log("⚠️  INVOICES WITHOUT REFERENCE (Cannot be matched)");
    console.log("=" .repeat(70));
    console.log("\n");

    if (noReferenceInvoices.length <= 10) {
      console.table(noReferenceInvoices.map(inv => ({
        "Invoice #": inv.invoiceNumber,
        "Contact": inv.contactName,
        "Amount": `$${inv.total}`,
        "Status": inv.status,
      })));
    } else {
      console.log(`Total: ${noReferenceInvoices.length} invoices`);
      console.log("First 10:");
      console.table(noReferenceInvoices.slice(0, 10).map(inv => ({
        "Invoice #": inv.invoiceNumber,
        "Contact": inv.contactName,
        "Amount": `$${inv.total}`,
      })));
      console.log(`\n... and ${noReferenceInvoices.length - 10} more\n`);
    }
  }

  // Show unmatched invoices
  if (unmatchedInvoices.length > 0) {
    console.log("\n");
    console.log("=" .repeat(70));
    console.log("❌ UNMATCHED INVOICES (Reference doesn't match any HubSpot deal)");
    console.log("=" .repeat(70));
    console.log("\n");

    if (unmatchedInvoices.length <= 10) {
      console.table(unmatchedInvoices.map(inv => ({
        "Invoice #": inv.invoiceNumber,
        "Reference": inv.reference,
        "Contact": inv.contactName,
        "Amount": `$${inv.total}`,
      })));
    } else {
      console.log(`Total: ${unmatchedInvoices.length} invoices`);
      console.log("First 10:");
      console.table(unmatchedInvoices.slice(0, 10).map(inv => ({
        "Invoice #": inv.invoiceNumber,
        "Reference": inv.reference,
        "Contact": inv.contactName,
      })));
      console.log(`\n... and ${unmatchedInvoices.length - 10} more\n`);
    }
  }

  // Save detailed results
  const report = {
    summary: {
      totalXeroInvoices: xeroInvoices.length,
      totalHubSpotDeals: hubspotDealsMap.size,
      matched: matches.length,
      noReference: noReferenceInvoices.length,
      unmatched: unmatchedInvoices.length,
      timestamp: new Date().toISOString(),
    },
    matches,
    noReferenceInvoices,
    unmatchedInvoices,
  };

  fs.writeFileSync("preview-report.json", JSON.stringify(report, null, 2));
  
  console.log("\n");
  console.log("=" .repeat(70));
  console.log("💾 Detailed report saved to: preview-report.json");
  console.log("=" .repeat(70));
  console.log("\n");

  // Final recommendation
  if (matches.length > 0) {
    console.log("✅ Ready to update!");
    console.log(`   Run: node xero-hubspot-matcher.js`);
    console.log(`   This will associate ${matches.length} invoices with deals\n`);
  } else {
    console.log("⚠️  No matches found.");
    console.log("   Check that:");
    console.log("   1. Xero invoices have Reference field filled");
    console.log("   2. Reference matches HubSpot deal name exactly\n");
  }

  return report;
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
    process.exit(1);
  }
  
  const tokensLoaded = loadTokens();
  
  if (!tokensLoaded && !process.env.XERO_REFRESH_TOKEN) {
    console.error("❌ No Xero refresh token found!");
    console.error("   Run: node token-generator.js\n");
    process.exit(1);
  }
  
  if (!config.xero.refreshToken && process.env.XERO_REFRESH_TOKEN) {
    config.xero.refreshToken = process.env.XERO_REFRESH_TOKEN;
  }
}

// ==============================
// Main
// ==============================
(async () => {
  const startTime = Date.now();
  
  try {
    console.log("\n");
    console.log("=" .repeat(70));
    console.log("🧪 XERO-HUBSPOT MATCH PREVIEW (READ-ONLY TEST)");
    console.log("=" .repeat(70));
    console.log("\n");
    console.log("📝 This script will:");
    console.log("   ✅ Fetch all Xero invoices");
    console.log("   ✅ Fetch all HubSpot deals");
    console.log("   ✅ Show which invoices match which deals");
    console.log("   ❌ Will NOT update/associate anything");
    console.log("\n");
    
    validateEnv();
    
    await previewMatches();
    
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(`⏱️  Completed in ${duration}s\n`);
    
  } catch (err) {
    console.error("\n❌ Error:", err.response?.data || err.message);
    process.exit(1);
  }
})();
