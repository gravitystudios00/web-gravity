# Super panel de la agencia (`/admin/`)

Un solo panel privado para el equipo con las métricas de Gravity y de cada
cliente, y un CRM con **una persona por perfil**. Reemplaza la carga semanal
del Metrics Center de Notion. De Notion solo se leen los creativos, los trials
y sus links.

- **URL:** `https://gravity-studios.com/admin/`. Entra con la clave `ADMIN_KEY`, la misma del panel web y del admin del recurso.
- **Vistas:** **Agencia** (Resumen, CRM), y por cliente **Gravity / Caro / Guille**: Resumen · Instagram · Anuncios · Bot · Web (solo Gravity) · CRM.
- **Enlaces:** la vista actual queda en la URL (`#c=caro&t=bot&d=30`), así se puede mandar un link directo.

## De dónde salen los datos

```
Servidor (n8n "Bots · Panel sync", cada 10 min) ──POST /api/ingesta/bot──────┐
  Postgres "bot": bot_contactos (Caro, Guille), contactos (Gravity),          │
  bot_citas, bot_eventos, calendly_reservas, conversiones, anuncios          ├─► Worker web-gravity ─► D1 gravity-recurso ─► /admin/
  Postgres Chatwoot (lectura): usuario de IG de los DMs, etiquetas de Gravity │
GitHub Actions "Metricas al super panel" (diario 08:30 ART) ──POST /api/ingesta/social
  Instagram Graph · Notion (creativos y trials) · Zernio (TikTok/YouTube) · Meta Ads
Web propia (/api/t, quiz, recurso, Calendly) ──────────────────────────────────► D1
```

- **Sin la charla:** del bot nunca se sube el historial, el buffer ni el texto de los mensajes del equipo. Solo fases, etiquetas, respuestas cortas, anuncio de origen y citas.
- **Las claves de afuera no se copian al Worker:** las de Instagram, Notion, Zernio, Meta y Postgres se quedan donde estaban. Los datos llegan empujados con `INGESTA_KEY`.
- **Si una ingesta se corta:** sale un aviso en "Requiere atención". El bot avisa después de 1 hora sin datos; lo social, después de 30 horas.

| Pieza | Dónde |
|---|---|
| Migración D1 | `migrations/0003_agencia.sql` |
| Ingesta | `worker/ingesta.js` (`/api/ingesta/cursor`, `/bot`, `/social`) |
| CRM y unificación | `worker/crm.js` |
| API del panel | `worker/agencia.js` (`/api/agencia/*`) |
| Panel | `src/pages/admin/index.astro`, `src/components/admin/app.ts`, `graficos.ts` |
| Sync de los bots | `D:\Claude\Bot WhatsApp\servidor\bot\nodos\panel-sql.js`, `panel-tandas.js`, workflow `panel-sync.json` (en `generar.mjs`) |
| Sync de redes y anuncios | `C:\Claude\Publicacion Automatica IG\metricas_panel.py` + `.github/workflows/metricas-panel.yml` |

## Claves (solo los nombres)

| Secret | Dónde | Para qué |
|---|---|---|
| `ADMIN_KEY` | Worker | Entrar al panel (Juan) |
| `ADMIN_KEY_<NOMBRE>` | Worker | Una contraseña por persona del equipo, con el mismo acceso (ej. `ADMIN_KEY_TOMAS`). Se crea con `scripts\cargar-claves-panel.ps1 -Pasos usuario`; se quita con `npx.cmd wrangler secret delete ADMIN_KEY_<NOMBRE>` |
| `INGESTA_KEY` | Worker, credencial "Panel Ingesta" de n8n (header `X-Ingesta-Key`), secret de GitHub del repo de publicación | Que solo el servidor y el workflow puedan cargar datos |
| `OPENAI_API_KEY` | Worker | El recurso y la IA que decide si un perfil de Instagram y uno de WhatsApp son la misma persona (modelo `OPENAI_MODEL`) |
| `META_ADS_TOKEN` | Secret de GitHub del repo de publicación | Leer Meta Ads (token de usuario del sistema con `ads_read` sobre las cuentas de Gravity `440300779171266`, Guille `826764786529971` y Caro `1615118622763727`, asignadas al usuario del sistema "Servidor n8n" con "Ver rendimiento") |

## Acceso por API (para que Claude lea los datos)

Con la misma contraseña del panel, mandada en el header `X-Admin-Key`, se puede leer todo desde `https://gravity-studios.com/api/agencia/…`.
- `cliente` es `all`, `gravity`, `caro` o `guille`.
- `desde` y `hasta` van en UTC, con formato `YYYY-MM-DD HH:MM:SS`. Si no se mandan, se toman los últimos 7 días.

| GET | Qué devuelve |
|---|---|
| `clientes` | Clientes y estado de las ingestas |
| `resumen?cliente=&desde=&hasta=` | Tarjetas, series por día, embudo corto y "Requiere atención" |
| `bot?cliente=&desde=&hasta=` | Embudo por fase, dónde se quedan, canales, etiquetas, citas y anuncios |
| `instagram?cliente=&desde=&hasta=` | Cuentas, publicaciones, trials por creativo, TikTok y YouTube |
| `anuncios?cliente=&semana=AAAA-MM-DD` | La semana que arranca ese lunes: una fila por creativo, con lo de Meta y lo del bot |
| `crm?cliente=&q=&estado=&canal=&temp=&offset=` | Lista de personas del CRM |
| `persona?id=` | Ficha: identidades, estado y línea de tiempo |
| `sugerencias?cliente=` | Posibles duplicados |

Los POST (`unir`, `separar`, `rechazar`, `estado`, `creativo`, `reconstruir`) **cambian datos**: Claude no los usa sin que se lo pidan.

Ejemplo en PowerShell, con la contraseña guardada en la variable `$env:PANEL_KEY`:
```
Invoke-RestMethod "https://gravity-studios.com/api/agencia/resumen?cliente=all" -Headers @{ 'X-Admin-Key' = $env:PANEL_KEY }
```

## CRM: una persona, todos sus canales

Cada persona tiene **identidades** (`crm_identidad`):
- `bot` (teléfono o `ig:<id>`)
- `tel` (últimos 10 dígitos)
- `igu` (usuario de IG)
- `email`
- `cw` (código del link de Cleo)
- `web` (persona del registro web)
- `cita`

**Unión automática:** si dos registros del mismo cliente comparten una identidad, son la misma persona y se unen solos. Por ejemplo:
- el teléfono del quiz es el mismo de WhatsApp;
- el `@usuario` del quiz es el mismo del DM;
- el `cw` del link es el `web_id` del contacto de Cleo.

**Instagram ↔ WhatsApp sin dato en común:**
1. Por nombre parecido se arman candidatos (por ejemplo, "laurita.gonzalez.oc" y "Laura González").
2. La IA (OpenAI, el mismo modelo del recurso) recibe solo nombres, usuario, fechas y fase.
3. Si está segura, une. Si duda, el caso queda en **"Posibles duplicados"** del CRM, para unir o descartar con un toque.

Toda unión se puede deshacer desde la ficha, con el botón "Separar".

**Estado del lead** (calculado; el equipo puede fijarlo a mano):
- **Flujo principal:** Nuevo → Conversando → Calificado (llegó a la fase de calificación) → Listo para agendar (etiquetas `quiere_agendar`/`listo_agendar`/`quiere_consulta`, o eligió horario en Calendly y no agendó) → **Agendado**.
- **Después de la cita:** Cita realizada / No vino / Canceló.
- **Cliente:** si tiene un cierre cargado (o a mano).
- **No cerró:** si el último resultado cargado es "No cerró".
- **Cerrado:** modo cerrado o silencio, o la etiqueta `no_paciente`.
- **Temperatura:** caliente si está lista para agendar o el quiz salió caliente; tibio si conversó en los últimos 7 días; frío el resto.

## Anuncio que trajo a cada persona

La columna "Anuncio" del CRM y el bloque "Anuncio que la trajo" de la ficha se calculan en `recalcularPersonas` (`worker/crm.js`) y quedan guardados en `crm_persona` (`anuncio_id`, `anuncio_nombre`, `anuncio_campana`, `anuncio_conjunto`, `anuncio_origen`, `anuncio_pagina`, `anuncio_fecha`). Así la tabla no hace una consulta por fila.

**Orden:**
1. **Bot:** el anuncio de Click to WhatsApp del contacto (`bot_contacto.anuncio_id`). Es exacto.
2. **Web, primer contacto pago:** la visita más vieja con `utm_medium = paid` (o con `ad_id`), de cualquiera de los navegadores de la persona.
   - Con `ad_id`: es exacto.
   - Sin `ad_id`, por nombre: `utm_content` es `{{ad.name}}`, que Meta corta a 100 caracteres. Se busca en los anuncios del cliente (`ads_dia` y `ads_anuncio`) por prefijo, sin espacios dobles ni " - Copia". Si hay varios con el mismo nombre (duplicado en otro conjunto), desempatan el conjunto (`utm_term`), la campaña, que haya tenido gasto ese día y el gasto.
   - Sin match: se muestra el `utm_content` tal cual. Cuando el anuncio llega a `ads_dia`, se vuelve a cruzar solo.
3. **Meta sin parámetros:** llegó con `fbclid` y sin UTM. Se muestra "Meta (sin parámetros)".

`anuncio_origen` es `bot`, `web`, `''` (calculada, sin anuncio) o NULL (falta calcular). Las que faltan se calculan cada 30 minutos (junto con la unificación) y cada vez que llegan anuncios (`atribuirPendientes`).

**UTM codificados de más:** parte de las visitas llegaban como "QUIZ+FUNNEL+-+6%2F12". `recibirEventos` (`worker/tracking.js`) los decodifica al guardar (`decodificarUtm`: '+' es espacio y se decodifica `%XX`; si Meta lo cortó a mitad de un `%`, se recorta). Las filas viejas se arreglaron una vez (08/12/2026).

**Para que sea exacto en los anuncios nuevos**, sumar `&ad_id={{ad.id}}` a los parámetros de URL del anuncio en Meta. Quedaría así:

```
utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}&utm_term={{adset.name}}&utm_content={{ad.name}}&ad_id={{ad.id}}
```

La web lo guarda en `sesiones.ad_id` y en `visitantes.first_ad_id` / `last_ad_id` (`Base.astro` lo captura) y la atribución lo usa antes que el nombre.

La ficha del creativo suma a las personas que entraron a la web desde sus anuncios: en el embudo ("Llegaron (bot y web)"), en la columna "Web" de cada anuncio y en la lista de personas (con la etiqueta "Web").

## Asistencia y cierres (panel lateral de la persona)

- **Citas:** cada una con **Vino / No vino / Sin marcar**. Se puede marcar desde 12 h antes de la cita.
  - La marca manual gana sobre lo que dedujo el bot (`no_show`) y sobre la hora.
  - Si la cita está solo en la ficha del bot, se crea la fila con `origen='panel'`.
- **Aviso al bot (Caro y Guille):** workflow "Bots · Panel → asistencia" de n8n, cuyo código está en `n8n/panel-asistencia/`.
  - El Worker llama a `PANEL_ASISTENCIA_URL` con el header `X-Panel-Secret` (`PANEL_ASISTENCIA_SECRET`, igual a la credencial "Panel Asistencia" de n8n). Espera la respuesta y el panel muestra qué hizo el bot.
  - **No vino, cita de hoy o de ayer:** etiqueta `no_asistio`. El bot de citas hace lo de siempre: el día siguiente a las 10 le ofrece reprogramar ("ayer no alcanzamos a verte…"), con la plantilla de Meta si pasaron 24 h.
  - **No vino, cita de hace 2 o 3 días:** si escribió en las últimas 23 h, se le manda el mismo mensaje con el día correcto y vuelve al paso de los horarios. Si no, no se le escribe, porque la plantilla dice "ayer", y queda una nota privada en Chatwoot.
  - **Más viejas, canceladas o fuera de la agenda del bot:** etiqueta `cita_no_asistio` y nota.
  - **Vino:** etiqueta `cita_asistio`. **Sin marcar:** saca las dos.
  - Para cambiarlo: editar `validar.js` o `armar.js`, correr `node n8n/panel-asistencia/generar.mjs` y desplegar con `desplegar.sh` en el servidor.
- **Resultado:** Cerró (tratamiento, monto y fecha), No cerró (motivo) o En proceso. Se pueden cargar varios. Tabla `crm_cierre`.
- **Tratamientos:** la lista de cada cliente está en `clientes.config.tratamientos` y se edita con el botón "Tratamientos" del CRM. "Otro" deja escribir uno libre.
- **Plata:** los ingresos van en `config.moneda_ventas` del cliente. El costo por cierre va en la moneda de los anuncios.
  - Para el ROAS, el gasto se pasa a la moneda de ventas con `config.cambio_manual` ("1 USD = X", se carga en "Tratamientos y moneda").
  - Si no hay tipo manual, se usa la cotización del día (`config.cambio`). La actualiza el cron diario desde open.er-api.com.

## Usuarios por cliente

`panel_usuarios.cliente` (NULL = equipo). Un usuario de cliente ve solo su cliente, en el panel y en el conector. No puede:
- ver la vista Agencia, la web ni el recurso;
- reconstruir ni enlazar creativos;
- usar `sql` ni `esquema` en el conector.

Se invita con:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\cargar-claves-panel.ps1 -Pasos invitacion -Cliente caro
```

## Tablas con filtros y ficha del creativo

- **Publicaciones, historias y anuncios:**
  - orden por cualquier columna;
  - filtros mínimo y máximo por métrica;
  - búsqueda, columnas a elegir y CSV.

  La API es `GET /api/agencia/publicaciones`, con `min_<métrica>`, `max_<métrica>` y `orden=campo:asc|desc`.
- **Ficha** (`GET /api/agencia/ficha?tipo=publicacion|anuncio|creativo&id=`):
  - KPIs contra la mediana de 90 días;
  - curva de retención del anuncio (`ads_curva`) o, si no corrió como anuncio, el skip rate y el % visto del orgánico;
  - embudo desde la impresión hasta el cierre;
  - crecimiento de vistas;
  - anuncios, personas que trajo y palabras comentadas.

## Comentarios que agendan (pestaña Instagram)

Cuando alguien comenta una palabra ("yo", "info"…) en una publicación, el bot le manda un DM (tabla `bot_comentarios` del servidor). El sync sube cada comentario con:
- la publicación (`media_id`);
- la palabra;
- el usuario.

En el panel, cada comentario se cruza con su persona del CRM, por el DM (`ig:<igsid>`) o por el usuario de IG. Así cuenta aunque después haya agendado por WhatsApp. El panel muestra cuántas personas:
- comentaron;
- respondieron el DM;
- calificaron;
- agendaron (estado agendado, cita realizada, no vino, canceló o cliente).

Se agrupa **por publicación** y **por palabra**. "Por palabra" también suma lo de WhatsApp: la palabra con la que escribió primero el contacto (su `origen`, por ejemplo "yo" en Caro o "info" en Guille).

- **Desde cuándo:** los comentarios se guardan desde el 28/11/2026. Lo anterior no existe.

**Citas hechas:** citas que no se cancelaron, con la fecha ya pasada y sin marca de "no vino". Salen de dos lugares:
- `bot_cita`, que los bots llenan desde fines de noviembre de 2026;
- las citas que solo quedaron en la ficha del contacto (`cita_inicio`, `cita_estado`).

No es asistencia confirmada: si nadie marca "no vino", la cita cuenta como hecha.

## Anuncios por creativo

Funciona igual que el Metrics Center:
- **Una fila por creativo.** Del nombre del anuncio se sacan "AD0X - " y " - Copia", y se cruza con el título del Planificador de Notion.
- **Si no coincide:** aparece en "Anuncios sin creativo" y se enlaza una vez con un selector.

**Columnas:**
- **De Meta:** gasto, resultados, CPR, Hook Rate (reproducciones de 3 s / impresiones), Retention Rate (p100 / 3 s) y CTR.
- **Del bot**, por el id del anuncio de Click to WhatsApp: conversaciones, calificados y agendados.
- **El cruce de los dos:** costo por agendado.
- **Semana:** de lunes a domingo, con flechas que comparan contra la semana anterior.

**Cuentas de clientes:** se comparten como socio desde el negocio del cliente con Gravity Studios (lo aprueba un segundo admin del cliente) y después se asignan a "Servidor n8n" con "Ver rendimiento". Así quedaron Guille y Caro.

**Gravity:** sus campañas de formularios no llevan id de anuncio al bot. Conversaciones y agendados por creativo solo se llenan con anuncios de Click to WhatsApp.

## Embudo semanal y cuello de botella (pestaña Embudo)

Sirve para ver, semana a semana, **en qué paso se pierde la gente**. Código: `worker/agencia-embudo.js`. API: `GET /api/agencia/embudo?cliente=&semana=` (`cliente=all` devuelve solo el cuello de cada cliente, para la vista Agencia).

**Cómo se cuenta**
- **Cohortes:** la gente que entró en la semana (de lunes a domingo, hora de Argentina) y hasta dónde llegó, aunque haya sido después.
- **Pasó:** el % contra el paso anterior que tiene dato.
- **Promedio:** la tasa de las 4 semanas anteriores, ponderada. Solo si esas semanas suman al menos 8 personas en el paso anterior.
- **Cuello de botella:** el paso que más gente perdió **de más** contra su promedio (`(promedio − tasa) × gente del paso anterior`), con al menos 8 personas. Los pasos de Meta (impresiones, clics) se muestran pero no compiten.
- **Paso más débil:** la tasa más baja de la cadena, sin Meta. Es el cuello estructural, aunque esa semana no haya caído.
- **Pasos que tardan** (confirmaron, vinieron, cerraron): no se comparan hasta 14 días después del fin de la semana.
- **Pasos nuevos** (con "Se mide desde"): no se miden en las semanas anteriores a esa fecha.
- **Meta parcial:** Meta manda una vez por día. Si la web ya tiene más gente que los clics de Meta, el % queda en "—".
- **Una persona con varios navegadores o contactos cuenta una vez.**

**Embudos**
- **Gravity:**
  - A. Quiz (/plan): Meta → llegaron → pregunta 1…6 → formulario → datos → WhatsApp → escribieron a Cleo → calificaron → agendaron → vinieron → cerraron.
  - B. Landing (/): Meta → llegaron → casos → video (play, 50 %, 90 %) → agenda → horario o WhatsApp → reservaron o escribieron → vinieron → cerraron.
  - C. Recurso (link de Cleo): link → abrieron → registro → encuesta → 1 y 2+ herramientas → vieron un cartel → WhatsApp → escribieron después (30 min) → agendaron → cerraron. Más una tabla por cartel o punto de contacto (vistos, cerrados y cómo, clics, escribieron).
  - D. Cleo: todas las charlas por fase (`config.embudo_fases`).
- **Caro y Guille:** Meta (impresiones, conversaciones iniciadas) → escribieron al bot → cada fase → agendaron → confirmaron → vinieron → cerraron. Además: mediana de respuesta del equipo, seguimiento automático (cuántos respondieron), no vinieron y cuántos reprogramaron, e ingresos.

**Cortes: Total, Frío, Retargeting, Orgánico.**
- Es **retargeting** si el nombre del conjunto o de la campaña dice `RT` (como palabra), `retargeting` o `remarketing`. Si no, **frío**. Sin anuncio, **orgánico**.
- Se guarda por persona en `crm_persona.anuncio_trafico`.
- **Convención:** los conjuntos de retargeting llevan "RT" en el nombre.

**Clics de Meta contra visitas reales** (tabla por anuncio): clics y vistas de la página de Meta contra los navegadores que llegaron con ese anuncio (en Caro y Guille: conversaciones contra los que escribieron). Solo se comparan los días que Meta ya mandó. En Gravity, los anuncios con el mismo nombre van juntos (sin `ad_id` en la URL el cruce es por nombre).

**Caché:** cada semana se guarda en `embudo_semana`. Se recalcula a los 30 minutos si la semana terminó hace menos de 21 días; si no, a las 12 horas. Si cambia la forma de los datos, se sube `VERSION`. Todo sale de una sola tanda de consultas (límite de 50 por pedido en D1).

**Fases de Gravity:** `config.fase_listo` = 5 (invitación) y `config.calificado` define desde qué fase un contacto cuenta como calificado (si no está, 2).

## Sumar un cliente

1. Una fila en `clientes` (D1):
   - `slug`, `nombre`, `zona`;
   - `tiene` (`web`, `ads_api`, `tiktok`, `youtube`);
   - `config` (`fases`, `calificado`, `listo`, `agenda`, `chatwoot` = id de su cuenta).
2. Su bot ya escribe en `bot_contactos` con su `cliente`: el sync lo toma solo.
3. En `metricas_panel.py`: agregar su slug a `CLIENTE_PANEL` y, si hay cuenta de anuncios legible, a `ADS`.

## Pruebas locales

1. Aplicar la migración en local:
   ```
   npx.cmd wrangler d1 migrations apply gravity-recurso --local
   ```
2. Crear `.dev.vars` con `ADMIN_KEY=…` e `INGESTA_KEY=…`.
3. Levantar el Worker: `npx.cmd wrangler dev`.
4. Mandar datos de prueba a `/api/ingesta/*`.
5. El script de redes tiene `--seco`: no manda nada, guarda los JSON y muestra conteos.
