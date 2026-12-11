// Una corrida de pruebas: despierta la API, limpia restos [QA], ejecuta la colección con
// Newman y guarda el log en MongoDB (liferpg_qa). Nunca guarda tokens ni cuerpos de respuesta.
//
// Uso: node scripts/run.js [entorno] [coleccion]
//   entorno:   production (por defecto) | local | testing
//   coleccion: liferpg (por defecto, la del monitoreo) | hallazgos (defectos conocidos, a mano)
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const newman = require('newman');
const { MongoClient } = require('mongodb');
const lib = require('./lib');

const envName = process.argv[2] || 'production';
const collectionName = process.argv[3] || 'liferpg';
const ESQUEMA = 2;
const LOCK = path.join(lib.ROOT, 'reports/.corrida.lock');

// "Salud · Servidor" → { capa: 'salud', modulo: 'Servidor' }; "Funcional · M02" → M02
function capaYModulo(folderName) {
  const [capa = 'otra', modulo = 'Servidor'] = String(folderName || '').split(' · ');
  return { capa: capa.trim().toLowerCase(), modulo: modulo.trim() };
}

// ───────── Candado: una sola corrida a la vez (cron y manual comparten el usuario QA) ─────────
function tomarCandado() {
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  try {
    fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    const edadMs = Date.now() - fs.statSync(LOCK).mtimeMs;
    if (edadMs > 10 * 60_000) { // candado de una corrida que murió: se reemplaza
      fs.writeFileSync(LOCK, String(process.pid));
      return true;
    }
    return false;
  }
}
const soltarCandado = () => fs.rmSync(LOCK, { force: true });

// ───────── Calentamiento: Render gratuito se duerme; se mide y se registra, no se esconde ─────────
async function warmUp(baseUrl) {
  const inicio = Date.now();
  let intentos = 0;
  while (Date.now() - inicio < 120_000) {
    intentos += 1;
    try {
      const res = await fetch(`${baseUrl}/estado`, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: true, intentos, ms: Date.now() - inicio, uptimeSeconds: body.uptimeSeconds ?? null };
      }
    } catch { /* sigue intentando */ }
    await new Promise((r) => setTimeout(r, 5000));
  }
  return { ok: false, intentos, ms: Date.now() - inicio, uptimeSeconds: null };
}

// ───────── Barrido: borra lo [QA] que haya dejado una corrida que se cortó a la mitad ─────────
async function barrido(baseUrl, headers) {
  const res = { diario: 0, recompensas: 0, error: null };
  try {
    const diario = await lib.api(baseUrl, headers, 'GET', '/animo/diario');
    for (const e of Array.isArray(diario.data) ? diario.data : []) {
      if (String(e.text).startsWith('[QA]')) {
        if ((await lib.api(baseUrl, headers, 'DELETE', `/animo/diario/${e.id}`)).status === 204) res.diario += 1;
      }
    }
    const tienda = await lib.api(baseUrl, headers, 'GET', '/tienda/articulos');
    for (const a of Array.isArray(tienda.data) ? tienda.data : []) {
      if (a.isCustom && String(a.name).startsWith('[QA]')) {
        if ((await lib.api(baseUrl, headers, 'DELETE', `/tienda/recompensas/${a.id}`)).status === 204) res.recompensas += 1;
      }
    }
  } catch (err) {
    res.error = err.message;
  }
  return res;
}

// Hora real de cada petición (Newman no la guarda en el resumen)
const horaPorPeticion = new Map();

function runNewman(vars) {
  return new Promise((resolve, reject) => {
    newman.run(
      {
        collection: path.join(lib.ROOT, `collections/${collectionName}.postman_collection.json`),
        environment: lib.readEnvironment(envName).file,
        envVar: Object.entries(vars).filter(([, v]) => v != null && v !== '').map(([key, value]) => ({ key, value: String(value) })),
        reporters: ['cli'],
        reporter: { cli: { noSummary: false } },
        timeoutRequest: 30_000,
      },
      (err, summary) => (err ? reject(err) : resolve(summary)),
    ).on('request', (err, args) => horaPorPeticion.set(args.cursor.ref, new Date()));
  });
}

function buildLog(summary, ctx) {
  const { executions } = summary.run;

  const results = executions.map((e) => {
    const { capa, modulo } = capaYModulo(e.item.parent()?.name);
    const assertions = (e.assertions || []).filter((a) => !a.skipped);
    const failed = assertions.filter((a) => a.error);
    const requestError = e.requestError ? e.requestError.message : null;
    return {
      esquema: ESQUEMA,
      timestamp: horaPorPeticion.get(e.cursor.ref) || ctx.startedAt,
      corrida: ctx.corrida,
      traceId: e.request.headers.get('X-Request-Id') || null,
      entorno: envName,
      tipo: ctx.tipo,
      ejecutor: ctx.ejecutor,
      usuarioQA: ctx.usuarioQA,
      version: ctx.version,
      fase: ctx.fase,
      capa,
      modulo,
      accion: e.item.name,
      metodo: e.request.method,
      ruta: '/' + e.request.url.getPath().split('/').filter(Boolean).join('/').replace(/^api\/v1\//, ''),
      codigo: e.response ? e.response.code : null,
      tiempoMs: e.response ? e.response.responseTime : null,
      passed: !requestError && failed.length === 0,
      aserciones: { total: assertions.length, fallidas: failed.length, omitidas: (e.assertions || []).length - assertions.length },
      failures: [
        ...(requestError ? [{ name: 'request', message: lib.maskEmailsIn(requestError) }] : []),
        ...failed.map((a) => ({ name: a.assertion, message: lib.maskEmailsIn(a.error.message) })),
      ],
    };
  });

  // Registro del calentamiento como un evento más (qué pasó, cuándo y cuánto tardó)
  results.unshift({
    esquema: ESQUEMA,
    timestamp: ctx.startedAt,
    corrida: ctx.corrida,
    traceId: `${ctx.corrida}-00`,
    entorno: envName,
    tipo: ctx.tipo,
    ejecutor: ctx.ejecutor,
    usuarioQA: ctx.usuarioQA,
    version: ctx.version,
    fase: ctx.fase,
    capa: 'salud',
    modulo: 'Servidor',
    accion: 'Despertar la API antes de medir',
    metodo: 'GET',
    ruta: '/estado',
    codigo: ctx.calentamiento.ok ? 200 : null,
    tiempoMs: ctx.calentamiento.ms,
    passed: ctx.calentamiento.ok,
    aserciones: { total: 1, fallidas: ctx.calentamiento.ok ? 0 : 1, omitidas: 0 },
    failures: ctx.calentamiento.ok ? [] : [{ name: 'calentamiento', message: 'La API no respondió en 2 min' }],
  });

  const porCapa = (c) => results.filter((r) => r.capa === c);
  const ok = (rs) => (rs.length ? rs.every((r) => r.passed) : null); // null = esa capa no se probó
  const medidos = results.slice(1).map((r) => r.tiempoMs).filter((t) => t != null);
  const modulos = [...new Set(results.map((r) => r.modulo))];

  const run = {
    esquema: ESQUEMA,
    corrida: ctx.corrida,
    tipo: ctx.tipo,
    startedAt: ctx.startedAt,
    finishedAt: new Date(),
    durationMs: Date.now() - ctx.startedAt.getTime(),
    entorno: envName,
    entornoServidor: ctx.entornoServidor,
    baseUrl: ctx.baseUrl,
    version: ctx.version,
    ejecutor: ctx.ejecutor,
    usuarioQA: ctx.usuarioQA,
    fase: ctx.fase,
    uptimeSeconds: ctx.calentamiento.uptimeSeconds,
    calentamiento: { intentos: ctx.calentamiento.intentos, ms: ctx.calentamiento.ms },
    barrido: ctx.barrido,
    saludOk: ok(porCapa('salud')),
    contratoOk: ok([...porCapa('contrato'), ...porCapa('seguridad')]),
    funcionalOk: ok(porCapa('funcional')),
    integridadOk: ok(porCapa('integridad')),
    passed: results.every((r) => r.passed),
    peticiones: { total: results.length, fallidas: results.filter((r) => !r.passed).length, errores5xx: results.filter((r) => r.codigo >= 500 || (r.codigo == null && r.failures.length)).length },
    aserciones: {
      total: results.reduce((n, r) => n + r.aserciones.total, 0),
      fallidas: results.reduce((n, r) => n + r.aserciones.fallidas, 0),
    },
    porModulo: modulos.map((m) => {
      const rs = results.filter((r) => r.modulo === m);
      return { modulo: m, total: rs.length, fallidas: rs.filter((r) => !r.passed).length };
    }),
    avgResponseMs: medidos.length ? Math.round(medidos.reduce((a, b) => a + b, 0) / medidos.length) : null,
    maxResponseMs: medidos.length ? Math.max(...medidos) : null,
  };
  return { run, results };
}

// Copia local: la última corrida y un historial que solo crece (por si MongoDB no responde)
function writeLocalLog(log) {
  const dir = path.join(lib.ROOT, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'last-run.json'), JSON.stringify(log, null, 2));
  fs.appendFileSync(path.join(dir, 'historial.jsonl'), JSON.stringify(log.run) + '\n');
}

async function saveToMongo({ run, results }) {
  const uri = process.env.QA_MONGODB_URI;
  if (!uri) throw new Error('Falta QA_MONGODB_URI en .env');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db(process.env.QA_DB_NAME || 'liferpg_qa');
    // Solo se inserta: el runner nunca actualiza ni borra registros (logs inalterables)
    const { insertedId } = await db.collection('test_runs').insertOne(run);
    await db.collection('test_results').insertMany(results.map((r) => ({ ...r, runId: insertedId })));
    return insertedId;
  } finally {
    await client.close();
  }
}

function printResumen({ run, results }) {
  console.log(`\nCorrida ${run.corrida} · ${run.entorno} (servidor: ${run.entornoServidor ?? '?'}) · fase ${run.fase}`);
  const t = (v) => (v == null ? 'N/A' : v ? 'OK' : 'FALLA');
  console.log(`Salud ${t(run.saludOk)} · Contrato ${t(run.contratoOk)} · Funcional ${t(run.funcionalOk)} · Integridad ${t(run.integridadOk)}`);
  for (const m of run.porModulo) console.log(`  ${m.modulo.padEnd(9)} ${m.total - m.fallidas}/${m.total} OK`);
  for (const r of results.filter((x) => !x.passed)) {
    console.log(`  ✗ [${r.modulo}] ${r.accion} → ${r.codigo ?? 'sin respuesta'}: ${r.failures.map((f) => f.message).join(' | ')}`);
  }
  if (run.barrido.diario || run.barrido.recompensas) {
    console.log(`  Barrido: se borraron ${run.barrido.diario} entradas y ${run.barrido.recompensas} recompensas [QA] que quedaron de antes.`);
  }
}

async function main() {
  if (!tomarCandado()) {
    console.log('Ya hay otra corrida en curso (cron o manual); esta se omite.');
    process.exitCode = 3;
    return;
  }
  try {
    const startedAt = new Date();
    const stamp = startedAt.toISOString().replace(/[-:]/g, '').slice(0, 13); // 20261210T2103
    const corrida = `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
    const baseUrl = lib.resolveBaseUrl(envName);

    const calentamiento = await warmUp(baseUrl);
    const token = await lib.getFirebaseToken();
    if (!token && envName !== 'local') {
      throw new Error('Faltan QA_FIREBASE_API_KEY, QA_FIREBASE_EMAIL o QA_FIREBASE_PASSWORD en .env: en producción solo se entra con token.');
    }
    const headers = lib.authHeaders(token, envName);
    const limpieza = collectionName === 'liferpg' ? await barrido(baseUrl, headers) : { diario: 0, recompensas: 0, error: null };

    const summary = await runNewman({
      baseUrl: process.env.QA_BASE_URL,
      authToken: token,
      runId: corrida,
      runCorto: corrida.slice(4, 13),
      qaEmail: process.env.QA_FIREBASE_EMAIL,
    });

    // Versión y entorno que reporta el propio servidor en /estado (evidencia de dónde se probó)
    const estado = summary.run.executions.find((e) => e.item.name === 'Estado de la API');
    let body = {};
    try { body = JSON.parse(estado.response.stream.toString()); } catch { /* sin respuesta */ }

    // Reinicio reciente (Render se durmió o se redesplegó): la corrida se marca como calentamiento
    const reinicio = calentamiento.intentos > 1 || (calentamiento.uptimeSeconds != null && calentamiento.uptimeSeconds < 300);
    const log = buildLog(summary, {
      startedAt,
      corrida,
      tipo: collectionName === 'liferpg' ? 'monitoreo' : collectionName,
      baseUrl,
      version: body.version ?? null,
      entornoServidor: body.environment ?? null,
      fase: reinicio ? 'calentamiento' : 'normal',
      calentamiento,
      barrido: limpieza,
      ejecutor: {
        tipo: process.env.QA_EJECUTOR || 'manual',
        host: os.hostname(),
        herramienta: `newman ${require('newman/package.json').version}`,
      },
      usuarioQA: {
        email: process.env.QA_FIREBASE_EMAIL || null, // cuenta de pruebas: se identifica completa; nunca el token ni la contraseña
        uid: token ? lib.shortUidFromToken(token) : null,
        modo: token ? 'firebase' : 'x-user-id (local)',
      },
    });

    writeLocalLog(log);
    printResumen(log);

    try {
      const id = await saveToMongo(log);
      console.log(`\nGuardada en MongoDB (${process.env.QA_DB_NAME || 'liferpg_qa'}) con id ${id} · ${log.run.passed ? 'OK' : 'CON FALLAS'}`);
    } catch (err) {
      console.error(`\nNo se pudo guardar en MongoDB: ${err.message}. El resultado quedó en reports/last-run.json y reports/historial.jsonl`);
      process.exitCode = 2;
      return;
    }
    process.exitCode = log.run.passed ? 0 : 1;
  } finally {
    soltarCandado();
  }
}

main().catch((err) => {
  console.error('Falló la corrida de QA:', err.message);
  soltarCandado();
  process.exitCode = 1;
});
