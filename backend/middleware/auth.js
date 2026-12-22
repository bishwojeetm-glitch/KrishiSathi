import jwt from 'jsonwebtoken';
import { supabase } from '../supabaseClient.js';

const JWT_SECRET = process.env.JWT_SECRET || 'krishi-sathi-super-secret-jwt-key-2026';

export function signAppToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

export function normalizeRole(role) {
  if (!role) return 'customer';
  const r = String(role).trim().toLowerCase();
  const map = {
    'customer': 'customer',
    'farmer': 'farmer',
    'dealer': 'dealer',
    'crop advisor': 'advisor',
    'advisor': 'advisor',
    'soil tester': 'soil_tester',
    'soil_tester': 'soil_tester',
    'equipment': 'equipment',
    'super admin': 'superadmin',
    'superadmin': 'superadmin',
  };
  return map[r] || r;
}

export async function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' });
  }

  const token = authHeader.slice(7);

  // First try verifying our app JWT
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    return next();
  } catch {
    // Fallback: try verifying as a Supabase Auth JWT
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const { data: profile } = await supabase
      .from('profiles')
      .select('id, name, role, email, phone, location')
      .eq('id', data.user.id)
      .single();

    req.user = {
      id: data.user.id,
      email: data.user.email,
      name: profile?.name || data.user.user_metadata?.name || 'User',
      role: normalizeRole(profile?.role || data.user.user_metadata?.role),
      supabaseToken: token,
    };
    return next();
  }
}

export function requireRole(...allowedRoles) {
  const normalizedAllowed = allowedRoles.map(normalizeRole);
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const userRole = normalizeRole(req.user.role);
    if (!normalizedAllowed.includes(userRole) && userRole !== 'superadmin') {
      return res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(', ')}. Your role: ${userRole}`,
      });
    }
    next();
  };
}
