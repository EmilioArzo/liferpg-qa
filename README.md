# liferpg-qa · Monitoreo activo de la API de Life-RPG

> 📄 **Para entender y defender el proyecto:** [docs/EXPLICACION.md](docs/EXPLICACION.md) (qué se hizo, cómo funciona, por qué esos módulos, SLI/SLO, hallazgos y crítica).

Pruebas automatizadas de la API de **Life-RPG** con **Postman + Newman**. Corren **contra producción cada 3 minutos** (`node-cron`) con un **usuario QA dedicado** y guardan cada corrida en MongoDB Atlas (`liferpg_qa`). De esos registros salen los SLI de los niveles de servicio.

- **Monitoreo activo:** el runner consulta la API por iniciativa propia y de forma programada, sin esperar a que un usuario reporte la falla.
- **Disponibilidad ≠ funcionalidad:** una ruta puede responder 200 y aun así aplicar mal la regla de negocio. Por eso hay pruebas que **escriben** y luego revisan que la regla se cumplió.

## Entornos

| Entorno | URL | Para qué | Identidad |
|---|---|---|---|
| DEV (`local`) | `http://localhost:3000/api/v1` | Probar en la compu antes de subir cambios | `x-user-id` (solo fuera de producción) |
| QA (`testing`) | `https://liferpg-backend-testing.onrender.com/api/v1` | Ambiente de pruebas en Render | Token de Firebase |
| **PRD (`production`)** | `https://liferpg-backend-56d5.onrender.com/api/v1` | **La medición de los niveles de servicio** | Token de Firebase del usuario QA |

Cada corrida guarda el `environment` que responde el propio servidor en `/estado` (`entornoServidor`). Así queda la evidencia de que se probó producción y no otro entorno. La prueba "Estado de la API" falla si el servidor no está en `production`.

## Instalación

```bash
npm install
cp .env.example .env        # en Windows: copy .env.example .env
npm run setup:db            # índices de liferpg_qa (se puede repetir)
npm run setup:qa            # cuenta del juego y hábitos [QA] del usuario QA (se puede repetir)
```

Variables de `.env` (ver `.env.example`):

| Variable | Qué es |
|---|---|
| `QA_MONGODB_URI`, `QA_DB_NAME` | Atlas donde se guardan los logs (no la base de la app) |
| `QA_FIREBASE_API_KEY` | Web API key pública del proyecto de Firebase de la app (ya viene en `.env.example`) |
| `QA_FIREBASE_EMAIL`, `QA_FIREBASE_PASSWORD` | Cuenta QA. La contraseña **solo** va en `.env`, nunca en el repo ni en el log |
| `QA_CRON` | Frecuencia del monitoreo: `*/3 * * * *` = cada 3 min |
| `QA_RESULTS_TTL_DAYS` | Días que se conserva el detalle por petición (90) |

`scripts/dns-config.js` fuerza los DNS 8.8.8.8 y 1.1.1.1, porque algunas redes de casa no resuelven los registros SRV de `mongodb+srv://`.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm test` | Una corrida contra **producción** (`ejecutor: manual`) |
| `npm run watch` | **Monitoreo cada 3 min** contra producción (`ejecutor: cron`) |
| `npm run test:local` / `test:testing` | Una corrida contra DEV o QA |
| `npm run hallazgos` | Corre a mano las pruebas de los defectos conocidos (ver abajo) |
| `npm run setup:qa` | Prepara al usuario QA (idempotente) |
| `npm run dashboard` | Dashboard de niveles de servicio en http://localhost:4000 |

Códigos de salida: `0` todo pasó · `1` alguna prueba falló · `2` no se pudo guardar en MongoDB (queda en `reports/`) · `3` ya había otra corrida en curso.

## Qué se prueba

La colección sigue el **flujo de un día de uso**: revisar el servidor, entrar con la cuenta, ver la mascota, marcar el hábito, registrar el ánimo, escribir y borrar en el diario, crear y borrar una recompensa, y comprobar que todo cuadra. Cada carpeta se llama `capa · módulo`, y de ahí salen los campos `capa` y `modulo` del log. En total son 30 peticiones y unas 100 aserciones. Todas llevan además "sin error del servidor (5xx)".

| Capa · módulo | Qué verifica | SLI al que alimenta |
|---|---|---|
| Salud · Servidor | `/estado` y `/health` responden 200 con `database: ok`, y el servidor está en `production` | Disponibilidad |
| Contrato · Servidor | Ruta inexistente → 404 `NOT_FOUND`; JSON roto → 400 `BAD_REQUEST`; siempre con el formato `{ error, code }` | Éxito |
| Seguridad · M00 | Token inválido → 401; **suplantar con `x-user-id` sin token → 401 en producción** | Éxito |
| Funcional · M00 | La cuenta es la del usuario QA | Éxito |
| Funcional · M01 | XP y puntos antes de las acciones (línea base de la corrida) | — |
| Funcional · M02 | Check-in del hábito QA: el **primero del día** da 201 y suma la XP; los siguientes dan **409** y la integridad comprueba que no se pagó XP dos veces | Éxito |
| Funcional · M06 Ánimo | Registro con un valor distinto en cada corrida; `/hoy` lo refleja; solo el primero del día da 5 XP | Éxito |
| Funcional · M06 Diario | **Crear → leer → editar → borrar → confirmar que ya no existe** (entrada `[QA]`, `shared: false`) | Éxito |
| Funcional · M04 Tienda | **Crear → leer → editar → borrar** una recompensa personal `[QA]` (solo la ve su dueño); **comprar sin puntos → 400** y los puntos no cambian | Éxito |
| Integridad · M01 | Al final, **XP y puntos = valores iniciales + lo que la corrida dijo haber ganado** | Integridad |

### Reglas para escribir en producción

1. Solo con el **usuario QA**: nada de amigos, retos, regalos ni push.
2. **Cada corrida deja todo como estaba.** Solo borra lo que ella misma creó, marcado con `[QA]`.
3. **Barrido:** al empezar, `run.js` borra los `[QA]` que haya dejado una corrida cortada y lo anota en `barrido`.
4. **Nada que gaste la economía.** La compra solo se intenta si el usuario QA **no** alcanza a pagarla. El hábito QA suma puntos físicos, así que los de cultura no cambian.
5. **Una corrida a la vez:** un candado (`reports/.corrida.lock`) evita que una corrida manual y la del cron usen al usuario QA al mismo tiempo.
6. **Lo que se sabe que falla no va en el cron** (ver hallazgos), para no marcar en rojo el tablero todo el día por un defecto ya conocido.

## Logs: dónde están y qué registran

Base **`liferpg_qa`** en MongoDB Atlas. El runner **solo inserta**: nunca actualiza ni borra. Además deja una copia local en `reports/last-run.json` y `reports/historial.jsonl`, por si Atlas no responde.

- **`test_runs`**: un documento por corrida. Se conserva siempre, porque es la evidencia para el SLA.
- **`test_results`**: un documento por petición, ligado por `runId` y `corrida`. Se borra solo a los 90 días (índice TTL en `timestamp`).

| Pregunta | Campos de `test_results` |
|---|---|
| ¿Quién? | `ejecutor` (`cron` o `manual`, equipo, herramienta) y `usuarioQA` (correo de la cuenta de pruebas y últimos 6 del uid; **nunca el token ni la contraseña**) |
| ¿Qué? | `accion`, `metodo`, `ruta`, `codigo`, `passed`, `failures` |
| ¿Cuándo? | `timestamp` (hora real de la petición, UTC) |
| ¿Cómo? | `tiempoMs`, `aserciones`, `fase` (`normal` o `calentamiento`), `version`, `entorno` |
| ¿En qué módulo? | `modulo` (Servidor, M00, M01, M02, M04, M06) y `capa` (salud, contrato, seguridad, funcional, integridad) |
| Traza | `traceId` = `corrida-NN`; también viaja en el encabezado `X-Request-Id` de cada petición |

En `test_runs` también quedan `saludOk`, `contratoOk`, `funcionalOk` e `integridadOk` por separado. Así una falla de un módulo no se cuenta como "caída" del servicio. También quedan el `calentamiento` (intentos y ms para despertar Render), el `barrido` y `porModulo`.

**Calentamiento:** Render gratuito duerme el servicio si no recibe tráfico. La corrida lo despierta, **mide cuánto tardó y lo registra**; no lo esconde. Si hubo reintentos o el servidor lleva menos de 5 min arriba (`uptimeSeconds`), la corrida queda con `fase: "calentamiento"`. En el SLA eso va como exclusión.

Consulta de ejemplo (últimas fallas por módulo):

```js
db.test_results.aggregate([
  { $match: { esquema: 2, entorno: 'production', tipo: 'monitoreo', passed: false } },
  { $group: { _id: '$modulo', fallas: { $sum: 1 }, ultima: { $max: '$timestamp' } } },
  { $sort: { fallas: -1 } },
]);
```

## Monitoreo cada 3 minutos en una compu

`npm run watch` corre una vez al iniciar y luego cada 3 min. Son 20 corridas por hora y 480 al día. Si una corrida sigue en curso cuando toca la siguiente, la nueva se omite. Mientras corre, producción ya no se duerme.

- Las corridas solo ocurren si **la compu está encendida y despierta**. En Windows: conectada al cargador; Panel de control › Opciones de energía › "Al cerrar la tapa: No hacer nada" y "Suspender: Nunca" con corriente. Deja abierta la terminal de `npm run watch`.
- Un hueco en el historial significa **"sin medición"**, no "caída". En el SLA se declara como ventana sin medición.
- GitHub Actions no sirve para esto: lo más seguido que puede programarse es cada 5 min, y en horas de carga se retrasa.

## Dashboard de niveles de servicio

```bash
npm run dashboard     # abre http://localhost:4000
```

Lee `liferpg_qa` (solo corridas `esquema: 2`, `tipo: monitoreo`, producción) y muestra, para el periodo elegido (1 h, 24 h, 7 días o 30 días):

- **SLI vs SLO con semáforo:** disponibilidad (≥ 99 %), éxito de peticiones (≥ 99 %), tiempo de respuesta en menos de 3 s (≥ 95 %), tasa de errores (≤ 1 %), pruebas funcionales aprobadas (≥ 99 %) e integridad de datos (0 incidentes). Las fórmulas están en `scripts/sli.js`.
- **Presupuesto de errores:** 100 % − SLO de disponibilidad sobre los minutos medidos; muestra lo consumido y lo que queda.
- **Tendencia por hora:** porcentaje de éxito, y tiempo promedio y p95 contra el umbral de 3 s.
- **Por módulo** y **últimas fallas**, con su `traceId` para buscarlas en el log.
- **SLI por transacción:** cada funcionalidad probada (por ejemplo "Marcar el hábito QA") con su propio SLO (éxito ≥ 99 % y p95 < 3 s). Responde la observación del profe de no quedarse en SLI genéricos.
- **Bitácora de la app:** lo que registra el **backend** en cada petición real (colección `request_logs` de la base de la app): cuándo, quién, módulo, qué y resultado, con su traza. Se filtra por quién o por traza; con la traza de una prueba (`corrida-NN`) se ve la misma petición del lado del servidor. La base se detecta sola; si no, define `QA_APP_DB_NAME` en `.env`.
- **Niveles de servicio acordados:** fórmula, significado y campo del log de donde sale cada SLI.

Se refresca solo cada minuto. Chart.js se sirve desde `node_modules`, así que no depende de internet para dibujar.

## Hallazgos conocidos (plan de mejora)

Los detectaron las pruebas de escritura y la revisión del código del backend. Están en `collections/hallazgos.postman_collection.json` y se corren a mano con `npm run hallazgos`. Mientras fallen, el defecto sigue abierto; cuando se corrija el backend, esa misma corrida es la **prueba de confirmación**.

| # | Módulo | Defecto | Riesgo | Corrección propuesta |
|---|---|---|---|---|
| H1 | M02 | `GET /habitos/:id` no pide sesión | Cualquiera lee los hábitos de otro con el id | Usar `resolveUserId` y filtrar por `userId` |
| H2 | M02 | `PUT` y `PATCH /habitos/:id` no piden sesión | Cualquiera edita o desactiva hábitos ajenos | Igual que H1 |
| H3 | M02 | Marcar → desmarcar → volver a marcar el mismo día da 409 `CONFLICT` | El usuario no puede corregir su check-in | Al volver a marcar, reutilizar el registro revertido en lugar de crear otro (índice único `habitId + periodStart`) |
| H4 | M02 | El check-in no valida que el hábito sea del usuario | Ganar XP con hábitos ajenos | Filtrar por `userId` |
| H5 | M02 | El "hoy" se calcula con la hora del servidor (UTC en Render) | Para México el día cambia a las 6 p. m. | Usar la zona horaria como el M06 |
| H6 | M01 | Si el usuario no existe, `ensureUserAndProfile` toma al primero de la base | Mostrar el perfil de otro usuario | Responder 404 |
| H7 | M02 | Un hábito marcado hoy sale `done: false` en `/habitos/hoy`, y el segundo check-in da 409 `CONFLICT` en vez de `ALREADY_CHECKED_IN`. La consulta usa `revertedAt: null`, pero en MongoDB el check-in se crea sin ese campo, así que nunca lo encuentra | En la app el hábito nunca aparece como hecho; también causa H3 | Crear el check-in con `revertedAt: null` o filtrar con `revertedAt: { isSet: false }` |

H4 a H6 se encontraron leyendo el código; no tienen prueba automática porque requieren un segundo usuario o cambiar la hora del servidor.

## Cómo agregar una prueba

1. Agrégala en la carpeta `capa · módulo` que corresponda (o crea una con ese formato).
2. Escribe sus aserciones con `pm.test(...)`. La sesión, la traza y la revisión de 5xx las pone la colección.
3. Si escribe datos: hazlo solo con el usuario QA, marca lo creado con `[QA]` y bórralo en la misma corrida.
4. Corre `npm test` y revisa `reports/last-run.json`.
