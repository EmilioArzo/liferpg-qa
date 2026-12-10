require('./dns-config');

// Crea los índices de liferpg_qa. Se puede correr más de una vez: npm run setup:db
const path = require('node:path');
const { MongoClient } = require('mongodb');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

async function main() {
  if (!process.env.QA_MONGODB_URI) throw new Error('Falta QA_MONGODB_URI en .env');
  const ttlDays = Number(process.env.QA_RESULTS_TTL_DAYS) || 90;
  const client = new MongoClient(process.env.QA_MONGODB_URI);
  try {
    await client.connect();
    const db = client.db(process.env.QA_DB_NAME || 'liferpg_qa');

    // Resumen por corrida (se conserva siempre: es la evidencia del SLA)
    await db.collection('test_runs').createIndex({ startedAt: -1 });
    await db.collection('test_runs').createIndex({ entorno: 1, tipo: 1, startedAt: -1 });

    // Detalle por petición (v2): consultas por módulo, por corrida y por traza
    await db.collection('test_results').createIndex({ runId: 1 });
    await db.collection('test_results').createIndex({ corrida: 1 });
    await db.collection('test_results').createIndex({ entorno: 1, modulo: 1, timestamp: -1 });
    await db.collection('test_results').createIndex({ traceId: 1 });
    // Política de retención: el detalle se borra solo pasados N días
    await db.collection('test_results').createIndex({ timestamp: 1 }, { expireAfterSeconds: ttlDays * 86400, name: 'ttl_timestamp' });

    console.log(`Índices listos en "${db.databaseName}" (detalle conservado ${ttlDays} días).`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error('No se pudo preparar la base:', err.message);
  process.exitCode = 1;
});
