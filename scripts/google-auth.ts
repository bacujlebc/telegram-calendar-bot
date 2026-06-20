import '../src/loadEnv.js';
import http from 'node:http';
import { google } from 'googleapis';

/**
 * ONE-TIME: obtain a long-lived Google refresh token via the OAuth consent flow.
 *
 * Runs a tiny local server on the GOOGLE_REDIRECT_URI to capture the auth code,
 * exchanges it, and prints GOOGLE_REFRESH_TOKEN. The OAuth app should be in
 * "Production" status, otherwise the refresh token expires after 7 days.
 *
 *   yarn google-auth
 */

function need(key: string): string {
  const v = process.env[key];
  if (!v) {
    console.error(`✗ Missing ${key} in your environment / .env`);
    process.exit(1);
  }
  return v;
}

const clientId = need('GOOGLE_CLIENT_ID');
const clientSecret = need('GOOGLE_CLIENT_SECRET');
const redirectUri = need('GOOGLE_REDIRECT_URI');
const scope = process.env.GOOGLE_SCOPE ?? 'https://www.googleapis.com/auth/calendar.app.created';

const oauth2 = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
const authUrl = oauth2.generateAuthUrl({
  access_type: 'offline',
  prompt: 'consent', // force a refresh_token even on re-auth
  scope: [scope],
});

const redirect = new URL(redirectUri);
const port = Number(redirect.port || '80');

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url ?? '/', `http://${redirect.host}`);
  if (reqUrl.pathname !== redirect.pathname) {
    res.writeHead(404);
    res.end();
    return;
  }
  const code = reqUrl.searchParams.get('code');
  if (!code) {
    res.writeHead(400, { 'content-type': 'text/html' });
    res.end('<h2>No authorization code received.</h2>');
    return;
  }
  try {
    const { tokens } = await oauth2.getToken(code);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<h2>✅ Authorized. You can close this tab and return to the terminal.</h2>');
    if (tokens.refresh_token) {
      console.log('\n──────────────────────────────────────────────');
      console.log('Add this to your .env (keep it SECRET):\n');
      console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);
      console.log('──────────────────────────────────────────────\n');
    } else {
      console.error(
        '✗ No refresh_token returned. Revoke the app at https://myaccount.google.com/permissions and retry.',
      );
    }
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/html' });
    res.end('<h2>Token exchange failed — check the terminal.</h2>');
    console.error('✗ Token exchange failed:', err);
  } finally {
    server.close();
  }
});

server.listen(port, () => {
  console.log(`Scope: ${scope}`);
  console.log('\n1) Open this URL in a browser and authorize:\n');
  console.log(`   ${authUrl}\n`);
  console.log(`2) Waiting for the redirect to ${redirectUri} ...`);
});
