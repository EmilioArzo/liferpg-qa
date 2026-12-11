# Pruebas cada 3 minutos y niveles de servicio · qué se hizo, cómo y por qué

Documento para entender y defender el proyecto de recuperación de GPDS (prof. Roberto Ruiz).

**Lo que pidió el profe:** *"complementar su proyecto con la ejecución automática de pruebas cada 3 minutos y el despliegue de niveles de servicio en Dashboard"* (45 % de la recuperación).

**Lo que se entrega, en una línea:** un programa que cada 3 minutos prueba la API de Life-RPG **en producción**, guarda **quién, qué, cuándo, cómo y en qué módulo** en MongoDB, y un **dashboard** que con esos registros calcula los **SLI** y los compara con su **SLO**.

---

## 1. Qué corregimos de la revisión anterior

En la revisión pasada el profe anotó cuatro cosas. Esto es lo que cambió para cada una:

| Anotación del profe | Qué había | Qué hay ahora |
|---|---|---|
| "No corren en ambiente productivo, ni simulan uso" | Corrían contra local o testing; solo hacían consultas | Corren contra **producción** (y lo comprueban: `/estado` debe responder `production`). Simulan **un día de uso**: entrar, marcar el hábito, registrar el ánimo, escribir en el diario, crear una recompensa… |
| "El log no registra quién y qué se hizo, ¿en qué módulo?" | Solo se guardaba nombre, código y tiempo | Cada petición guarda `ejecutor`, `usuarioQA`, `accion`, `modulo`, `capa`, `timestamp`, `tiempoMs` y `traceId` |
| "¿Dónde están los logs?" | No estaba explicado | MongoDB Atlas, base `liferpg_qa`, colecciones `test_runs` y `test_results` |
| "¿Qué SLI medirían? ¿Cómo, a partir de sus logs?" | Solo se mencionaban | Seis SLI con la fórmula de clase, calculados en `scripts/sli.js` y mostrados en el dashboard |

---

## 2. Cómo funciona

```
npm run watch  (node-cron, cada 3 min)
   └─ scripts/run.js
        1. Candado ............ si ya hay una corrida en curso, esta se omite
        2. Calentamiento ...... despierta Render (plan gratuito) y registra cuánto tardó
        3. Inicio de sesión ... token de Firebase del usuario QA
        4. Barrido ............ borra restos [QA] de una corrida que se cortó
        5. Newman ............. ejecuta la colección: 30 peticiones, ~100 aserciones
        6. Log ................ inserta en MongoDB: test_runs (1 por corrida) y test_results (1 por petición)

npm run dashboard  (http://localhost:4000)
   └─ scripts/dashboard.js lee liferpg_qa → scripts/sli.js calcula los SLI → dashboard/index.html los dibuja
```

**Cómo se dice con los términos de clase:**

- **Monitoreo activo:** el sistema se consulta solo, de forma programada, y da información a lo largo del tiempo. Detecta la falla antes que el usuario.
- **Registro (logs):** son automáticos (los escribe el script), llevan timestamp y son inalterables (el script solo inserta, nunca edita ni borra). Además se define qué y dónde se guarda.
- **Trazas:** cada petición lleva un `traceId` (encabezado `X-Request-Id`) para seguirla en el log.
- **Observabilidad:** el dashboard interpreta esos registros para entender el estado del sistema y anticiparse.

---

## 3. Qué se prueba y por qué esos módulos

**Criterio: el MVP.** El ciclo mínimo que da valor es *"el usuario registra hábitos y ánimo, y la mascota lo refleja"*. Se probó ese ciclo y la economía (tienda), que mueve puntos.

| Módulo | Por qué | Qué se prueba |
|---|---|---|
| **M00 Cuenta** | Sin sesión no hay nada; es la puerta de seguridad | Token inválido → 401. Suplantar con `x-user-id` sin token → 401 en producción. La cuenta es la del usuario QA |
| **M01 Mascota** | Ahí se ve el resultado (XP y puntos) | Se lee al inicio (línea base) y al final (**integridad**) |
| **M02 Hábitos** | Núcleo del juego; mueve XP y puntos | El primer check-in del día da 201 y suma XP; el segundo da 409 y **no paga dos veces** |
| **M06 Ánimo** | Parte del MVP | Cada corrida registra un valor distinto; `/hoy` lo refleja; solo el primero del día da 5 XP |
| **M06 Diario** | CRUD completo con borrado real | **Crear → leer → editar → borrar → confirmar que ya no existe** |
| **M04 Tienda** | Economía: un error regala o quita puntos | CRUD de una recompensa personal; **comprar sin puntos → 400** sin mover el saldo |

**Por qué no los demás:**

- **M03 Misiones:** no se pueden borrar, así que dejarían basura cada 3 minutos.
- **M07, M12 y M13 (social y retos):** afectan a otros usuarios.
- **M10:** manda notificaciones push.
- **Módulos del tutor:** son otro rol, fuera del MVP.

Meterlos todos sería "hacerse la vida difícil" y subir el alcance sin necesidad.

### Tipos de prueba (como en clase: qué es, objetivo, dónde y quién)

| Capa | Tipo de prueba | Objetivo | Entorno · quién |
|---|---|---|---|
| Salud | Humo | ¿La API y su base de datos están arriba, y es producción? | PRD · runner automático |
| Contrato | Caja negra / regresión | Los errores salen con el formato prometido (`404 NOT_FOUND`, `400 BAD_REQUEST`) | PRD · runner |
| Seguridad | Caja negra | Sin sesión válida no se entra a datos de nadie | PRD · runner |
| Funcional | Funcional / end-to-end | Se cumple la regla de negocio en el flujo de un día de uso | PRD · runner con usuario QA |
| Integridad | Datos | XP y puntos finales = iniciales + lo que la corrida dijo haber ganado | PRD · runner |

**La idea clave para defenderlo es: disponibilidad ≠ funcionalidad.** Un servicio puede responder 200 y aun así sumar mal. Por eso no basta con un *ping*: hay pruebas que **escriben** y luego comprueban el resultado.

### Reglas para escribir en producción sin dañar nada

1. Solo se escribe con el **usuario QA**: sin amigos, sin retos y sin compartir con el tutor.
2. Todo lo creado lleva `[QA]` y **se borra en la misma corrida**.
3. Si una corrida se corta, el **barrido** de la siguiente limpia lo que quedó.
4. Nada gasta la economía. La compra solo se intenta cuando el usuario **no** alcanza a pagarla.
5. Un **candado** impide dos corridas a la vez en la misma compu.

---

## 4. Los logs

**Dónde están:** MongoDB Atlas → `liferpg_qa`. Para verlos, abre **MongoDB Compass**, pega la `QA_MONGODB_URI` y filtra con `{ esquema: 2 }`.

- `test_runs`: una por corrida. Se guarda siempre, porque es la evidencia del SLA.
- `test_results`: una por petición. Se borra sola a los 90 días (retención por TTL).

| Pregunta | Campo |
|---|---|
| ¿Quién? | `ejecutor` (cron o manual, equipo, herramienta) y `usuarioQA` (correo de la cuenta de pruebas; nunca el token ni la contraseña) |
| ¿Qué? | `accion`, `metodo`, `ruta`, `codigo`, `passed`, `failures` |
| ¿Cuándo? | `timestamp` |
| ¿Cómo? | `tiempoMs`, `fase` (normal o calentamiento), `version`, `entorno` |
| ¿En qué módulo? | `modulo` y `capa` |
| Traza | `traceId` |

---

## 5. Niveles de servicio (SLI, SLO y presupuesto de errores)

| SLI | Fórmula (formato de clase) | De dónde sale | SLO |
|---|---|---|---|
| Disponibilidad | (M − F − E) / (M − E) · 100 | `test_runs.saludOk`, `fase` | ≥ 99 % |
| Éxito de peticiones | (N − N5) / N · 100 | `test_results.codigo` | ≥ 99 % |
| Tiempo de respuesta | T(3 s) / (N − N5) · 100 | `test_results.tiempoMs` | ≥ 95 % |
| Tasa de errores | N5 / N · 100 | `test_results.codigo` | ≤ 1 % |
| Pruebas funcionales | aprobadas / total · 100 | `test_results` con `capa: funcional` | ≥ 99 % |
| Integridad de datos | corridas donde XP o puntos no cuadran | `test_runs.integridadOk` | 0 |

En las fórmulas:

- **M** = minutos medidos (corridas × 3).
- **F** = minutos con la capa de Salud fallando.
- **E** = minutos excluidos (el calentamiento de Render).
- **N** = peticiones.
- **N5** = errores del servidor (5xx o sin respuesta). Un 4xx esperado no cuenta como error.

**Presupuesto de errores** = 100 % − SLO de disponibilidad, aplicado a los minutos medidos. En el dashboard es una **barra de vida**: si baja de la mitad, se congelan los cambios nuevos y se prioriza la estabilidad.

**Exclusiones (van en el SLA):**

- El calentamiento de Render gratuito, que es una limitación del plan y no una falla del código.
- Los minutos en que la compu que corre las pruebas estuvo apagada: eso es "sin medición", no "caída".

---

## 6. Hallazgos: defectos reales que encontraron las pruebas

No se corrigieron, para no arriesgar producción a un día de la entrega. Quedaron en una colección aparte (`npm run hallazgos`). Cuando se corrija el backend, esa misma colección sirve como **prueba de confirmación**. Esto es *"relacionar planes de mejora con los resultados"* (Unidad III).

| # | Defecto | Riesgo |
|---|---|---|
| H1 y H2 | `GET`, `PUT` y `PATCH /habitos/:id` **no piden sesión** | Cualquiera lee o edita hábitos ajenos |
| H3 | Marcar → desmarcar → volver a marcar el mismo día da 409 | El usuario no puede corregir su check-in |
| H4 | El check-in no valida que el hábito sea del usuario | Ganar XP con hábitos ajenos |
| H5 | El "hoy" se calcula en UTC | Para México el día cambia a las 6 p. m. |
| H6 | Si el usuario no existe, el M01 toma al primero de la base | Ver el perfil de otro |
| H7 | Un hábito marcado nunca aparece como "hecho" (`revertedAt: null` en MongoDB) | En la app el hábito siempre sale pendiente |

---

## 7. Lo que NO resuelve (crítica honesta)

Si el profe pregunta, lo mejor es reconocerlo:

1. **Depende de una compu prendida.** Si se apaga, quedan huecos. En una empresa el runner viviría en un servidor; aquí se declara como exclusión.
2. **Cubre 5 de 15 módulos.** Fue a propósito, por el MVP.
3. **La prueba del M02 acepta `409 CONFLICT`** por el defecto H7. Está documentado, pero es más tolerante de lo ideal.
4. **Los SLO los fijó el equipo.** En un SLA real se negocian con el cliente.
5. **El tiempo incluye la red de quien corre las pruebas**, no solo el servidor.
6. **No hay alertas.** Un SLO roto solo se ve en el dashboard; nadie recibe aviso.
7. **Es monitoreo, no CI.** No corre en GitHub Actions, que además tiene un mínimo de 5 minutos.
8. **"Inalterable" es por convención.** Lo correcto sería un usuario de Atlas que solo pueda insertar.
9. **Monitoreo sintético ≠ usuarios reales.** Mide un flujo fijo.
10. **El dashboard corre local**, no está desplegado en internet.

---

## 8. Preguntas probables y respuesta corta

- **¿Por qué escriben en producción?** Porque un 200 no prueba la regla de negocio. Solo se escribe con el usuario QA y todo se deja como estaba.
- **¿Quién hizo qué y en qué módulo?** Con `ejecutor`, `usuarioQA`, `accion`, `modulo` y `timestamp` de `test_results`.
- **¿Cómo sacan los SLI de los logs?** Con las fórmulas de la sección 5, calculadas en `scripts/sli.js` sobre `test_runs` y `test_results`.
- **¿Qué pasa si una prueba falla?** Queda con su traza, el SLI baja y consume presupuesto, se abre el hallazgo, se corrige y se vuelve a medir.
- **¿Por qué cada 3 minutos y no con GitHub Actions?** Porque su mínimo es 5 minutos y se retrasa en horas de carga; node-cron sí cumple los 3.
- **¿Por qué estos módulos?** Son el MVP y la economía; los demás afectan a otros usuarios o no se pueden borrar.
- **¿Qué es el calentamiento?** Render gratuito duerme el servicio. Se mide, se registra y se excluye; no se esconde.

---

## 9. Cómo probarlo en otra compu

```powershell
git clone https://github.com/EmilioArzo/liferpg-qa.git
cd liferpg-qa
npm install
copy .env.example .env
```

1. Pide en privado los valores del `.env` (`QA_MONGODB_URI`, `QA_FIREBASE_EMAIL` y `QA_FIREBASE_PASSWORD`). **Nunca los subas al repo.**
2. Corre una prueba manual con `npm test`. Al final debe decir `Salud OK · Contrato OK · Funcional OK · Integridad OK`.
3. Para ver el dashboard, corre `npm run dashboard` y abre http://localhost:4000.

**Importante:**

- **Solo una compu debe correr `npm run watch`**, porque todos usan el mismo usuario QA. Si dos corren a la vez, la revisión de integridad puede fallar en falso. El candado solo protege dentro de una misma compu.
- Si alguien más ya tiene el `watch` corriendo, en tu compu usa solo `npm run dashboard`: lee la misma base y ves lo mismo.
