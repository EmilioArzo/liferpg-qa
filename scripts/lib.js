require('./dns-config');

// Funciones compartidas por run.js y setup-qa.js.
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

function readEnvironment(envName) {
  const file = path.join(ROOT, `environments/${envName}.postman_environment.json`);
  if (!fs.existsSync(file)) throw new Error(`No existe el entorno "${envName}" (${file}).`);
  const values = JSON.parse(fs.readFileSync(file, 'utf8')).values;
  return { file, get: (key) => values.find((v) => v.key === key)?.value ?? '' };
}

// URL que se probará: QA_BASE_URL (si existe) o la del entorno elegido.
function resolveBaseUrl(envName) {
  return (process.env.QA_BASE_URL || readEnvironment(envName).get('baseUrl')).replace(/\/+$/, '');
}

// Token de Firebase del usuario QA (null si no hay credenciales en .env).
async function getFirebaseToken() {
  const { QA_FIREBASE_API_KEY: key, QA_FIREBASE_EMAIL: email, QA_FIREBASE_PASSWORD: password } = process.env;
  if (!key || !email || !password) return null;
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Firebase rechazó el inicio de sesión del usuario QA: ${body.error?.message ?? res.status}`);
  return body.idToken;
}

// Encabezados de identidad: token en producción, x-user-id solo en local.
function authHeaders(token, envName) {
  if (token) return { Authorization: `Bearer ${token}` };
  const devId = readEnvironment(envName).get('testUserId');
  return devId ? { 'x-user-id': devId } : {};
}

async function api(baseUrl, headers, method, route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

// "oziel.pavon@outlook.com" → "oz***@outlook.com" (el log no guarda correos completos)
function maskEmail(email) {
  const [user, domain] = String(email || '').split('@');
  return domain ? `${user.slice(0, 2)}***@${domain}` : '';
}
const maskEmailsIn = (text) => String(text).replace(/([\w.+-]{2})[\w.+-]*@([\w-]+\.[\w.]+)/g, '$1***@$2');

// Últimos 6 caracteres del uid de Firebase, leído del token (sin guardar el token).
function shortUidFromToken(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return String(payload.user_id || payload.sub || '').slice(-6) || null;
  } catch {
    return null;
  }
}

module.exports = { ROOT, readEnvironment, resolveBaseUrl, getFirebaseToken, authHeaders, api, maskEmail, maskEmailsIn, shortUidFromToken };
