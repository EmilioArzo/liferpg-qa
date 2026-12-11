// Cálculo de los niveles de servicio (SLI vs SLO) a partir de los logs de liferpg_qa.
// Fórmulas como se vieron en clase: el SLI dice qué se mide, de dónde sale y en qué periodo.

const MIN_POR_CORRIDA = 3; // el cron corre cada 3 minutos: cada corrida representa 3 min de servicio
const UMBRAL_MS = 3000;    // una respuesta "a tiempo" tarda menos de 3 s

// Niveles de servicio acordados (SLO). Es lo que se compromete en el SLA del proyecto.
const SLO = [
  { id: 'disponibilidad', nombre: 'Disponibilidad', meta: 99, tipo: 'min', unidad: '%',
    formula: '(M − F − E) / (M − E) · 100', detalle: 'M = minutos medidos (corridas × 3), F = minutos con la capa de Salud fallando, E = minutos excluidos (calentamiento de Render)', fuente: 'test_runs.saludOk, test_runs.fase' },
  { id: 'exito', nombre: 'Éxito de peticiones', meta: 99, tipo: 'min', unidad: '%',
    formula: '(N − N5) / N · 100', detalle: 'N = peticiones, N5 = errores del servidor (5xx o sin respuesta). Un 4xx esperado no cuenta como error', fuente: 'test_results.codigo' },
  { id: 'tiempo', nombre: 'Tiempo de respuesta', meta: 95, tipo: 'min', unidad: '%',
    formula: 'T(3 s) / (N − N5) · 100', detalle: 'T(3 s) = peticiones respondidas en menos de 3 s (sin contar el calentamiento)', fuente: 'test_results.tiempoMs' },
  { id: 'errores', nombre: 'Tasa de errores', meta: 1, tipo: 'max', unidad: '%',
    formula: 'N5 / N · 100', detalle: 'Porcentaje de peticiones con error del servidor', fuente: 'test_results.codigo' },
  { id: 'funcional', nombre: 'Pruebas funcionales', meta: 99, tipo: 'min', unidad: '%',
    formula: 'pruebas funcionales OK / pruebas funcionales · 100', detalle: 'Reglas de negocio de M00, M01, M02, M04 y M06 (disponibilidad ≠ funcionalidad)', fuente: 'test_results.capa = funcional, passed' },
  { id: 'integridad', nombre: 'Integridad de datos', meta: 0, tipo: 'max', unidad: 'incidentes',
    formula: 'corridas en que XP o puntos no cuadran', detalle: 'Incidentes de datos inconsistentes (lo ganado no coincide con lo guardado)', fuente: 'test_runs.integridadOk' },
];

const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const es5xx = (r) => r.codigo == null || r.codigo >= 500;

function percentil(valores, p) {
  if (!valores.length) return null;
  const v = [...valores].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1)];
}

function cumple(slo, valor) {
  if (valor == null) return null;
  return slo.tipo === 'min' ? valor >= slo.meta : valor <= slo.meta;
}

// runs: documentos de test_runs · results: documentos de test_results (mismo periodo)
function calcular(runs, results) {
  const M = runs.length * MIN_POR_CORRIDA;
  const E = runs.filter((r) => r.fase === 'calentamiento').length * MIN_POR_CORRIDA;
  const F = runs.filter((r) => r.saludOk === false && r.fase !== 'calentamiento').length * MIN_POR_CORRIDA;

  const N = results.length;
  const N5 = results.filter(es5xx).length;
  const sinError = results.filter((r) => !es5xx(r) && r.fase !== 'calentamiento');
  const aTiempo = sinError.filter((r) => r.tiempoMs != null && r.tiempoMs < UMBRAL_MS).length;
  const funcionales = results.filter((r) => r.capa === 'funcional');
  const incidentesIntegridad = runs.filter((r) => r.integridadOk === false).length;

  const valores = {
    disponibilidad: pct(M - F - E, M - E),
    exito: pct(N - N5, N),
    tiempo: pct(aTiempo, sinError.length),
    errores: pct(N5, N),
    funcional: pct(funcionales.filter((r) => r.passed).length, funcionales.length),
    integridad: runs.length ? incidentesIntegridad : null,
  };

  // Presupuesto de errores = 100 % − SLO de disponibilidad, sobre los minutos medidos
  const metaDisp = SLO.find((s) => s.id === 'disponibilidad').meta;
  const presupuestoMin = ((100 - metaDisp) / 100) * (M - E);
  const presupuesto = {
    totalMin: r2(presupuestoMin),
    consumidoMin: F,
    restanteMin: r2(presupuestoMin - F),
    restantePct: presupuestoMin > 0 ? r2(Math.max(0, (1 - F / presupuestoMin) * 100)) : null,
  };

  const slis = SLO.map((s) => ({ ...s, valor: r2(valores[s.id]), cumple: cumple(s, valores[s.id]) }));

  // Por módulo (¿en qué módulo falla?)
  const modulos = [...new Set(results.map((r) => r.modulo))].sort().map((m) => {
    const rs = results.filter((r) => r.modulo === m);
    const tiempos = rs.filter((r) => r.fase !== 'calentamiento' && r.tiempoMs != null).map((r) => r.tiempoMs);
    return {
      modulo: m,
      peticiones: rs.length,
      fallidas: rs.filter((r) => !r.passed).length,
      exito: r2(pct(rs.filter((r) => r.passed).length, rs.length)),
      promedioMs: tiempos.length ? Math.round(tiempos.reduce((a, b) => a + b, 0) / tiempos.length) : null,
      p95Ms: percentil(tiempos, 95),
    };
  });

  // Tendencia por hora (observabilidad: ver cómo cambia el sistema en el tiempo)
  const porHora = new Map();
  for (const r of results) {
    const h = new Date(r.timestamp);
    h.setMinutes(0, 0, 0);
    const k = h.toISOString();
    if (!porHora.has(k)) porHora.set(k, []);
    porHora.get(k).push(r);
  }
  const tendencia = [...porHora.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hora, rs]) => {
    const t = rs.filter((r) => r.fase !== 'calentamiento' && r.tiempoMs != null).map((r) => r.tiempoMs);
    return {
      hora,
      ok: rs.filter((r) => r.passed).length,
      fallidas: rs.filter((r) => !r.passed).length,
      exito: r2(pct(rs.filter((r) => r.passed).length, rs.length)),
      promedioMs: t.length ? Math.round(t.reduce((a, b) => a + b, 0) / t.length) : null,
      p95Ms: percentil(t, 95),
    };
  });

  // SLI por transacción: cada funcionalidad probada con su propio SLO (no solo SLI generales)
  const transacciones = [...new Set(results.filter((r) => r.capa === 'funcional').map((r) => `${r.modulo}|${r.accion}`))].map((k) => {
    const [modulo, accion] = k.split('|');
    const rs = results.filter((r) => r.modulo === modulo && r.accion === accion);
    const t = rs.filter((r) => r.fase !== 'calentamiento' && r.tiempoMs != null).map((r) => r.tiempoMs);
    const exito = r2(pct(rs.filter((r) => r.passed).length, rs.length));
    const p95 = percentil(t, 95);
    return { modulo, accion, muestras: rs.length, exito, p95Ms: p95, cumple: exito != null && exito >= 99 && (p95 == null || p95 < UMBRAL_MS) };
  }).sort((a, b) => a.modulo.localeCompare(b.modulo));

  const ultimasFallas = results
    .filter((r) => !r.passed)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, 15)
    .map((r) => ({
      timestamp: r.timestamp, modulo: r.modulo, capa: r.capa, accion: r.accion, codigo: r.codigo,
      tiempoMs: r.tiempoMs, traceId: r.traceId, ejecutor: r.ejecutor?.tipo, detalle: (r.failures || []).map((f) => f.message).join(' | '),
    }));

  const ordenadas = [...runs].sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));
  return {
    periodo: {
      desde: ordenadas[0]?.startedAt ?? null,
      hasta: ordenadas.at(-1)?.startedAt ?? null,
      corridas: runs.length,
      corridasOk: runs.filter((r) => r.passed).length,
      peticiones: N,
      minutosMedidos: M,
      minutosExcluidos: E,
      ultimaCorrida: ordenadas.at(-1) ? { corrida: ordenadas.at(-1).corrida, passed: ordenadas.at(-1).passed, ejecutor: ordenadas.at(-1).ejecutor?.tipo, version: ordenadas.at(-1).version, entornoServidor: ordenadas.at(-1).entornoServidor } : null,
    },
    slis,
    presupuesto,
    modulos,
    tendencia,
    transacciones,
    ultimasFallas,
  };
}

module.exports = { calcular, SLO, MIN_POR_CORRIDA, UMBRAL_MS };
