import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { supabase, createScopedClient } from './supabaseClient.js';
import { authenticateToken, requireRole, normalizeRole, signAppToken } from './middleware/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'krishi-sathi-backend', timestamp: new Date().toISOString() });
});

// ============================================================
// AUTHENTICATION (Role-based via Supabase Auth + profiles)
// ============================================================
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, phone, password, role, location } = req.body;
    const normalizedRole = normalizeRole(role || 'customer');
    const authEmail = email && email.includes('@') ? email.trim().toLowerCase() : `${String(phone || email).replace(/\D/g, '')}@krishisathi.local`;

    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const { data: authData, error: authError } = await supabase.auth.signUp({
      email: authEmail,
      password,
      options: {
        data: {
          name: name || 'User',
          role: normalizedRole,
          phone: phone || null,
          location: location || null,
        },
      },
    });

    if (authError) {
      return res.status(400).json({ error: authError.message });
    }

    const userId = authData.user?.id;
    if (userId) {
      const client = authData.session?.access_token ? createScopedClient(authData.session.access_token) : supabase;
      await client.from('profiles').upsert({
        id: userId,
        name: name || 'User',
        role: normalizedRole,
        email: authEmail,
        phone: phone || null,
        location: location || null,
      });
    }

    const userPayload = {
      id: userId,
      name: name || 'User',
      role: normalizedRole,
      email: authEmail,
      phone: phone || null,
      location: location || null,
    };

    const token = signAppToken({
      ...userPayload,
      supabaseToken: authData.session?.access_token || null,
    });

    return res.status(201).json({
      token,
      supabaseSession: authData.session,
      user: userPayload,
    });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Internal server error during registration' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, email, password, expectedRole } = req.body;
    const rawId = (email || identifier || '').trim().toLowerCase();

    if (!rawId || !password) {
      return res.status(400).json({ error: 'Identifier/email and password are required' });
    }

    let loginEmail = rawId;
    // If identifier is a phone number, look up email in profiles
    if (!rawId.includes('@')) {
      const { data: profileByPhone } = await supabase
        .from('profiles')
        .select('email')
        .eq('phone', rawId)
        .maybeSingle();
      loginEmail = profileByPhone?.email || `${rawId.replace(/\D/g, '')}@krishisathi.local`;
    }

    const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
      email: loginEmail,
      password,
    });

    let authUser = authData?.user || null;
    let supabaseSession = authData?.session || null;

    if (authError || !authUser) {
      // Fallback for seeded demo profiles if Supabase Auth schema/password differs
      const demoPasswords = {
        '9801111111@krishi.local': 'farmer1',
        '9802222222@krishi.local': 'farmer2',
        '9803333333@krishi.local': 'customer1',
        '9806666666@krishi.local': 'dealer1',
        '9807777777@krishi.local': 'rent1',
        'admin@krishi.com': 'admin123',
      };
      if (demoPasswords[loginEmail] && demoPasswords[loginEmail] === password) {
        const { data: demoProfile } = await supabase
          .from('profiles')
          .select('id, name, role, email, phone, location')
          .eq('email', loginEmail)
          .maybeSingle();
        if (demoProfile) {
          authUser = { id: demoProfile.id, email: demoProfile.email, user_metadata: { name: demoProfile.name, role: demoProfile.role } };
        }
      }
      if (!authUser) {
        return res.status(401).json({ error: authError?.message || 'Invalid credentials' });
      }
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('id, name, role, email, phone, location')
      .eq('id', authUser.id)
      .maybeSingle();

    const userRole = normalizeRole(profile?.role || authUser.user_metadata?.role || 'customer');

    if (expectedRole && normalizeRole(expectedRole) !== userRole) {
      return res.status(403).json({
        error: `Role mismatch: this account is registered as "${userRole}", not "${normalizeRole(expectedRole)}".`,
      });
    }

    const userPayload = {
      id: authUser.id,
      name: profile?.name || authUser.user_metadata?.name || 'User',
      role: userRole,
      email: profile?.email || authUser.email,
      phone: profile?.phone || authUser.user_metadata?.phone || null,
      location: profile?.location || null,
    };

    const token = signAppToken({
      ...userPayload,
      supabaseToken: supabaseSession?.access_token || null,
    });

    return res.json({
      token,
      supabaseSession,
      user: userPayload,
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Internal server error during login' });
  }
});

app.get('/api/auth/me', authenticateToken, (req, res) => {
  res.json({ user: req.user });
});

// ============================================================
// PUBLIC CATALOG & CONTENT ROUTES
// ============================================================
app.get('/api/products', async (_req, res) => {
  const { data, error } = await supabase.from('products').select('*').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

function normalizeProductPayload(body) {
  const src = body || {};
  const allowed = [
    'name', 'price', 'stock', 'unit', 'category', 'image',
    'moq', 'location', 'description', 'status', 'seller',
    'seller_role', 'listing_type', 'verified'
  ];
  const payload = {};
  for (const key of allowed) {
    if (src[key] !== undefined) payload[key] = src[key];
  }
  if (src.listingType !== undefined && payload.listing_type === undefined) {
    payload.listing_type = src.listingType;
  }
  if (src.sellerRole !== undefined && payload.seller_role === undefined) {
    payload.seller_role = src.sellerRole;
  }
  return payload;
}

app.post('/api/products', authenticateToken, requireRole('farmer', 'dealer', 'equipment', 'superadmin'), async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const payload = {
    ...normalizeProductPayload(req.body || {}),
    seller_id: req.user.id,
    seller: req.body.seller || req.user.name,
    seller_role: req.user.role,
  };
  const { data, error } = await client.from('products').insert(payload).select().single();
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.post('/api/products/bulk-delete', authenticateToken, requireRole('farmer', 'dealer', 'equipment', 'superadmin'), async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'Product IDs array is required' });
  }
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('products').delete().in('id', ids);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: ids.length, ids });
});

app.put('/api/products/:id', authenticateToken, requireRole('farmer', 'dealer', 'equipment', 'superadmin'), async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const payload = normalizeProductPayload(req.body || {});
  delete payload.id;
  delete payload.created_at;
  delete payload.seller_id;
  const { data, error } = await client.from('products').update(payload).eq('id', req.params.id).select().single();
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/products/:id', authenticateToken, requireRole('farmer', 'dealer', 'equipment', 'superadmin'), async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('products').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

const ESEWA_MERCHANT_CODE = process.env.ESEWA_MERCHANT_CODE || 'EPAYTEST';
const ESEWA_SECRET_KEY = process.env.ESEWA_SECRET_KEY || '8gBm/:&EnhH.1/q';
const ESEWA_PAYMENT_URL = process.env.ESEWA_PAYMENT_URL || 'https://rc-epay.esewa.com.np/api/epay/main/v2/form';
const ESEWA_STATUS_URL = process.env.ESEWA_STATUS_URL || 'https://rc.esewa.com.np/api/epay/transaction/status/';
const ESEWA_MODE = (process.env.ESEWA_MODE || 'live').toLowerCase();
const ESEWA_TEST_IDS = (process.env.ESEWA_TEST_IDS || '9806800001,9806800002,9806800003,9806800004,9806800005').split(',').map((s) => s.trim());
const ESEWA_TEST_PASSWORD = process.env.ESEWA_TEST_PASSWORD || 'Nepal@123';
const ESEWA_TEST_MPIN = process.env.ESEWA_TEST_MPIN || '1122';
const ESEWA_TEST_TOKEN = process.env.ESEWA_TEST_TOKEN || '123456';

function generateEsewaSignature(message) {
  return crypto.createHmac('sha256', ESEWA_SECRET_KEY).update(message).digest('base64');
}

async function isEsewaHostReachable(urlStr) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    await fetch(urlStr, { method: 'HEAD', signal: controller.signal });
    return true;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

app.use(express.urlencoded({ extended: true }));

app.post('/api/payments/initiate', async (req, res) => {
  const { method, amount, items, origin } = req.body;
  const normalizedMethod = String(method || 'cod').toLowerCase();
  if (!['esewa', 'cod'].includes(normalizedMethod)) {
    return res.status(400).json({ error: 'Unsupported payment method. Only eSewa and Cash on Delivery (cod) are supported.' });
  }

  const numericAmount = Math.max(0, Number(amount || 0));
  if (normalizedMethod === 'cod') {
    const refId = `KS-COD-${Date.now()}`;
    return res.json({
      ok: true,
      method: 'cod',
      amount: numericAmount,
      transactionId: refId,
      status: 'Confirmed (Cash on Delivery)',
      itemsCount: Array.isArray(items) ? items.length : 0,
    });
  }

  // Official eSewa ePay v2 HMAC-SHA256 signed payload
  const transaction_uuid = `KS-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const total_amount = Number(numericAmount.toFixed(2));
  const amountStr = String(total_amount);
  const message = `total_amount=${amountStr},transaction_uuid=${transaction_uuid},product_code=${ESEWA_MERCHANT_CODE}`;
  const signature = generateEsewaSignature(message);
  const baseUrl = (origin && /^https?:\/\//i.test(origin) ? origin : `http://localhost:${PORT}`).replace(/\/+$/, '');

  let paymentUrl = ESEWA_PAYMENT_URL;
  let modeUsed = 'live_sandbox';
  if (ESEWA_MODE === 'local') {
    paymentUrl = `${baseUrl}/api/payments/esewa/sandbox`;
    modeUsed = 'local_sandbox';
  } else if (ESEWA_MODE === 'auto') {
    const reachable = await isEsewaHostReachable(ESEWA_PAYMENT_URL);
    if (!reachable) {
      paymentUrl = `${baseUrl}/api/payments/esewa/sandbox`;
      modeUsed = 'local_sandbox_fallback';
    }
  }

  return res.json({
    ok: true,
    method: 'esewa',
    mode: modeUsed,
    paymentUrl,
    transactionId: transaction_uuid,
    amount: total_amount,
    status: 'Initiated via eSewa ePay v2',
    itemsCount: Array.isArray(items) ? items.length : 0,
    fields: {
      amount: amountStr,
      tax_amount: '0',
      total_amount: amountStr,
      transaction_uuid,
      product_code: ESEWA_MERCHANT_CODE,
      product_service_charge: '0',
      product_delivery_charge: '0',
      success_url: `${baseUrl}/?esewa=success`,
      failure_url: `${baseUrl}/?esewa=failure`,
      signed_field_names: 'total_amount,transaction_uuid,product_code',
      signature,
    },
  });
});

// Built-in local eSewa ePay v2 Sandbox checkout page (used automatically when rc-epay.esewa.com.np times out)
app.post('/api/payments/esewa/sandbox', (req, res) => {
  const { total_amount = '0', transaction_uuid = '', product_code = ESEWA_MERCHANT_CODE, success_url = '/', failure_url = '/' } = req.body || {};
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>eSewa ePay v2 Sandbox</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#f1f5f9;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;color:#111827;}
    .card{background:#fff;border-radius:14px;box-shadow:0 12px 35px rgba(0,0,0,.1);max-width:420px;width:100%;overflow:hidden;}
    .head{background:#60BB46;color:#fff;padding:1.25rem 1.5rem;display:flex;justify-content:space-between;align-items:center;}
    .head h2{margin:0;font-size:1.25rem;}
    .badge{background:rgba(255,255,255,.22);padding:0.2rem 0.55rem;border-radius:999px;font-size:.7rem;font-weight:700;}
    .body{padding:1.5rem;}
    .amt{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:.85rem 1rem;display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;}
    .amt strong{color:#15803d;font-size:1.25rem;}
    label{display:block;font-size:.8rem;font-weight:600;margin:.6rem 0 .25rem;color:#374151;}
    input{width:100%;box-sizing:border-box;padding:.6rem .75rem;border:1.5px solid #d1d5db;border-radius:8px;font-size:.9rem;}
    .hint{font-size:.75rem;color:#6b7280;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:.6rem .75rem;margin:.85rem 0;}
    .btns{display:flex;gap:.65rem;margin-top:1rem;}
    button{flex:1;padding:.7rem;border:none;border-radius:8px;font-weight:700;cursor:pointer;font-size:.9rem;}
    .pay{background:#60BB46;color:#fff;}
    .cancel{background:#e5e7eb;color:#374151;}
    .err{color:#dc2626;font-size:.8rem;margin-top:.5rem;display:none;}
  </style>
</head>
<body>
  <div class="card">
    <div class="head"><h2>eSewa</h2><span class="badge">SANDBOX MODE</span></div>
    <div class="body">
      <p style="font-size:.78rem;color:#6b7280;margin:0 0 .8rem;"><code>rc-epay.esewa.com.np</code> timed out, so this transaction is running in the local eSewa ePay v2 Sandbox simulator using the official test credentials.</p>
      <div class="amt"><span>Total Amount</span><strong>NPR ${String(total_amount).replace(/</g,'&lt;')}</strong></div>
      <div style="font-size:.75rem;color:#6b7280;margin-bottom:.75rem;">Merchant: <b>${String(product_code).replace(/</g,'&lt;')}</b> · Txn: <b>${String(transaction_uuid).replace(/</g,'&lt;')}</b></div>
      <label>eSewa ID</label>
      <input id="esewaId" placeholder="Enter eSewa ID" autocomplete="off" value="" />
      <label>Password</label>
      <input id="esewaPass" type="password" placeholder="Enter password" autocomplete="off" value="" />
      <label>MPIN</label>
      <input id="esewaMpin" type="password" placeholder="Enter MPIN" autocomplete="off" value="" />
      <label>Token</label>
      <input id="esewaToken" placeholder="Enter OTP Token" autocomplete="off" value="" />
      <div class="err" id="errBox">Invalid eSewa credentials. Please check your ID, Password, MPIN, and Token.</div>
      <div class="btns">
        <button class="cancel" type="button" onclick="window.location.href='${String(failure_url).replace(/'/g, '')}'">Cancel</button>
        <button class="pay" type="button" onclick="completePay()">Pay NPR ${String(total_amount).replace(/</g,'&lt;')}</button>
      </div>
    </div>
  </div>
  <script>
    async function completePay() {
      const res = await fetch('/api/payments/esewa/sandbox/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          esewaId: document.getElementById('esewaId').value.trim(),
          password: document.getElementById('esewaPass').value,
          mpin: document.getElementById('esewaMpin').value.trim(),
          token: document.getElementById('esewaToken').value.trim(),
          total_amount: ${JSON.stringify(String(total_amount))},
          transaction_uuid: ${JSON.stringify(String(transaction_uuid))},
          product_code: ${JSON.stringify(String(product_code))},
          success_url: ${JSON.stringify(String(success_url))}
        })
      });
      const data = await res.json();
      if (!data.ok) {
        document.getElementById('errBox').style.display = 'block';
        return;
      }
      window.location.href = data.redirectUrl;
    }
  </script>
</body>
</html>`;
  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

app.post('/api/payments/esewa/sandbox/complete', (req, res) => {
  const { esewaId, password, mpin, token, total_amount, transaction_uuid, product_code, success_url } = req.body || {};
  const validId = ESEWA_TEST_IDS.includes(String(esewaId || '').trim());
  const validPass = String(password || '') === ESEWA_TEST_PASSWORD;
  const validMpin = String(mpin || '').trim() === ESEWA_TEST_MPIN;
  const validToken = String(token || '').trim() === ESEWA_TEST_TOKEN;
  if (!validId || !validPass || !validMpin || !validToken) {
    return res.status(401).json({ ok: false, error: 'Invalid eSewa credentials. Please check your ID, Password, MPIN, and Token.' });
  }
  const transaction_code = 'TEST' + String(Date.now()).slice(-6);
  const signed_field_names = 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names';
  const payload = {
    transaction_code,
    status: 'COMPLETE',
    total_amount: String(total_amount),
    transaction_uuid: String(transaction_uuid),
    product_code: String(product_code || ESEWA_MERCHANT_CODE),
    signed_field_names,
  };
  const message = signed_field_names.split(',').map((f) => `${f}=${payload[f]}`).join(',');
  payload.signature = generateEsewaSignature(message);
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64');
  const sep = String(success_url || '/').includes('?') ? '&' : '?';
  return res.json({ ok: true, redirectUrl: `${success_url}${sep}data=${encodeURIComponent(encoded)}` });
});

app.get('/api/payments/esewa/verify', async (req, res) => {
  try {
    const encodedData = String(req.query.data || '');
    if (!encodedData) {
      return res.status(400).json({ ok: false, error: 'Missing eSewa response data' });
    }
    const decodedJson = Buffer.from(encodedData, 'base64').toString('utf8');
    const payload = JSON.parse(decodedJson);

    const signedFields = String(payload.signed_field_names || '')
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean);
    const message = signedFields.map((f) => `${f}=${payload[f]}`).join(',');
    const expectedSig = generateEsewaSignature(message);

    if (payload.signature && expectedSig !== payload.signature) {
      return res.status(400).json({ ok: false, error: 'Invalid eSewa signature' });
    }

    let verifiedStatus = payload.status || 'UNKNOWN';
    if (payload.transaction_uuid && payload.total_amount) {
      try {
        const cleanTotal = String(payload.total_amount).replace(/,/g, '');
        const checkUrl = `${ESEWA_STATUS_URL}?product_code=${encodeURIComponent(payload.product_code || ESEWA_MERCHANT_CODE)}&total_amount=${encodeURIComponent(cleanTotal)}&transaction_uuid=${encodeURIComponent(payload.transaction_uuid)}`;
        const statusRes = await fetch(checkUrl);
        if (statusRes.ok) {
          const statusData = await statusRes.json();
          if (statusData.status) verifiedStatus = statusData.status;
        }
      } catch (_) {
        // Keep signature-verified status if sandbox status API is temporarily unreachable
      }
    }

    return res.json({
      ok: verifiedStatus === 'COMPLETE',
      status: verifiedStatus,
      transactionId: payload.transaction_uuid,
      transactionCode: payload.transaction_code,
      totalAmount: payload.total_amount,
    });
  } catch (err) {
    console.error('eSewa verify error:', err);
    return res.status(400).json({ ok: false, error: 'Failed to verify eSewa payment data' });
  }
});

app.get('/api/blogs', async (_req, res) => {
  const { data, error } = await supabase.from('blogs').select('*').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

function mapCommonFields(body) {
  const src = { ...(body || {}) };
  const renameMap = {
    minDays: 'min_days',
    ownerName: 'owner_name',
    ownerPhone: 'owner_phone',
    ownerEmail: 'owner_email',
    listingType: 'listing_type',
    sellerRole: 'seller_role',
    sellerId: 'seller_id',
    longDesc: 'body',
    sortOrder: 'sort_order',
  };
  for (const [camel, snake] of Object.entries(renameMap)) {
    if (src[camel] !== undefined && src[snake] === undefined) {
      src[snake] = src[camel];
    }
    delete src[camel];
  }
  delete src._syncedToSupabase;
  delete src.id;
  delete src.created_at;
  delete src.createdAt;
  delete src.updatedAt;
  delete src.updated_at;
  return src;
}

async function safeInsert(client, table, rawPayload) {
  const payload = mapCommonFields(rawPayload);
  for (let attempt = 0; attempt < 12; attempt++) {
    const { data, error } = await client.from(table).insert(payload).select().single();
    if (!error) return { data, error: null };
    const m = String(error.message || '').match(/Could not find the '([^']+)' column/);
    if (m && m[1] && m[1] in payload) {
      console.warn(`[safeInsert:${table}] Dropping unknown column '${m[1]}'`);
      delete payload[m[1]];
      continue;
    }
    return { data: null, error };
  }
  return { data: null, error: { message: `Too many unknown columns for ${table}` } };
}

async function safeUpdate(client, table, id, rawPayload) {
  const payload = mapCommonFields(rawPayload);
  for (let attempt = 0; attempt < 12; attempt++) {
    const { data, error } = await client.from(table).update(payload).eq('id', id).select().single();
    if (!error) return { data, error: null };
    const m = String(error.message || '').match(/Could not find the '([^']+)' column/);
    if (m && m[1] && m[1] in payload) {
      console.warn(`[safeUpdate:${table}] Dropping unknown column '${m[1]}'`);
      delete payload[m[1]];
      continue;
    }
    return { data: null, error };
  }
  return { data: null, error: { message: `Too many unknown columns for ${table}` } };
}

app.post('/api/blogs', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const raw = { ...(req.body || {}) };
  if (!raw.date) raw.date = new Date().toISOString().slice(0, 10);
  raw.author_id = req.user.id;
  const { data, error } = await safeInsert(client, 'blogs', raw);
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.put('/api/blogs/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeUpdate(client, 'blogs', req.params.id, req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/blogs/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('blogs').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

app.get('/api/brands', async (_req, res) => {
  const { data, error } = await supabase.from('brands').select('*').order('id', { ascending: true });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

app.post('/api/brands', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeInsert(client, 'brands', req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.put('/api/brands/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeUpdate(client, 'brands', req.params.id, req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/brands/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('brands').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

app.get('/api/campaigns', async (_req, res) => {
  const { data, error } = await supabase.from('campaigns').select('*').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

app.post('/api/campaigns', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeInsert(client, 'campaigns', req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.put('/api/campaigns/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeUpdate(client, 'campaigns', req.params.id, req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/campaigns/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('campaigns').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

app.get('/api/videos', async (_req, res) => {
  const { data, error } = await supabase.from('videos').select('*').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

app.post('/api/videos', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeInsert(client, 'videos', req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.put('/api/videos/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeUpdate(client, 'videos', req.params.id, req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/videos/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('videos').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

app.get('/api/rent-equipment', async (_req, res) => {
  const { data, error } = await supabase.from('rent_equipment').select('*').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

app.post('/api/rent-equipment', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeInsert(client, 'rent_equipment', { ...(req.body || {}), owner_id: req.user.id });
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.put('/api/rent-equipment/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeUpdate(client, 'rent_equipment', req.params.id, req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/rent-equipment/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('rent_equipment').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

app.get('/api/hero-slides', async (_req, res) => {
  const { data, error } = await supabase.from('hero_slides').select('*').order('sort_order', { ascending: true });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

app.post('/api/hero-slides', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeInsert(client, 'hero_slides', req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.put('/api/hero-slides/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await safeUpdate(client, 'hero_slides', req.params.id, req.body || {});
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

app.delete('/api/hero-slides/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('hero_slides').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true, id: req.params.id });
});

// ============================================================
// PROTECTED CART & ORDERS ROUTES
// ============================================================
app.get('/api/cart', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await client.from('cart_items').select('*').eq('user_id', req.user.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json(data || []);
});

app.post('/api/cart', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { data, error } = await client
    .from('cart_items')
    .insert({ ...req.body, user_id: req.user.id })
    .select()
    .single();
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

app.delete('/api/cart/:id', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const { error } = await client.from('cart_items').delete().eq('id', req.params.id).eq('user_id', req.user.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ deleted: true });
});

app.get('/api/orders', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  let query = client.from('orders').select('*').order('created_at', { ascending: false });
  const role = String(req.user.role || '').toLowerCase();
  if (role === 'customer') {
    query = query.eq('buyer_id', req.user.id);
  }
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  let rows = Array.isArray(data) ? data : [];
  if (role !== 'superadmin' && role !== 'admin' && role !== 'customer') {
    const uid = String(req.user.id || '');
    const uname = String(req.user.name || '').trim().toLowerCase();
    rows = rows.filter((o) => {
      if (!o) return false;
      if (uid && (String(o.buyer_id || '') === uid || String(o.seller_id || '') === uid)) return true;
      if (uname && (String(o.buyer || '').trim().toLowerCase() === uname || String(o.seller || '').trim().toLowerCase() === uname)) return true;
      if (!o.seller_id && role && String(o.seller_role || '').toLowerCase() === role) return true;
      return false;
    });
  }
  res.json(rows);
});

app.post('/api/orders', authenticateToken, async (req, res) => {
  const client = req.user.supabaseToken ? createScopedClient(req.user.supabaseToken) : supabase;
  const {
    product, product_id, quantity, unit, price, total, buyer, buyer_role,
    buyer_phone, buyer_email, delivery_location,
    seller, seller_id, seller_role, status, date, payment_method, payment_info
  } = req.body || {};
  const payload = {
    product,
    product_id: product_id || null,
    quantity,
    unit,
    price,
    total,
    buyer: buyer || req.user.name,
    buyer_id: req.user.id,
    buyer_role: buyer_role || req.user.role,
    buyer_phone: buyer_phone || '',
    buyer_email: buyer_email || '',
    delivery_location: delivery_location || '',
    seller: seller || 'Unknown',
    seller_id: seller_id || null,
    seller_role: seller_role || '',
    status: status || 'Pending',
    date: date || new Date().toISOString().slice(0, 10),
    payment_method: payment_method || 'cod',
    payment_info: payment_info || '',
  };
  const { data, error } = await safeInsert(client, 'orders', payload);
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json(data);
});

// Serve built React + Vite frontend from single server
const frontendDistPath = path.resolve(__dirname, '../frontend/dist');
app.use(express.static(frontendDistPath));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  res.sendFile(path.join(frontendDistPath, 'index.html'));
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Krishi Sathi full-stack server running on http://localhost:${PORT}`);
  });
}

export default app;
