import { randomBytes } from "node:crypto";
import http from "node:http";
import { FileTokenStore } from "../src/auth/tokenManager.ts";
import { loadStorageConfig } from "../src/config/config.ts";
import {
  buildAuthorizeUrl,
  exchangeCodeForTokens,
  generatePkcePair,
} from "../src/adapters/onedriveAuth.ts";

/**
 * One-time interactive OAuth setup script for the account owner.
 *
 * Usage (Node 24):
 *   node --env-file=.env --experimental-strip-types scripts/onedrive-auth.ts
 *
 * What it does:
 * 1. Generates a PKCE verifier/challenge and CSRF state.
 * 2. Starts a tiny temporary HTTP server on your redirectUri (e.g. localhost:3000).
 * 3. Prints the Microsoft sign-in URL for you to open in your browser.
 * 4. Catches ?code=..., exchanges it for tokens, and saves ONLY refresh_token
 *    to TOKEN_STORE_PATH (gitignored).
 */
async function main(): Promise<void> {
  const config = loadStorageConfig({ provider: "onedrive" });
  const od = config.onedrive!;
  const redirect = new URL(od.redirectUri);
  const port = Number(redirect.port || 3000);
  const expectedPath = redirect.pathname || "/auth/callback";

  const { verifier, challenge } = generatePkcePair();
  const state = randomBytes(16).toString("base64url");
  const authUrl = buildAuthorizeUrl(od, challenge, state);

  const code = await new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", `http://${redirect.host}`);
      if (reqUrl.pathname !== expectedPath) {
        res.writeHead(404).end("Not found");
        return;
      }

      const returnedError = reqUrl.searchParams.get("error");
      const returnedState = reqUrl.searchParams.get("state");
      const returnedCode = reqUrl.searchParams.get("code");

      if (returnedError) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end(`Authorization failed: ${returnedError}`);
        server.close();
        reject(new Error(`OAuth authorization failed: ${returnedError}`));
        return;
      }

      if (returnedState !== state || !returnedCode) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid OAuth state or missing code.");
        server.close();
        reject(new Error("Invalid OAuth state or missing authorization code."));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<h2>OneDrive connected!</h2><p>You can close this tab and return to the terminal.</p>"
      );
      server.close();
      resolve(returnedCode);
    });

    server.listen(port, redirect.hostname, () => {
      console.log("\n1. Open this URL in your browser and sign into OneDrive:\n");
      console.log(authUrl);
      console.log(`\n2. Waiting for redirect on ${od.redirectUri} ...\n`);
    });

    server.on("error", reject);
  });

  console.log("Authorization code received. Exchanging for tokens...");
  const tokens = await exchangeCodeForTokens(od, code, verifier);

  if (!tokens.refreshToken) {
    throw new Error(
      "Microsoft did not return a refresh_token. Ensure offline_access scope is enabled."
    );
  }

  const store = new FileTokenStore(od.tokenStorePath);
  await store.saveRefreshToken(tokens.refreshToken);

  console.log(`Saved refresh_token safely to: ${od.tokenStorePath}`);
  console.log("Never commit that file! (Already ignored by .gitignore.)");
}

main().catch((err) => {
  console.error("Setup failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
