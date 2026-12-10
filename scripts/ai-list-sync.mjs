// Reads the AI Adoption sheet (tab "IO Customer list", columns A-E) with a Google service account
// and writes site/ai-snapshot.js. Columns beyond E (ARR figures) are never read.
// Needs the GOOGLE_SERVICE_ACCOUNT_JSON secret, and the sheet shared with the service account as viewer.

import { createSign } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const SHEET_ID = "1mjr3-XtbDVAfKAgSdBOuElTSdZkzh6UoVilhYi8rkU0";
const TAB = "IO Customer list";
const RANGE = `'${TAB}'!A1:E400`;
const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const MIN_CUSTOMERS = 20;
const EXPECTED_HEADER = ["Customer", "AI Eligible?", "AI Signed / Convinced", "AI Activated", "AI Using"];

const base64url = (input) => Buffer.from(input).toString("base64url");

function signedAssertion(key) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({
    iss: key.client_email,
    scope: SCOPE,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claims}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url");
  return `${unsigned}.${signature}`;
}

async function accessToken(key) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(key) })
  });
  if (!res.ok) throw new Error(`Google token request failed with ${res.status}`);
  return (await res.json()).access_token;
}

async function readValues(token) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(RANGE)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Sheets read failed with ${res.status}`);
  return (await res.json()).values || [];
}

const yesNo = (value) => String(value || "").trim().toUpperCase() === "Y";

// Turns sheet rows into customers. Rows without a Y/N answer in column B are skipped (not decided yet).
export function toCustomers(values) {
  const header = (values[0] || []).slice(0, 5).map((cell) => String(cell || "").trim());
  if (EXPECTED_HEADER.some((name, index) => header[index] !== name)) {
    throw new Error(`Unexpected header row: ${header.join(" | ")}`);
  }
  const customers = [];
  for (const row of values.slice(1)) {
    const name = String(row[0] || "").trim();
    const flag = String(row[1] || "").trim().toUpperCase();
    if (!name || (flag !== "Y" && flag !== "N")) continue;
    customers.push({
      name,
      eligible: yesNo(row[1]),
      signed: yesNo(row[2]),
      activated: yesNo(row[3]),
      using: yesNo(row[4])
    });
  }
  if (customers.length < MIN_CUSTOMERS) {
    throw new Error(`Only ${customers.length} customers found. Not writing the snapshot.`);
  }
  return customers;
}

async function main() {
  const key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "null");
  if (!key || !key.client_email || !key.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is missing.");
  const token = await accessToken(key);
  const customers = toCustomers(await readValues(token));
  const snapshot = { updatedAt: new Date().toISOString(), customers };
  await mkdir("site", { recursive: true });
  await writeFile("site/ai-snapshot.js", `window.AI_SNAPSHOT = ${JSON.stringify(snapshot)};\n`);
  console.log(`Wrote ${customers.length} AI list customers.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
