# Life-RPG: pruebas automáticas y niveles de servicio

## 1. Pruebas automáticas implementadas

La colección de Postman contiene **11 peticiones y 24 aserciones**. Newman ejecuta las pruebas por HTTP contra la API. Son pruebas de integración de **caja negra en su ejecución**: verifican códigos, respuestas y tiempos observables. El equipo usó su conocimiento del backend para diseñar los casos, pero las aserciones no inspeccionan su estado interno.

| Capa | Petición | Resultado esperado |
|---|---|---|
| Salud | `GET /estado` | `200`, `status: ok`, `database: ok` y respuesta en menos de 3 s |
| Salud | `GET /health` | `200` y `database: ok` |
| Contrato | `GET /no-existe` | `404`, `code: NOT_FOUND` y `error` de tipo texto |
| Contrato | `POST /health` con JSON mal formado | `400` y `code: BAD_REQUEST` |
| Contrato | `GET /animo/hoy` con Bearer inválido | `401` y `code: UNAUTHORIZED` |
| Funcional | `GET /usuarios/me/cuenta` (M00) | `200` y el correo coincide con `testUserEmail` |
| Funcional | `GET /habitos/hoy` (M02) | `200` y una lista |
| Funcional | `GET /misiones?estado=activa` (M03) | `200` y una lista |
| Funcional | `GET /tienda/articulos` (M04) | `200` y una lista |
| Funcional | `GET /inventario` (M04) | `200` y claves `rewards`, `consumables` y `clothing` |
| Funcional | `GET /animo/hoy` (M06) | `200` |

Los códigos `404`, `400` y `401` son resultados esperados de las pruebas de contrato. La colección no prueba operaciones de escritura: el único `POST` lleva JSON inválido y se rechaza antes del controlador. Con Firebase, la primera petición autenticada puede crear o vincular al usuario en MongoDB; completa ese aprovisionamiento antes de medir. Las aserciones que esperan listas permiten listas vacías, por lo que no demuestran que se devuelvan registros concretos.

### Preparar el entorno de testing en Render

**Entorno evaluado:** el servicio de testing está desplegado en Render y la colección lo selecciona con `npm run test:testing`. `QA_BASE_URL`, si está definida en el proceso o en `.env`, sobrescribe la URL del archivo seleccionado sin cambiar la etiqueta que se guarda en los logs. Para confirmar el destino, se verifican tanto `environment` como `baseUrl` en el resumen de la corrida.

1. **MongoDB Atlas:** prepara `liferpg_test` para los datos de la aplicación, con un usuario de Atlas limitado a esa base y acceso de red desde el servicio de testing. Usa datos sintéticos, sin copiar usuarios reales. Conserva `liferpg_qa` para los resultados y usa credenciales separadas para el runner.
2. **Render:** crea un Web Service nuevo desde `liferpg-backend`, en la rama o revisión que quieras probar. Con Node 22 y pnpm, usa `corepack enable && pnpm install --frozen-lockfile && pnpm db:generate` como comando de build y `pnpm start` como inicio. Configura `/api/v1/estado` como health check y deja que Render asigne `PORT`.
3. **Variables del servicio:** configura `DATABASE_URL` con la URI que termina en la base `/liferpg_test` (antes de los parámetros de conexión), `FIREBASE_PROJECT_ID` con un proyecto Firebase exclusivo de QA y `NODE_ENV=production` si la URL de Render es pública. En este backend, `NODE_ENV=testing` habilita el acceso por `x-user-id`; úsalo solo si el servicio está restringido a la red privada, y ejecuta ahí el runner. Aislar los datos depende de `DATABASE_URL` y los permisos de Atlas, no del valor de `NODE_ENV`.
4. **Esquema y datos:** en el repositorio del backend, después de instalar dependencias, ejecuta `pnpm db:prepare-test` con `TEST_DATABASE_URL` configurada explícitamente para `liferpg_test`. Esto aplica el esquema e índices; no crea usuarios ni cambia la conexión del servicio. Crea un usuario sintético en el Firebase de QA, habilita Email/Contraseña y completa el alta en la app conectada al backend de testing (incluida la cuenta M00, que requiere `POST /usuarios/me/cuenta`). Carga artículos, hábitos o misiones de ejemplo si también quieres revisar manualmente respuestas con datos.
5. **Postman y Newman:** usa `environments/testing.postman_environment.json`, que apunta a la réplica con el sufijo `/api/v1`. Verifica que `testUserEmail` coincide con el correo de QA; `testUserId` solo se usa para `x-user-id` donde ese modo esté habilitado. Para el servicio público, configura `QA_FIREBASE_API_KEY`, `QA_FIREBASE_EMAIL` y `QA_FIREBASE_PASSWORD` en el entorno privado del runner. La colección adjunta el token obtenido a las peticiones que no traen ya `Authorization`. Elimina cualquier `QA_BASE_URL` heredada o verifica que coincide con la URL completa de testing.

### Ejecutar y registrar evidencia

Primero confirma que el host nuevo responde `200` con `database: ok` en `/api/v1/estado`. Esa respuesta confirma conectividad, pero el nombre de la base se comprueba en `DATABASE_URL` y en Atlas. En el repositorio QA, configura `QA_MONGODB_URI` y `QA_DB_NAME=liferpg_qa`, instala con `npm ci` y ejecuta:

```bash
npm run setup:db              # una vez, para crear los índices de logs
npm run test:testing          # una corrida manual contra el nuevo entorno
node scripts/schedule.js testing   # primera corrida inmediata y luego según QA_CRON
```

El programador usa `*/3 * * * *` por defecto: 480 corridas al día. La medición de los niveles de servicio se hace contra producción (`npm run watch`); no programes también este entorno, porque los dos servicios gratuitos de Render comparten las horas del mes. Actívalo después de una corrida manual y ejecútalo en un equipo o servicio que permanezca encendido. Newman comienza después de que el runner intenta despertar la API; los tiempos reportados **no incluyen** esa espera inicial, pero la espera se registra aparte como `calentamiento`.

### Evidencia verificada en Render testing

En `liferpg_qa` se verificaron dos corridas del **28/11/2026 (UTC)** con `environment: testing`, URL `https://liferpg-backend-testing.onrender.com/api/v1` y versión de API `0.1.0`. Ambas guardaron un resumen en `test_runs` y 11 documentos de detalle en `test_results`.

| Inicio (UTC) | ID de corrida | Peticiones aprobadas | Aserciones aprobadas | Latencia promedio / máxima |
|---|---|---:|---:|---:|
| 16:42:41 | `6b0b0487fb65f355c42bdda9` | 10/11 | 22/24 | 237 / 1 077 ms |
| 16:51:43 | `6b0b06a43def48bd735e87e7` | 10/11 | 22/24 | 157 / 348 ms |

En las dos corridas, M00 devolvió `404` para `GET /usuarios/me/cuenta`. Fallaron las aserciones de código `200` y de correo en esa misma petición. La primera comprobación es que el usuario de Firebase haya completado «Crear cuenta» en Life-RPG dentro de QA. La primera corrida también muestra que `/estado` puede pasar su aserción de 3 s y exceder la meta de latencia máxima de 1 s. Dos corridas sirven como evidencia de ejecución y diagnóstico, no para evaluar el SLO de 30 días.

El código `0` indica que la corrida pasó y se guardó; `1`, que falló una prueba o la ejecución; `2`, que falló el guardado en Atlas.

## 2. Logs generados

El runner escribe `reports/last-run.json` al terminar Newman, antes de intentar guardar en Atlas. Ese archivo conserva solo la última corrida que llegó a generar resultados. En `liferpg_qa` se guardan dos colecciones:

| Colección | Contenido | Retención |
|---|---|---|
| `test_runs` | Un resumen por corrida: inicio, fin, duración, `environment`, `baseUrl`, `apiVersion` tomada de `/estado`, `passed`, totales y fallas de peticiones y aserciones, `avgResponseMs` y `maxResponseMs`. | Sin expiración automática |
| `test_results` | Un documento por petición, asociado por `runId`: nombre, método, ruta, código HTTP, tiempo, resultado, total de aserciones y `failures` con las aserciones fallidas o el error de petición. | 90 días por defecto mediante índice TTL |

El esquema no almacena directamente encabezados, tokens ni cuerpos de las peticiones o respuestas. Los mensajes de error pueden contener valores de una aserción, como un correo; por eso se usan datos sintéticos y se restringe el acceso a los logs. Una falla antes de Newman, por ejemplo en el inicio de sesión con Firebase, puede dejar la corrida sin registros. Si falla el guardado del detalle tras insertar el resumen, también puede quedar una corrida incompleta en Atlas.

### Anexo: evidencia de logs

En Atlas, abre **Data Explorer → `liferpg_qa`**. Estas dos consultas muestran el resumen y el detalle de la misma corrida. Para anexar capturas al reporte, muestra `environment`, `baseUrl`, `requests`, `assertions` y los tiempos en el resumen; en el detalle, muestra `request`, `statusCode`, `passed` y los nombres de las aserciones fallidas.

**`test_runs` — filtro por ID de corrida:**

```js
{ _id: ObjectId("6b0b06a43def48bd735e87e7") }
```

**`test_results` — filtro por corrida y peticiones fallidas:**

```js
{ runId: ObjectId("6b0b06a43def48bd735e87e7"), passed: false }
```

Al quitar `passed: false` se muestran las 11 peticiones de esa corrida. Si se quiere evidenciar otro resultado, usa en ambos filtros el ID que imprime Newman al guardar esa corrida.

## 3. Uso de los logs para evaluar niveles de servicio

Un **SLI** es la medida observada; un **SLO** es la meta para esa medida en un periodo determinado; un **SLA** es el acuerdo formal que define compromisos, forma de medición y acciones ante incumplimientos.

### Indicadores y objetivos propuestos

Calcula los indicadores en ventanas de **30 días**, filtrando por `environment=testing` **y** por la `baseUrl` de la réplica. Para métricas por petición, relaciona `test_results` con `test_runs` por `runId`.

| SLI | Cómo se calcula | SLO propuesto |
|---|---|---|
| Disponibilidad observada | Sondeos de `/estado` con `200` y comprobaciones de salud ejecutadas sin fallas de `status` ni `database`, divididos entre todos los sondeos registrados de esa ruta. Un error de conexión cuenta como fallo. Se excluye el fallo de la aserción de latencia de este cálculo. | ≥ 99 % |
| Éxito de la batería | Corridas con `passed: true` / corridas registradas. Incluye salud, contrato y casos funcionales. | ≥ 95 % |
| Latencia | Promedio y máximo de `responseTimeMs` entre las peticiones con respuesta; `avgResponseMs` y `maxResponseMs` sirven para seguir la tendencia por corrida. | Promedio < 500 ms y máximo < 1 s |
| Errores por módulo | Peticiones funcionales con `passed: false` / peticiones funcionales ejecutadas, agrupadas por módulo a partir del nombre de prueba. | ≤ 2 % por módulo |
| Estabilidad de contrato | Número de fallos en los tres casos de `404`, `400` y `401`, usando los resultados de esas peticiones. | 0 fallos observados |

El máximo de 1 s del SLO es más estricto que el límite de 3 s de la aserción en `/estado`. Una prueba puede pasar y aun así incumplir el SLO. La disponibilidad es sintética y posterior al intento de calentamiento: no representa la experiencia de la primera petición a un servicio dormido ni detecta todas las caídas entre sondeos.

Con una programación cada 30 minutos se esperan aproximadamente 1 440 franjas en 30 días. Registra por separado la **cobertura de monitoreo**: franjas con sondeo de salud registrado / franjas programadas. No cuentes corridas manuales o de arranque como franjas extra ni interpretes un hueco como una caída del backend. Revisa el programador, Firebase y el guardado de logs cuando falten datos; sin cobertura suficiente, reporta el periodo como inconcluso.

Los logs permiten revisar tendencias de latencia, comparar versiones desplegadas y ubicar fallas por petición y aserción. Una degradación simultánea en varias rutas amerita revisar conexión a Atlas y estado del servicio; una falla aislada orienta la revisión al módulo, su autenticación o su dataset. Atlas Charts puede mostrar el seguimiento diario; si se necesita comparar periodos de más de 90 días, conserva agregados antes de que caduque el detalle.

### SLA propuesto

Estos objetivos son internos para testing. Para convertirlos en compromisos de producción, el equipo debe definir las métricas que se medirán sobre ese entorno, la cobertura mínima aceptable y el mecanismo de respuesta. Como propuesta, revisaría los indicadores cada 30 días; ante un incumplimiento de disponibilidad o de éxito de la batería, documentaría la causa y entregaría un plan correctivo en 48 horas. Si el problema se repite durante dos periodos consecutivos, haría una revisión técnica e informaría a los usuarios según el acuerdo que se apruebe.
