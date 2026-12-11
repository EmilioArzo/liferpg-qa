require('./dns-config');

// Dashboard de niveles de servicio: lee liferpg_qa y muestra SLI vs SLO.
// Uso: npm run dashboard   →  http://localhost:4000
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const { calcular } = require('./sli');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const PORT = Number(process.env.QA_DASHBOARD_PORT) || 4000;
const ENTORNO = process.argv[2] || 'production';
const HTML = path.join(__dirname, '../dashboard/index.html');

let client;
async function db() {
  if (!client) {
    if (!process.env.QA_MONGODB_URI) throw new Error('Falta QA_MONGODB_URI en .env');
    client = new MongoClient(process.env.QA_MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
    await client.connect();
  }
  return client.db(process.env.QA_DB_NAME || 'liferpg_qa');
}

async function leer(horas) {
  const d = await db();
  const desde = new Date(Date.now() - horas * 3600_000);
  const filtro = { esquema: 2, tipo: 'monitoreo', entorno: ENTORNO };
  const [runs, results] = await Promise.all([
    d.collection('test_runs').find({ ...filtro, startedAt: { $gte: desde } }, {
      projection: { corrida: 1, startedAt: 1, fase: 1, saludOk: 1, integridadOk: 1, passed: 1, ejecutor: 1, version: 1, entornoServidor: 1 },
    }).toArray(),
    d.collection('test_results').find({ ...filtro, timestamp: { $gte: desde } }, {
      projection: { timestamp: 1, modulo: 1, capa: 1, accion: 1, codigo: 1, tiempoMs: 1, passed: 1, fase: 1, traceId: 1, 'ejecutor.tipo': 1, failures: 1 },
    }).toArray(),
  ]);
  return { ...calcular(runs, results), entorno: ENTORNO, horas, generado: new Date() };
}

// Bitácora de la app (colección request_logs de la base del backend): quién, qué, módulo y resultado
let appDbName = process.env.QA_APP_DB_NAME || null;
let appDbVisto = 0;
// Si hay varias bases con request_logs (producción, pruebas…), usa la que tiene el registro más reciente.
// Se vuelve a revisar cada 5 min por si producción empieza a escribir después de abrir el dashboard.
async function appDb() {
  const d = await db();
  if (process.env.QA_APP_DB_NAME) return client.db(process.env.QA_APP_DB_NAME);
  if (!appDbName || Date.now() - appDbVisto > 5 * 60 * 1000) {
    const { databases } = await client.db().admin().listDatabases({ nameOnly: true });
    let mejor = null;
    for (const { name } of databases) {
      if (['admin', 'local', 'config', d.databaseName].includes(name)) continue;
      const cols = await client.db(name).listCollections({ name: 'request_logs' }, { nameOnly: true }).toArray();
      if (!cols.length) continue;
      const [ultimo] = await client.db(name).collection('request_logs')
        .find({}, { projection: { createdAt: 1 } }).sort({ createdAt: -1 }).limit(1).toArray();
      const t = ultimo?.createdAt ? new Date(ultimo.createdAt).getTime() : 0;
      if (!mejor || t > mejor.t) mejor = { name, t };
    }
    if (!mejor) throw new Error('No encontré la colección request_logs; define QA_APP_DB_NAME en .env');
    appDbName = mejor.name;
    appDbVisto = Date.now();
  }
  return client.db(appDbName);
}

async function leerBitacora({ quien, traza, limite }) {
  const filtro = {};
  if (quien) {
    const rx = { $regex: quien.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filtro.$or = [{ userEmail: rx }, { userId: rx }]; // por correo o por id de usuario
  }
  if (traza) filtro.traceId = { $regex: '^' + traza.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
  const d = await appDb();
  const filas = await d.collection('request_logs').find(filtro, {
    projection: { createdAt: 1, userEmail: 1, userId: 1, module: 1, action: 1, statusCode: 1, result: 1, durationMs: 1, traceId: 1 },
  }).sort({ createdAt: -1 }).limit(limite).toArray();
  return { base: appDbName, filas };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/api/sli') {
      const horas = Math.min(Math.max(Number(url.searchParams.get('horas')) || 24, 1), 24 * 90);
      const data = await leer(horas);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(data));
    }
    if (url.pathname === '/api/bitacora') {
      const data = await leerBitacora({
        quien: url.searchParams.get('quien') || '',
        traza: url.searchParams.get('traza') || '',
        limite: Math.min(Number(url.searchParams.get('limite')) || 50, 500),
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(data));
    }
    if (url.pathname === '/chart.js') { // Chart.js local: el tablero funciona sin internet
      const js = fs.readFileSync(path.join(__dirname, '../node_modules/chart.js/dist/chart.umd.js'));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(js);
    }
    if (url.pathname === '/') {
      const html = fs.readFileSync(HTML);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    res.writeHead(404).end();
  } catch (err) {
    if (res.headersSent) return res.end();
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: err.message }));
  }
}).listen(PORT, () => console.log(`Dashboard de niveles de servicio (${ENTORNO}): http://localhost:${PORT}`));
