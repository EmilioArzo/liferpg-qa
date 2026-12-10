require('./dns-config');

// Monitoreo activo: ejecuta run.js cada QA_CRON (por defecto cada 3 minutos).
// Uso: npm run watch            (producción)
//      node scripts/schedule.js local
const path = require('node:path');
const { spawn } = require('node:child_process');
const cron = require('node-cron');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const expr = process.env.QA_CRON || '*/3 * * * *';
const envName = process.argv[2] || 'production';
if (!cron.validate(expr)) {
  console.error(`QA_CRON no es una expresión válida: "${expr}"`);
  process.exit(1);
}

let running = false;
function runOnce() {
  if (running) {
    console.log(`[${new Date().toISOString()}] La corrida anterior sigue en curso; esta se omite.`);
    return;
  }
  running = true;
  // QA_EJECUTOR=cron queda en el log como "quién" lanzó la corrida
  spawn(process.execPath, [path.join(__dirname, 'run.js'), envName], {
    stdio: 'inherit',
    env: { ...process.env, QA_EJECUTOR: 'cron' },
  }).on('exit', () => { running = false; });
}

cron.schedule(expr, runOnce);
console.log(`Monitoreo programado (${expr}) contra "${envName}". Primera corrida ahora. Ctrl+C para detener.`);
runOnce();
