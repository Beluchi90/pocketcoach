/**
 * Supabase connection helper — validates config and tests connectivity on startup.
 */

const dns = require('dns').promises;
const { createClient } = require('@supabase/supabase-js');

const URL_PATTERN = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/i;

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
  const key =
    (process.env.SUPABASE_ANON_KEY || '').trim() ||
    (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();

  return { url, key };
}

function validateSupabaseUrl(url) {
  if (!url) {
    return { valid: false, error: 'SUPABASE_URL is missing' };
  }

  if (!url.startsWith('https://')) {
    return {
      valid: false,
      error: 'SUPABASE_URL must start with https:// (not http://)',
    };
  }

  const match = url.match(URL_PATTERN);
  if (!match) {
    return {
      valid: false,
      error:
        'SUPABASE_URL must look like https://YOUR_PROJECT_REF.supabase.co',
    };
  }

  return { valid: true, projectRef: match[1] };
}

function validateSupabaseKey(key) {
  if (!key) {
    return { valid: false, error: 'SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY) is missing' };
  }

  if (key.startsWith('sb_publishable_') || key.startsWith('eyJ')) {
    return { valid: true, type: key.startsWith('sb_publishable_') ? 'publishable' : 'legacy-anon-jwt' };
  }

  return {
    valid: false,
    error:
      'Key should be your Publishable key (sb_publishable_...) or legacy anon JWT (eyJ...). Copy from Dashboard → Settings → API Keys',
  };
}

async function resolveProjectHost(projectRef) {
  const hostname = `${projectRef}.supabase.co`;
  try {
    const addresses = await dns.resolve4(hostname);
    return { ok: true, hostname, addresses };
  } catch (err) {
    return { ok: false, hostname, code: err.code, message: err.message };
  }
}

function createSupabaseClient(url, key) {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Run on server startup. Logs clear success/failure diagnostics.
 * @returns {{ ok: boolean, client: import('@supabase/supabase-js').SupabaseClient | null, details: object }}
 */
async function testSupabaseConnection() {
  const { url, key } = getSupabaseConfig();
  const details = { url: url || '(not set)', keyType: null, projectRef: null };

  console.log('\n--- Supabase connection test ---');

  const urlCheck = validateSupabaseUrl(url);
  if (!urlCheck.valid) {
    console.error(`❌ URL invalid: ${urlCheck.error}`);
    printFixHints();
    return { ok: false, client: null, details: { ...details, error: urlCheck.error } };
  }

  details.projectRef = urlCheck.projectRef;
  console.log(`✓ URL format OK (project ref: ${urlCheck.projectRef})`);

  const keyCheck = validateSupabaseKey(key);
  if (!keyCheck.valid) {
    console.error(`❌ API key invalid: ${keyCheck.error}`);
    printFixHints();
    return { ok: false, client: null, details: { ...details, error: keyCheck.error } };
  }

  details.keyType = keyCheck.type;
  console.log(`✓ API key format OK (${keyCheck.type})`);

  const dnsResult = await resolveProjectHost(urlCheck.projectRef);
  if (!dnsResult.ok) {
    console.error(`❌ DNS lookup failed for ${dnsResult.hostname}`);
    console.error(`   Code: ${dnsResult.code} — ${dnsResult.message}`);
    console.error(
      '\n   This usually means the project ref in SUPABASE_URL is wrong,',
    );
    console.error('   the project was deleted/paused, or you copied the URL incorrectly.');
    console.error('   Open https://supabase.com/dashboard → your project → Settings → API');
    console.error('   Copy the exact "Project URL" shown there.\n');
    printFixHints();
    return {
      ok: false,
      client: null,
      details: { ...details, dns: dnsResult },
    };
  }

  console.log(`✓ DNS resolved: ${dnsResult.hostname} → ${dnsResult.addresses.join(', ')}`);

  const client = createSupabaseClient(url, key);

  try {
    const { error } = await client.from('users').select('id').limit(1);

    if (error) {
      if (error.code === 'PGRST205' || error.message?.includes('does not exist')) {
        console.warn('⚠ Connected to Supabase, but table "users" not found.');
        console.warn('  Run the SQL schema from README.md in the Supabase SQL editor.');
        return { ok: true, client, details: { ...details, warning: 'users table missing' } };
      }

      console.error(`❌ Supabase API error: ${error.message} (code: ${error.code || 'n/a'})`);
      if (error.message?.includes('Invalid API key') || error.code === '401') {
        console.error('   Check SUPABASE_ANON_KEY matches the publishable/anon key in your dashboard.');
      }
      return { ok: false, client: null, details: { ...details, apiError: error } };
    }

    console.log('✅ Supabase connected successfully!\n');
    return { ok: true, client, details };
  } catch (err) {
    const msg = err.message || String(err);
    console.error(`❌ Request failed: ${msg}`);
    if (msg.includes('ENOTFOUND') || msg.includes('fetch failed')) {
      console.error('   Network/DNS issue — verify SUPABASE_URL in the dashboard.');
    }
    printFixHints();
    return { ok: false, client: null, details: { ...details, error: msg } };
  }
}

function printFixHints() {
  console.log('\nHow to fix:');
  console.log('1. Go to https://supabase.com/dashboard');
  console.log('2. Open your project (or create one)');
  console.log('3. Settings → API → copy "Project URL" exactly');
  console.log('4. Copy "Publishable key" (sb_publishable_...) or legacy "anon" key');
  console.log('5. Update .env and restart: node index.js\n');
}

module.exports = {
  getSupabaseConfig,
  validateSupabaseUrl,
  validateSupabaseKey,
  resolveProjectHost,
  createSupabaseClient,
  testSupabaseConnection,
};
