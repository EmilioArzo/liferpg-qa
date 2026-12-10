// Deja listo al usuario QA en el entorno elegido. Se puede correr más de una vez.
//   1. Inicia sesión con la cuenta QA de Firebase (.env).
//   2. Si no tiene cuenta del juego, la crea; si no tiene mascota, le da un gato.
//   3. Crea (o reactiva) los hábitos que usan las pruebas:
//      "[QA] Hábito monitor"   → lo usa el monitoreo cada 3 min.
//      "[QA] Hábito hallazgos" → solo lo usa la colección de hallazgos (a mano).
// Uso: npm run setup:qa            (producción)
//      node scripts/setup-qa.js local
const lib = require('./lib');

const envName = process.argv[2] || 'production';

// Área física: el monitoreo suma puntos físicos, así los de cultura no cambian y la compra
// "sin puntos suficientes" (cultura) siempre es segura. Penalización de racha = 0 HP.
const HABITOS = ['[QA] Hábito monitor', '[QA] Hábito hallazgos'].map((name) => ({
  name,
  pointType: 'fisico',
  difficulty: 'facil',
  days: [1, 2, 3, 4, 5, 6, 7],
  penalty: 'racha',
}));

async function main() {
  const baseUrl = lib.resolveBaseUrl(envName);
  const token = await lib.getFirebaseToken();
  if (!token && envName !== 'local') throw new Error('Faltan las credenciales del usuario QA en .env (QA_FIREBASE_*).');
  const headers = lib.authHeaders(token, envName);
  const call = (method, route, body) => lib.api(baseUrl, headers, method, route, body);

  console.log(`Preparando al usuario QA en ${baseUrl}`);

  let cuenta = await call('GET', '/usuarios/me/cuenta');
  if (cuenta.status === 404) {
    cuenta = await call('POST', '/usuarios/me/cuenta', {
      firstName: 'QA',
      lastName: 'Monitor',
      age: 30,
      gender: 'prefiero_no_decir',
      goals: ['ejercicio'],
    });
    if (cuenta.status !== 201) throw new Error(`No se pudo crear la cuenta del juego: ${cuenta.status} ${JSON.stringify(cuenta.data)}`);
    console.log('· Cuenta del juego creada.');
  } else if (cuenta.status !== 200) {
    throw new Error(`No se pudo leer la cuenta: ${cuenta.status} ${JSON.stringify(cuenta.data)}`);
  } else {
    console.log(`· Cuenta del juego existente (${lib.maskEmail(cuenta.data.email)}).`);
  }

  if (!cuenta.data.pet) {
    const r = await call('PUT', '/usuarios/me/mascota', { pet: 'gato' });
    if (r.status !== 200) throw new Error(`No se pudo elegir la mascota: ${r.status} ${JSON.stringify(r.data)}`);
    console.log('· Mascota elegida (gato).');
  }

  const habitos = await call('GET', '/habitos');
  if (habitos.status !== 200) throw new Error(`No se pudieron leer los hábitos: ${habitos.status}`);
  for (const h of HABITOS) {
    const existente = habitos.data.find((x) => x.name === h.name);
    if (!existente) {
      const r = await call('POST', '/habitos', h);
      if (r.status !== 201) throw new Error(`No se pudo crear "${h.name}": ${r.status} ${JSON.stringify(r.data)}`);
      console.log(`· Creado "${h.name}" (${r.data.id}).`);
    } else if (!existente.active) {
      await call('PATCH', `/habitos/${existente.id}`, { active: true });
      console.log(`· Reactivado "${h.name}".`);
    } else {
      console.log(`· Ya existe "${h.name}" (${existente.id}).`);
    }
  }

  const puntos = await call('GET', '/usuarios/me/puntos');
  if (puntos.status === 200) {
    console.log(`· Puntos del usuario QA: cultura ${puntos.data.cultura}, físico ${puntos.data.fisico}, enfoque ${puntos.data.enfoque}.`);
    if (puntos.data.cultura >= 800) {
      console.log('  Aviso: con 800 o más puntos de cultura la prueba de "compra sin puntos" se omite (para no gastarlos).');
    }
  }
  console.log('Usuario QA listo.');
}

main().catch((err) => {
  console.error('No se pudo preparar al usuario QA:', err.message);
  process.exitCode = 1;
});
