# Resumen para seguir en gravity-bot: web de Gravity, quiz funnel y super panel

Escrito el 13/12/2026 y actualizado el 14/12/2026 (mudanza al servidor) en el Book (PC Windows de Juan) para la sesión de Claude Code que va a seguir este proyecto en el servidor **gravity-bot** (Linux).

En el servidor el proyecto va en **`/opt/gravity-proyectos/web-gravity`**. **`/opt/gravity-bot` es solo de los bots** (n8n, Chatwoot, Postgres): ahí no se copia nada de este proyecto. Cada comando se aprueba a mano, así que conviene explicar en una línea qué hace cada uno antes de pedirlo.

Sin claves ni tokens en este archivo: solo sus nombres y dónde viven.

**Si estás en `/opt/gravity-proyectos/panel-metricas`** (el chat "Panel de Metricas": super panel y CRM), empezá por la **§11**. Es el mismo repo, en otra copia de trabajo.

---

## 1. Qué es y para qué sirve

Es un solo repo (`gravitystudios00/web-gravity`, rama `main`) con todo lo web de **Gravity Studios**, la agencia de Juan y Tomás (Tomás Cuesta). Gravity consigue pacientes con IA para clínicas estéticas, cirujanos plásticos y odontólogos. Clientes actuales: Caro (Dra. Carolina Alonso) y Guille (Dr. Guillermo Cienfuegos).

| Parte | URL | Para qué |
|---|---|---|
| Landing | `gravity-studios.com/` (+ `/hl1`–`/hl3` variantes de titular, noindex) | Página principal con VSL; tráfico de anuncios → Calendly |
| **Quiz funnel** | `gravity-studios.com/plan` (noindex, sin menú) | Anuncios de tráfico → 6 preguntas → nombre/WhatsApp/Instagram → WhatsApp con el mensaje escrito (termina en `Ref: PG-<cuello>-<momento>`) → Cleo (bot) manda el plan |
| Recurso gratis | `/recurso` | El médico se registra, completa una encuesta y la IA (OpenAI) le arma su oferta, su paciente ideal y 6 guiones |
| Super panel / CRM | `/admin/` (`/admin/panel/` redirige) | Métricas de Gravity, Caro y Guille, con el embudo semanal y el cuello de botella, y CRM de una persona por perfil (WhatsApp, Instagram, web, quiz, Calendly) |
| Conector de Claude | `/mcp` (OAuth, solo lectura) | "Panel de Gravity Studios": Claude lee el panel |
| Otras | `/casos/guillermo`, `/video-j`, `/video-t` (después de agendar), `/privacidad`, `/ig` (302 con UTM para la bio de @gravity.ia, en `public/_redirects`) | |

Hoy el foco del trabajo es el **quiz funnel**. Pero el repo, el Worker y la base son compartidos con todo lo demás: un cambio en uno puede romper otro.

## 2. Dónde está en el Book

- Repo: `C:\Claude\Web Gravity`. Remoto `https://github.com/gravitystudios00/web-gravity.git`.
- Worktree extra: `C:\Claude\Web Gravity\.claude\worktrees\pilar3-panel`, rama `worktree-pilar3-panel` en `d94d794`. No tiene trabajo propio sin guardar.
- Repo vecino del que depende el panel: `C:\Claude\Publicacion Automatica IG` (GitHub `gravitystudios00/publicacion-automatica-ig`). Tiene `metricas_panel.py` y `.github/workflows/metricas-panel.yml`.
- Copia vieja del bot: `D:\Claude\Bot WhatsApp`. **Está desactualizada**: lo vigente está en el servidor, en `/opt/gravity-bot`.
- Bóveda de Obsidian (la memoria compartida con Hermes): `C:\Users\juanm\OneDrive\Documents\Notes`.
  - Copias de las docs en `Gravity/Web/`, notas en `Cerebro/proyectos/web-gravity/` y reglas en `Cerebro/protocolo.md`.
- Memoria de Claude Code de esta carpeta: `C:\Users\juanm\.claude\projects\C--Claude-Web-Gravity\memory\`. Las notas principales:
  - `web-gravity-como-trabajar.md`
  - `quiz-plan-estado.md`
  - `panel-embudo-estado.md`
  - `recurso-estado.md`
  - `preferencias-juan-web.md`
  - `decisiones-juan-panel.md`
  - `panel-no-tocar.md`
  - `web-gravity-estado.md`
  
  Este resumen junta lo esencial de todas.
- Plan aprobado del super panel: `C:\Users\juanm\.claude\plans\stateful-stargazing-popcorn.md`.

### Estructura del repo
```
src/pages/          index, plan (quiz), recurso, [variant] (hl1-3), casos/, admin/, video-j/t, privacidad
src/components/     Quiz.astro (quiz + tarjetas ilustradas de arriba), Cases, Hero, Landing…; admin/ (app.ts, graficos.ts, tabla.ts); recurso/ (Recurso.astro, app.ts, md.ts)
src/data/           quiz.ts (preguntas, mensaje de WhatsApp), recurso.ts (textos del recurso), site.ts, reviews.ts
src/layouts/Base.astro   GA4, Clarity, Meta Pixel, gTrack(), fbclid/fbc
worker/             index.js (router + cron), tracking.js (/api/t, personas), meta.js (CAPI), calendly.js,
                    agencia.js / agencia-embudo.js / agencia-tablas.js (API del panel), crm.js (unificación),
                    ingesta.js (/api/ingesta/bot y /social), mcp.js (conector Claude), panel.js, util.js,
                    recurso/ (routes, openai, limits, admin, prompts/)
migrations/         0001…0012 (D1)
docs/               panel-agencia.md, panel-conector-claude.md, panel-alta-claude.md, quiz-plan-cleo.md,
                    tracking-y-medicion.md, historial-sitio-web-gravity.md, analisis-y-plan.md
n8n/panel-asistencia/   workflow "Panel → asistencia" (generar.mjs, armar.js, validar.js, desplegar.sh, workflow.json)
scripts/            cargar-claves-panel.ps1 (secrets), process-vsl.mjs (ffmpeg → R2), optimize-images, process-*, fetch-fonts, build-og-image, redact-chats
wrangler.jsonc      Worker "web-gravity", vars, D1, cron
CONTEXTO.md         ficha viva que se copia al cerebro (no se commitea)
```

## 3. Stack, servicios y APIs

- **Astro 5** (5.18.2) estático + React 18, solo en una isla. Lleva `@astrojs/sitemap`, y `sharp` para imágenes. Node en el Book: v24.15.0.
- **Cloudflare**:
  - **Worker `web-gravity`**: sirve `dist/` como assets y corre `worker/index.js` para `/api/*`, `/mcp`, `/oauth/*` y `/.well-known/oauth-*`.
  - **D1 `gravity-recurso`** (id `2648d9f7-c2a8-48c3-a044-e90b909d770e`, binding `DB`): una sola base para la web, el recurso, el panel y el CRM.
  - **R2** bucket `web-gravity-assets`: el VSL de 115 MB.
  - **Workers Builds** conectado a GitHub: cada push a `main` corre `astro build` y `wrangler versions upload`, y publica en 1 a 3 minutos.
- **Meta**:
  - Pixel y API de conversiones, con el conjunto "Gravity Pixel - 23/11" (`META_PIXEL_ID 4149392285331933`) y Graph API v26.0.
  - Cuentas publicitarias: Gravity `440300779171266`, Guille `826764786529971`, Caro `1615118622763727`.
- **OpenAI** Responses API, modelo `gpt-6.1-terra` (var `OPENAI_MODEL`). La usan el recurso y la IA que une perfiles de Instagram con los de WhatsApp.
- **Calendly**: reservas para el evento `Schedule` de la landing.
- **ManyChat** API (`/api/mc`, etiquetas del bot).
- **n8n** en el servidor (`n8n.gravity-studios.com`). Webhooks que llama el Worker:
  - `…/webhook/quiz-lead-36a69739`: workflow "Gravity · Leads quiz", copia del lead para Cleo.
  - `…/webhook/web-evento-4f9c2a`: etiquetas `web_*` en Chatwoot.
  - "Panel → asistencia": avisa al bot cuando alguien no vino (URL y secreto en las secrets).
- **open.er-api.com**: cotización del dólar para el ROAS.
- Medición: GA4, Microsoft Clarity (`data-clarity-unmask` en `<body>`), Meta Pixel + CAPI y el registro propio en D1 (`visitantes`, `sesiones`, `eventos_web`, `personas`).
- Eventos de Meta por funnel:
  - quiz: `Lead` y `LeadCaliente`
  - landing: `Schedule`, `EligioHorario` y `VideoCompleto`
  - recurso: `Lead` y `Contact`
- Datos que entran al panel:
  - n8n "Bots · Panel sync" (cada 10 min) → `POST /api/ingesta/bot`
  - GitHub Actions "Metricas al super panel" (diario 08:30 ART, en el repo de publicación) → `POST /api/ingesta/social` (Instagram, Notion, Zernio y Meta Ads)
  - la web escribe al instante

## 4. Tareas programadas

| Qué | Dónde corre | Cuándo | Nota |
|---|---|---|---|
| Cron del Worker: limpia visitantes anónimos de más de 180 días y tokens MCP vencidos, y actualiza la cotización | Cloudflare (`triggers.crons: "0 7 * * *"`) | 07:00 UTC (04:00 ART) | El deploy por git **no** aplica cambios de cron: hace falta `npx wrangler triggers deploy` |
| "Bots · Panel sync" | n8n del servidor | cada 10 min | Pertenece a los bots (`/opt/gravity-bot`), no a este proyecto |
| "Metricas al super panel" | GitHub Actions, repo `publicacion-automatica-ig` | diario 08:30 ART + disparo manual | Hay una propuesta de pasarlo a cada 3 o 4 h, que Juan no respondió |

En el Book no hay ningún cron ni tarea programada de este proyecto.

## 5. Credenciales: solo nombres y dónde están

**Secrets del Worker `web-gravity`** (en Cloudflare; se cargan con `wrangler secret put NOMBRE` pegando el valor en el prompt):
- `ADMIN_KEY`: contraseña del panel y del admin del recurso.
- `ADMIN_KEY_<NOMBRE>`: una por persona del equipo o por cliente (por ejemplo, `ADMIN_KEY_TOMAS`).
- `INGESTA_KEY`: también está en la credencial "Panel Ingesta" de n8n (header `X-Ingesta-Key`) y como secret de GitHub del repo de publicación.
- `OPENAI_API_KEY`
- `META_CAPI_TOKEN`: token del conjunto de datos del pixel.
- `CALENDLY_TOKEN`
- `MANYCHAT_API_KEY`
- `PANEL_ASISTENCIA_URL` y `PANEL_ASISTENCIA_SECRET`: el workflow de n8n "Panel → asistencia".

**Vars no secretas** (en `wrangler.jsonc`):
- `META_PIXEL_ID`
- `META_TEST_EVENT_CODE`: vacío en producción.
- `OPENAI_MODEL`
- `RECURSO_TOPE_DIARIO` (400)
- `RECURSO_TOPE_USD_USUARIO` (0.30)
- Solo para pruebas: `OPENAI_URL` y `N8N_LEADS_URL`.

**Secrets de GitHub** (repo `publicacion-automatica-ig`): `INGESTA_KEY` y `META_ADS_TOKEN` (usuario del sistema "Servidor n8n", con `ads_read`).

**Locales del Book (no se copian; en el servidor se rehacen):**
- `.dev.vars` en la raíz del repo, con `INGESTA_KEY` y `ADMIN_KEY` para `wrangler dev`. Está en `.gitignore` y conviene borrarlo al terminar.
- Login de wrangler (OAuth) en el perfil de Windows de Juan.
- Login de `gh` y las credenciales de git para hacer push a GitHub.
- Llave SSH al servidor: `~\.ssh\gravity_vps` (usuario `deploy@167.233.235.169`). Ya en el servidor no hace falta para este proyecto.
- El repo de publicación tiene su propio `.env` (de ahí `cargar-claves-panel.ps1` toma `OPENAI_API_KEY`).

**Reglas:**
- Las claves las carga Juan.
- Nunca pidas, muestres, leas ni pegues un valor en el chat, en un comando ni en la bóveda.
- No saques el token OAuth de wrangler para usar la API de Cloudflare a mano: el filtro de permisos lo bloqueó.
- Los logs del Worker los mira Juan en el dashboard o con `wrangler tail`.

## 6. Cómo se corre, se prueba y se publica

En el Book se usa PowerShell con `npx.cmd`. En Linux es `npx` a secas.

```bash
cd /opt/gravity-proyectos/web-gravity
npm ci                      # instala; sharp baja su binario de Linux
npm run dev                 # Astro en :4321 (solo el sitio estático)
npm run build               # obligatorio antes de commitear; genera dist/
npx wrangler dev --port 8788            # sitio + Worker con D1 local (.dev.vars)
npx wrangler dev --port 8790 --remote --var ADMIN_KEY_PRUEBA:<clave-aleatoria>   # panel con datos reales
```
Wrangler no está en `package.json`: lo baja `npx`.

**Probar:**
- Revisar en escritorio y a 412×800, sin scroll horizontal (`document.documentElement.scrollWidth <= innerWidth`).
- En el servidor no hay pantalla. Para ver la página hace falta Playwright headless (`npx playwright install --with-deps chromium`) o un túnel SSH al puerto (por ejemplo `ssh -L 4321:localhost:4321`) para mirarla desde el Book.
- Recurso sin gastar OpenAI: `wrangler dev` con `--var OPENAI_URL:http://127.0.0.1:8799/v1/responses --var OPENAI_API_KEY:local-test --var N8N_LEADS_URL:http://127.0.0.1:8799/n8n` y un mock SSE en el 8799. El mock vivía en un scratchpad y se perdió: hay que rehacerlo.
- Para no mandar leads falsos a n8n: `N8N_LEADS_URL=http://127.0.0.1:9/`.
- Panel local: poner la clave de prueba en `localStorage` con el nombre `g_admin_key`.

**Base D1:**
- Leer: `npx wrangler d1 execute gravity-recurso --remote --json --command "SELECT …"`.
- Migraciones: `npx wrangler d1 migrations apply gravity-recurso --local -y` y después `--remote`.
- **Plan gratis: 5 M filas leídas por día** (UTC; se reinicia a las 21:00 ART) y 50 consultas por pedido. El 8/12 se pasó y fallaron leads. Antes de correr algo pesado en `--remote`, estimar las filas. Uso del día: `wrangler d1 info gravity-recurso`.

**Publicar:**
1. `npm run build`.
2. Commit solo de los archivos propios: `git add <archivo>`, nunca `git add .`.
3. `git push origin main`.
4. Cloudflare publica en 1 a 3 minutos.
5. Verificar con `curl` en loop contra gravity-studios.com hasta que aparezca el cambio.
6. Mirar la página.
- Si no aparece, publicar a mano: `npm run build && npx wrangler deploy`.
- **Trampa (10/12):** un `wrangler deploy` manual se pisa con el próximo push de cualquiera, porque el deploy automático publica `origin/main`. Siempre hacer push de lo que se despliega, y antes mirar `git status -sb` (ahead/behind).
- Los commits terminan con la línea `Co-Authored-By` que indique el sistema.

## 7. Estado al 13/12/2026

**En producción:**
- La landing, con la insignia "Solo para Cirujanos Plásticos, Clínicas Estéticas u Odontólogos" arriba del titular.
- El quiz `/plan` completo, con 3 tarjetas **ilustradas en HTML/CSS** arriba (servicios con el estrella, oferta, guion tipo reel). Usan un ejemplo inventado; en el celular el guion no aparece.
- El recurso, con 7 puntos de contacto a WhatsApp.
- El panel v2: accesos por persona, CRM, anuncios por creativo, comentarios que agendan, asistencia y cierres.
- El conector `/mcp`.
- La CAPI del quiz y la de la landing (Meta acepta los eventos desde el 26/11, cuando se cargó el token nuevo).

**Mudanza al servidor (14/12/2026):**
- Todo lo pendiente del Book está en GitHub y en producción: los 6 commits (embudo, pestaña Embudo, CRM, reintento del quiz, 503 si D1 falla) y la copia de los leads al bot por n8n (`7627fbf`). Verificado en gravity-studios.com: el script de `/plan` tiene `g_lead_pend`, `/api/agencia/embudo` responde 401 sin clave y el panel trae la pestaña Embudo.
- El repo está en **`/opt/gravity-proyectos/web-gravity`**, rama `main`, al día con `origin/main`. Se clonó desde un `git bundle` del Book porque el servidor no tiene acceso a GitHub. El remoto ya apunta a `https://github.com/gravitystudios00/web-gravity.git`.
- **Node 22.22.1 y npm 9.2** instalados con apt (paquetes de Ubuntu). `npm ci` y `npm run build` andan: 13 páginas en ~10 s.
- Probado en el servidor con `wrangler dev` (4.173) y D1 local: `/`, `/plan/`, `/recurso/`, `/admin/` y `/privacidad/` dan 200, `/ig` da 302 con UTM, `/api/t` da 204 y el panel sin clave da 401.
- **Faltan credenciales en el servidor** (las carga Juan; no van en el repo ni en la bóveda):
  - **GitHub**: no hay deploy key ni `gh`, así que no se puede hacer `git pull` ni `git push`. Opciones: una deploy key con escritura en `gravitystudios00/web-gravity` (en `~/.ssh` del usuario `deploy`, cambiando el remoto a `git@github.com:gravitystudios00/web-gravity.git`), o instalar `gh` y `gh auth login`. Configurar además `git config user.email` con el email de la cuenta de GitHub.
  - **Cloudflare**: `wrangler whoami` dice "not authenticated". Hace falta un API token (Workers Scripts edit, D1 edit, Workers R2 edit, account read) como `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, en un archivo de entorno con permisos 600 fuera del repo (por ejemplo `~/.config/gravity/cloudflare.env`, cargado desde `~/.bashrc`). Sin esto no se puede consultar la D1 remota, cargar secrets ni hacer `wrangler deploy`. El deploy normal (push a `main`) no lo necesita: lo hace Cloudflare.
- **Tareas programadas:** en el Book no había ninguna de este proyecto (ni del Programador de tareas de Windows ni de Claude). Todo lo programado sigue donde estaba: el cron del Worker en Cloudflare, "Bots · Panel sync" en n8n y "Metricas al super panel" en GitHub Actions. No hubo que mover nada.
- En el Book no queda nada corriendo de este proyecto. La carpeta `C:\Claude\Web Gravity` sigue ahí como copia (no se borró).

**Decisiones tomadas:**
- **El panel (D1) es la fuente de los leads**: tabla `personas` (origen `quiz`/`recurso`) unida al CRM. Todo lead del quiz y del recurso tiene que terminar en su perfil del CRM. n8n recibe solo una copia para el bot.
- Medir todo lo que se pueda de los embudos, para ver el cuello de botella de cada uno semana a semana:
  - Gravity: quiz, landing, recurso y Cleo.
  - Caro y Guille: anuncios → WhatsApp.
- **Sin códigos en los mensajes de WhatsApp**. Los cruces se hacen así:
  - quiz y recurso: por teléfono e Instagram
  - landing: por UTM y hora
- Frío vs retargeting **solo por el nombre**: "RT" (o retargeting/remarketing) en el nombre del conjunto o de la campaña.
- UTM de los anuncios: `utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}&utm_term={{adset.name}}&utm_content={{ad.name}}&ad_id={{ad.id}}`.
- Lo que tiene que hacer Cleo con el quiz y el recurso está en `docs/quiz-plan-cleo.md`. Lo implementa el chat de los bots, no este.
- No usar "Configurar eventos" de Meta: duplicaría los eventos que ya salen por código.

**Pendientes:**
1. ~~Push de los 6 commits y de la copia de leads~~: hecho el 14/12/2026 y verificado en producción. Falta cargar en el servidor las credenciales de GitHub y Cloudflare (ver arriba).
2. Probar el reintento del quiz con un formulario real desde la app de Instagram en el celular. No se verificó.
3. **Incidente del recurso (desde el 09/12):** la generación falla de forma intermitente. Hubo 13 errores; a una usuaria le fallaron 11 seguidos en menos de un segundo. Es una respuesta no-OK de OpenAI (`worker/recurso/openai.js`). Se sospecha que falta saldo o hay un límite en la cuenta de OpenAI.
   - Hay que mirar el status con `wrangler tail web-gravity --format pretty --search OpenAI` mientras Juan genera, o que Juan revise Billing/Limits.
   - Aparte, un usuario reportó que el email le daba "inválido"; no quedó registro.
4. Lead perdido el 8/12, entre las 20:25 y las 20:35 ART (límite de D1): Juan tiene que buscar "LEAD NO GUARDADO" en los logs del Worker. Puede que ya no estén.
5. Confirmar en el Administrador de eventos que `Schedule` llega. Del lado de Juan quedan:
   - activar la coincidencia avanzada automática;
   - crear la conversión personalizada `EligioHorario`;
   - en GA4, marcar los eventos clave, crear la dimensión `source`, poner la retención en 14 meses y conectar Clarity.
6. Juan todavía no contestó dos decisiones: si contratar Workers Paid (USD 5/mes, por el límite de D1) y si correr la Action de Meta cada 3 o 4 horas.
7. Fase 3 en Cleo, en el n8n de producción: registrar eventos (`ia`, `fase`, `pase`, `humano`, `seguimiento`, `cita_*`, `link_web`, `mensaje`) y el origen del primer mensaje, y en el Worker cruzar landing→contacto por hora (±3 min). Está aprobado, pero se prueba con un número de prueba que tiene que dar Juan; no se empezó. Es trabajo del servidor del bot.

## 8. Qué depende del Book y qué hacer en el servidor

| Del Book | En el servidor |
|---|---|
| Rutas `C:\Claude\Web Gravity` | Repo en `/opt/gravity-proyectos/web-gravity` (clonado o desde el bundle; ver §7). Si git se queja de "dubious ownership": `git config --global --add safe.directory /opt/gravity-proyectos/web-gravity` |
| PowerShell, `npx.cmd`, `.ps1` | Bash y `npx`. `scripts/cargar-claves-panel.ps1` usa `Read-Host`, `gh`, `ssh` y la ruta `C:\Claude\Publicacion Automatica IG`: rehacerlo en bash con `read -s`, o que Juan lo siga corriendo desde el Book |
| Node v24 | Instalar Node 22 LTS o 24 (Astro 5 pide 18.20.8 o más). `npm ci` |
| `wrangler` con login OAuth del navegador | Sin navegador: un **API token de Cloudflare** (permisos: Workers Scripts edit, D1 edit, Workers R2 edit, account read) que Juan carga como variable de entorno `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, en un archivo de entorno con permisos 600 y fuera del repo. Otra opción: `wrangler login` con un túnel al callback |
| Push con las credenciales de GitHub de Juan | Una deploy key con escritura en `gravitystudios00/web-gravity`, o `gh auth login`, que hace Juan. Configurar `git config user.name gravitystudios00` |
| `gh` CLI (secrets del repo de publicación) | Instalar `gh` y loguear, solo si hace falta cargar `INGESTA_KEY` o `META_ADS_TOKEN` |
| `.dev.vars` | Rehacerlo en el servidor con valores de prueba (`ADMIN_KEY`, `INGESTA_KEY`), nunca los de producción. Va en `.gitignore` |
| ffmpeg (`scripts/process-vsl.mjs`) | `apt install ffmpeg`, solo si hay que reprocesar el VSL |
| `_local-media/video/vsl.mp4` (116 MB, fuera de git) | No hace falta: ya está en R2. Copiarlo solo si se va a reprocesar |
| `_originales/casos` (4,4 MB, fuera de git) | **Tiene datos de pacientes sin tapar.** No copiar al servidor salvo que Juan lo pida; se queda en el Book |
| `.claude/launch.json`, `.claude/skills/` (skills de diseño y animación) y `skills-lock.json` | Opcional: copiar si se quieren usar. `launch.json` usa `npm`/`npx`, y en Linux funciona igual |
| Panel de navegador y Playwright MCP del Book | Playwright headless en el servidor, o túnel SSH para mirar desde el Book |
| Mock de OpenAI (en un scratchpad, perdido) | Rehacerlo si se va a probar el recurso en local |
| Copia vieja del bot en `D:\Claude\Bot WhatsApp` | No usar. Lo vigente está en `/opt/gravity-bot`, en el mismo servidor |
| Bóveda de Obsidian | Se sincroniza sola con el servidor (ver `CLAUDE.md` global de Juan). Las docs de `docs/` tienen copia en `Gravity/Web/`: mantenerlas iguales |
| GPU | No se usa |
| Kaspersky en la PC de Juan (inyecta scripts y bloquea el pixel) | En el servidor no está: las pruebas del pixel y de velocidad son más confiables ahí |
| No hay Python en el Book | En el servidor hay Python, pero este proyecto no lo necesita |

**No copiar:** `node_modules/`, `dist/`, `.astro/`, `.wrangler/` (136 MB de caché local), `.agents/`, `.playwright-mcp/` ni `.claude/worktrees/`.

**Ventaja de estar en el servidor:** n8n, Chatwoot y Postgres son locales. Igual no se tocan desde este proyecto sin el OK de Juan, y lo de los bots vive en `/opt/gravity-bot`.

## 9. Preferencias de Juan y reglas

- Responder **siempre en español rioplatense**, corto y concreto. Recomendar en vez de listar opciones.
- **Pedir OK** antes de:
  - publicar (push o deploy);
  - tocar el servidor del bot o n8n;
  - gastar plata (Workers Paid, OpenAI);
  - borrar;
  - mandar mensajes a terceros.
  
  Cuando Juan pide un cambio en la web, publicarlo es el flujo normal, pero hoy hay commits pendientes que primero necesitan su OK (ver §7).
- **"NO SAQUES NADA"**: cuando pide agregar algo, solo agregar ahí.
- Si el pedido es solo para celular: no tocar escritorio ni cambiar contenido. Cada sección tiene que entrar en una pantalla de teléfono.
- Diseño:
  - texto en Inter; títulos, botones y marca en Baloo Da 2;
  - colores de Gravity: negro y amarillo `--g-accent`;
  - el panel, el quiz y el recurso con estilo Apple (rellenos, bordes finos, listas agrupadas);
  - la landing mantiene su propio diseño.
- Para mostrar el recurso: **ilustraciones claras que no mientan**. Nada de capturas con texto chico, ni gráficos con números que el recurso no da.
- Carteles a WhatsApp que no molesten: como máximo 2 por visita, cada uno una vez por persona, 45 s entre avisos y nada mientras se genera.
- **Nunca publicar:**
  - CBU/CVU ni números de operación;
  - caras o nombres de pacientes (las capturas de agenda van tapadas);
  - datos de leads.
  
  Los originales van fuera de `public/`.
- No volver a mencionar la facturación ni el consentimiento de Guille: "está todo hablado".
- Para pasarle algo a Tomás: crear una subpágina en Notion, en "⌛ Documentos Temporales" (`42bd6d201634801f9103d24ed275271a`), y mencionarlo.
- Varias sesiones trabajan en este repo. `Quiz.astro`, `recurso/*` y el Panel v2 (`agencia*.js`, `crm.js`, `ingesta.js`, `mcp.js`) tuvieron cada uno su sesión. Antes de empezar: `git pull` y `git log`. Commitear solo lo propio.
- Archivos que no se commitean: `.claude/launch.json`, `.claude/settings.local.json`, `CONTEXTO.md`, `.agents/`, `.playwright-mcp/`, `backfill/tiktok_gravity.json`.
- **Nunca** tocar "Revocar identificadores" (Meta).
- No poner el email de Juan en pedidos a servicios externos.
- Borrar datos de producción solo si son derivados y erróneos, y guardando un respaldo. Si no, preguntar.
- Lo que se construya y haya que vigilar lleva una ficha en `Notes/Cerebro/operacion/<nombre>.md` para Hermes.

## 10. Trampas conocidas

- `wrangler d1 execute --command` con `||` o comillas raras se rompe en algunos shells, y `--file` no devuelve filas. En Linux suele andar bien con comillas simples afuera.
- Astro: un comentario JSX entre `</head>` y `<body>` se imprime como texto. Los comentarios van dentro de un elemento.
- Escribir JS con un heredoc de node se comió las barras de las regex: editar con una herramienta de edición.
- El repo mezcla CRLF y LF: no hacer reemplazos ciegos de líneas completas.
- Si se rebuildea `dist` con `wrangler dev` corriendo, se cae (ENOENT de chunks): hay que relanzarlo.
- Meta corta `{{ad.name}}` a 100 caracteres, y algunos UTM llegan doble codificados (`tracking.js` los decodifica).
- Clarity tapa los números por defecto: por eso `<body>` lleva `data-clarity-unmask`.
- `docker compose exec -T` se come el stdin del script: agregar `</dev/null`. Vale solo si se lee el Postgres de los bots, y con OK.

**Para empezar en el servidor:** leé este archivo, después `docs/panel-agencia.md`, `docs/tracking-y-medicion.md` y `docs/quiz-plan-cleo.md`. Corré `git status -sb` y `git log -10` para ver si los commits de §7 ya llegaron. Recién ahí tocá código.

## 11. Panel de métricas (super panel y CRM) en `/opt/gravity-proyectos/panel-metricas`

Mudado el 14/12/2026 desde el chat "Panel de Metricas" del Book. Es para la sesión de Claude Code que siga el **super panel** (`gravity-studios.com/admin/`), el **CRM**, la pestaña **Embudo** y el **conector `/mcp`**. Todo lo de §5, §6, §9 y §10 vale igual acá.

### Qué es

- Una **copia de trabajo aparte del mismo repo `web-gravity`** (rama `main`). Otras sesiones trabajan en `/opt/gravity-proyectos/web-gravity` (web y quiz) y `/opt/gravity-proyectos/super-recurso` (recurso), todas sobre el mismo `main`. Antes de tocar algo: `git pull --rebase`. Commitear solo lo propio.
- **`sync-redes`** es un enlace a `../publicacion`, el repo `publicacion-automatica-ig` que mudó otra sesión. Ahí está `metricas_panel.py`, el script que carga Instagram, TikTok/YouTube (Zernio), Notion y Meta Ads en el panel. El enlace está en `.git/info/exclude`. **No toques el resto de ese repo:** es el sistema de publicación y tiene su propio resumen (`sync-redes/RESUMEN-PARA-GRAVITY-BOT.md`).

### Archivos del panel

| Qué | Dónde |
|---|---|
| API del panel | `worker/agencia.js`, `agencia-embudo.js`, `agencia-tablas.js` |
| CRM (unifica perfiles) | `worker/crm.js` |
| Entrada de datos | `worker/ingesta.js` (`/api/ingesta/bot` desde n8n y `/api/ingesta/social` desde `metricas_panel.py`) |
| Conector de Claude | `worker/mcp.js` |
| Pantalla | `src/pages/admin/index.astro`, `src/components/admin/app.ts`, `graficos.ts`, `tabla.ts` |
| Base | D1 `gravity-recurso`, `migrations/0001…0012` |
| Docs | `docs/panel-agencia.md` (la referencia completa), `docs/panel-conector-claude.md`, `docs/panel-alta-claude.md` |
| Sync de los bots | n8n "Bots · Panel sync" (`panel-sql.js`, `panel-tandas.js`), en `/opt/gravity-bot`. **No se toca desde acá** |

### Cómo corre (nada de esto dependía del Book)

- El panel es el Worker `web-gravity` en Cloudflare: se publica con cada push a `main`.
- Los datos entran solos:
  - n8n "Bots · Panel sync" cada 10 min;
  - GitHub Actions "Metricas al super panel" (repo `publicacion-automatica-ig`), diario a las 08:30 ART y cada 4 h solo historias;
  - la web, al instante.
- El cron del Worker (07:00 UTC) limpia los visitantes viejos y los tokens del MCP, y actualiza la cotización.
- **En el Book no había ninguna tarea programada ni proceso del panel.** Revisé el 14/12 el Programador de tareas de Windows, las tareas de Claude y los procesos `wrangler`, `astro` y `metricas`. No había nada que pasar al servidor ni que apagar. La Action sigue en GitHub, y moverla al cron del servidor solo tendría sentido si Juan lo pide, porque necesitaría todas sus claves (ver abajo).

### Qué dependía del Book

Lo mismo que en §8:
- el login de wrangler;
- las credenciales de GitHub;
- `.dev.vars`;
- PowerShell y `npx.cmd`;
- `scripts/cargar-claves-panel.ps1`, que usa la ruta `C:\Claude\Publicacion Automatica IG` y `gh`. En el servidor, el repo de publicación está en `sync-redes/`.

### Qué hay instalado y probado en el servidor (14/12/2026)

- Node 22.22.1 y npm, con apt. `npm ci` y `npm run build` andan: 13 páginas en unos 8 s. Wrangler 4.173.1 por `npx`.
- Prueba con `wrangler dev --local`, D1 local con las 12 migraciones y claves de prueba al azar en `.dev.vars`, que después se borraron junto con la base local:
  - `/admin/` dio 200;
  - `/api/agencia/{yo,clientes,resumen,embudo,anuncios,crm}` dieron 200 con el header `X-Admin-Key` y 401 sin él;
  - `POST /api/ingesta/social` dio 200 con `X-Ingesta-Key` y 401 sin él.
- `metricas_panel.py`, con el `.venv` de `sync-redes` (Python 3.14): `--help` anda, y `--seco --solo ads_dia` corre y saltea los anuncios porque falta `META_ADS_TOKEN`.
- Para levantarlo de nuevo:
  ```bash
  cd /opt/gravity-proyectos/panel-metricas
  printf 'ADMIN_KEY=%s\nINGESTA_KEY=%s\nN8N_LEADS_URL=http://127.0.0.1:9/\n' "$(openssl rand -hex 12)" "$(openssl rand -hex 12)" > .dev.vars
  npx wrangler d1 migrations apply gravity-recurso --local
  npx wrangler dev --port 8795 --local
  ```
  En otra terminal: `curl -H "X-Admin-Key: <la de .dev.vars>" localhost:8795/api/agencia/embudo?cliente=gravity`. Al terminar, borrar `.dev.vars` y `.wrangler/state`.

### Credenciales que faltan en el servidor

No están cargadas. Las carga Juan y nunca van en el repo ni en la bóveda.

- **Cloudflare**: `wrangler whoami` dice "not authenticated". Hace falta `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, con permisos Workers Scripts edit, D1 edit y account read, en un archivo de entorno con permisos 600 fuera del repo. Sin esto no se puede:
  - leer la D1 real (`--remote`), ni ver el uso de D1 (`d1 info`);
  - aplicar migraciones remotas, ni `wrangler deploy`/`tail`;
  - probar el panel con datos reales (`wrangler dev --remote`).
- **GitHub (push)**: falta una deploy key con escritura o `gh auth login`, más `git config --global user.name` y `user.email`. `web-gravity` es público, así que `git pull` sí anda; el push no. `publicacion-automatica-ig` es privado: ni pull ni push.
- **Para correr `metricas_panel.py` de verdad**, solo si se mueve al servidor; hoy corre en GitHub Actions con estos secrets:
  - `INGESTA_KEY`, `META_ADS_TOKEN`, `NOTION_TOKEN`, `CONFIG_URL`, `CONFIG_TOKEN`;
  - `GRAVITY_IG_USER_ID`/`_ACCESS_TOKEN`, `GRAVITY_CLINICAS_IG_*`, `CARO_IG_*`, `GUILLERMO_IG_*`;
  - `ZERNIO_API_KEY`, `GRAVITY_ZERNIO_API_KEY`.

  Irían en `sync-redes/.env`, que es de la sesión de publicación: coordinarlo con ella.

### Estado y pendientes del panel

- En producción y verificado el 14/12:
  - la pestaña Embudo, con el cuello de botella semanal y el corte frío/retargeting/orgánico;
  - el CRM con el índice `unida_a` (la lista leía 2,3 M filas y ahora lee unas 7 mil);
  - el CRM sin teléfonos falsos de los usuarios de WhatsApp;
  - el reintento del lead del quiz, y el 503 cuando D1 falla.
- Pendientes: los puntos 2, 4, 6 y 7 de §7. Los más del panel son:
  - que Juan decida Workers Paid y la Action cada 3 o 4 h;
  - la Fase 3 de Cleo (eventos y origen), que es del chat de los bots.
- Plan de medición completo: `docs/panel-agencia.md` § "Embudo semanal y cuello de botella". El plan original quedó en el Book.
