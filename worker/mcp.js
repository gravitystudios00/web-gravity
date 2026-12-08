/**
 * Conector de Claude: servidor MCP remoto (Streamable HTTP, solo JSON) con OAuth 2.1 propio.
 * Sirve para agregar el panel en Claude → Configuración → Conectores → "Agregar conector
 * personalizado" con la URL https://gravity-studios.com/mcp. Ver docs/panel-conector-claude.md.
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   metadatos del recurso (RFC 9728)
 *   GET  /.well-known/oauth-authorization-server        metadatos del servidor OAuth (RFC 8414)
 *   POST /oauth/register     registro dinámico de clientes (RFC 7591), solo redirects de Claude o localhost
 *   GET  /oauth/authorize    pantalla de login: la clave del panel de cada uno
 *   POST /oauth/authorize    valida la clave y redirige con un código (5 min, un solo uso, PKCE S256)
 *   POST /oauth/token        código → tokens; refresh_token → tokens nuevos (rota el refresh)
 *   POST /mcp                JSON-RPC de MCP con "Authorization: Bearer <token>"
 *
 * Solo lectura: métricas, CRM y SQL (SELECT) sobre toda la base menos las tablas de claves. Cada consulta
 * queda en mcp_log. Los tokens se guardan hasheados (mcp_token). Para sacarle el acceso
 * a alguien: borrar su usuario (panel_usuarios o su secret) o sus tokens en mcp_token.
 */
import { empty, json } from './util.js';
import { accesoPanel, altaUsuario, clienteDeUsuario, sha256 } from './recurso/admin.js';
import { lectura } from './agencia.js';

const PROTOCOLOS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const ACCESO_SEG = 8 * 3600;
const REFRESH_DIAS = 60;
const SCOPE = 'panel.lectura';
const REDIRECTS_OK = [
  /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/[\w\-./]*$/, // Claude Code y MCP Inspector
];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
};

const conCors = (res) => {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
};

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const azar = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const s256 = async (verifier) => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function mcp(request, env, ctx, url) {
  if (request.method === 'OPTIONS') return conCors(empty(204));
  if (!env.DB) return json({ error: 'Sin base.' }, 500);
  const origen = url.origin;
  const p = url.pathname;
  try {
    if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')
      return conCors(
        json({
          resource: `${origen}/mcp`,
          authorization_servers: [origen],
          scopes_supported: [SCOPE],
          bearer_methods_supported: ['header'],
          resource_name: 'Panel de Gravity Studios',
        })
      );
    if (p === '/.well-known/oauth-authorization-server')
      return conCors(
        json({
          issuer: origen,
          authorization_endpoint: `${origen}/oauth/authorize`,
          token_endpoint: `${origen}/oauth/token`,
          registration_endpoint: `${origen}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          scopes_supported: [SCOPE],
        })
      );
    if (p === '/oauth/register' && request.method === 'POST') return conCors(await registrar(request, env));
    if (p === '/oauth/authorize' && request.method === 'GET') return await autorizarPantalla(env, url.searchParams, null, origen);
    if (p === '/oauth/authorize' && request.method === 'POST') return await autorizar(request, env, origen);
    if (p === '/oauth/token' && request.method === 'POST') return conCors(await token(request, env));
    if (p === '/mcp' && request.method === 'POST') return conCors(await rpc(request, env, ctx, origen));
    if (p === '/mcp') return conCors(empty(405));
    return empty(404);
  } catch (e) {
    console.log('mcp', p, e?.stack || e);
    return conCors(json({ error: 'server_error' }, 500));
  }
}

/* --- OAuth ------------------------------------------------------------------------------- */

async function cuerpo(request) {
  const raw = (await request.text()).slice(0, 20000);
  if ((request.headers.get('Content-Type') || '').includes('application/json')) {
    try {
      return new Map(Object.entries(JSON.parse(raw) || {}));
    } catch {
      return new Map();
    }
  }
  return new Map(new URLSearchParams(raw));
}

async function registrar(request, env) {
  let body;
  try {
    body = JSON.parse((await request.text()).slice(0, 10000));
  } catch {
    return json({ error: 'invalid_client_metadata' }, 400);
  }
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5 || !uris.every((u) => REDIRECTS_OK.some((r) => r.test(u))))
    return json({ error: 'invalid_redirect_uri', error_description: 'Solo se aceptan los callbacks de Claude o localhost.' }, 400);
  const recientes = await env.DB.prepare("SELECT COUNT(*) AS n FROM mcp_cliente WHERE creado > datetime('now', '-1 hour')").first('n');
  if (recientes > 30) return json({ error: 'temporarily_unavailable' }, 429);
  const id = azar(18);
  const nombre = String(body.client_name || 'Cliente MCP').slice(0, 80);
  await env.DB.prepare('INSERT INTO mcp_cliente (client_id, nombre, redirect_uris) VALUES (?, ?, ?)')
    .bind(id, nombre, JSON.stringify(uris))
    .run();
  return json(
    {
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: nombre,
      redirect_uris: uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    201
  );
}

/** Valida los parámetros de /oauth/authorize. Devuelve { error } o { cliente, ... }. */
async function pedidoAutorizacion(env, q) {
  const clientId = q.get('client_id') || '';
  const redirect = q.get('redirect_uri') || '';
  const c = clientId ? await env.DB.prepare('SELECT nombre, redirect_uris FROM mcp_cliente WHERE client_id = ?').bind(clientId).first() : null;
  if (!c) return { error: 'El cliente no está registrado. Volvé a agregar el conector en Claude.' };
  if (!JSON.parse(c.redirect_uris).includes(redirect)) return { error: 'La dirección de regreso no coincide con la del cliente.' };
  if (q.get('response_type') !== 'code') return { error: 'Tipo de respuesta no soportado.', redirect };
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.get('code_challenge') || ''))
    return { error: 'Falta PKCE (S256).', redirect };
  return {
    cliente: c.nombre,
    clientId,
    redirect,
    challenge: q.get('code_challenge'),
    state: (q.get('state') || '').slice(0, 500),
  };
}

const CABECERAS_HTML = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
};

async function autorizarPantalla(env, q, error, origen, status = 200) {
  const r = await pedidoAutorizacion(env, q);
  const ocultos = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']
    .filter((k) => q.get(k) != null)
    .map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k))}">`)
    .join('');
  const destino = r.redirect ? new URL(r.redirect).host : '';
  const contenido = r.error
    ? `<p class="error">${esc(r.error)}</p>`
    : `<p>Vas a dejar que <b>${esc(r.cliente)}</b> (${esc(destino)}) lea todos los datos del panel y del CRM, solo lectura.</p>
       ${error ? `<p class="error">${esc(error)}</p>` : ''}
       <form method="post" action="/oauth/authorize">${ocultos}
         <label>Usuario<input type="text" name="usuario" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ej. tomas" autofocus></label>
         <label>Contraseña<input type="password" name="clave" autocomplete="current-password" required></label>
         <button type="submit">Permitir acceso</button>
       </form>
       <details${q.get('accion') === 'alta' ? ' open' : ''}><summary>¿Primera vez? Tengo una invitación</summary>
         <form method="post" action="/oauth/authorize">${ocultos}<input type="hidden" name="accion" value="alta">
           <label>Invitación<input type="text" name="invitacion" autocomplete="off" spellcheck="false" required></label>
           <label>Elegí una contraseña (mínimo 14 caracteres)<input type="password" name="clave" autocomplete="new-password" minlength="14" maxlength="120" required></label>
           <button type="submit">Crear usuario y conectar</button>
         </form>
       </details>
       <p class="nota">Son los mismos datos del panel web: ahí la clave se escribe como <b>usuario.contraseña</b>.</p>`;
  return new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conectar Claude · Gravity</title><meta name="robots" content="noindex">
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#f5f1e8;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(380px,90vw);padding:28px;border-radius:20px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1)}
h1{font-size:20px;margin:0 0 12px}p{margin:0 0 16px;color:#cfc9bd}label{display:block;font-size:14px;color:#cfc9bd}
input:not([type=hidden]){display:block;width:100%;box-sizing:border-box;margin:6px 0 16px;padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:#151517;color:#fff;font-size:16px}
button{width:100%;padding:12px;border:0;border-radius:12px;background:#f5d547;color:#111;font-weight:600;font-size:16px;cursor:pointer}
.error{color:#ff8a80}.nota{font-size:13px;margin:16px 0 0}details{margin-top:18px}summary{cursor:pointer;color:#f5d547;font-size:14px;margin-bottom:12px}
</style></head><body><main><h1>Conectar Claude al panel</h1>${contenido}</main></body></html>`,
    { status: r.error ? 400 : status, headers: CABECERAS_HTML }
  );
}

async function autorizar(request, env, origen) {
  const f = await cuerpo(request);
  const q = new URLSearchParams([...f].filter(([k]) => !['clave', 'usuario', 'invitacion'].includes(k)));
  const r = await pedidoAutorizacion(env, q);
  if (r.error) return autorizarPantalla(env, q, null, origen);
  const clave = String(f.get('clave') || '').trim();
  let usuario = null;
  if (f.get('accion') === 'alta') {
    // Alta con invitación de un solo uso (la misma de /api/agencia/alta) y queda conectado.
    const alta = await altaUsuario(env, { invitacion: f.get('invitacion'), clave });
    if (alta.error) {
      await new Promise((ok) => setTimeout(ok, 800));
      return autorizarPantalla(env, q, alta.error, origen, alta.status);
    }
    usuario = alta.nombre;
  } else {
    const nombre = String(f.get('usuario') || '').trim().toLowerCase();
    const probar = async (k) => (await accesoPanel(new Request(origen, { headers: { 'X-Admin-Key': k } }), env))?.usuario;
    usuario = (nombre && (await probar(`${nombre}.${clave}`))) || (await probar(clave));
  }
  if (!usuario) {
    await new Promise((ok) => setTimeout(ok, 800)); // frena los intentos seguidos
    return autorizarPantalla(env, q, 'Usuario o contraseña incorrectos.', origen, 401);
  }
  const codigo = azar();
  await env.DB.prepare(
    "INSERT INTO mcp_codigo (hash, client_id, usuario, redirect_uri, challenge, vence) VALUES (?, ?, ?, ?, ?, datetime('now', '+5 minutes'))"
  )
    .bind(await sha256(codigo), r.clientId, usuario, r.redirect, r.challenge)
    .run();
  const destino = new URL(r.redirect);
  destino.searchParams.set('code', codigo);
  if (r.state) destino.searchParams.set('state', r.state);
  destino.searchParams.set('iss', origen);
  return new Response(null, { status: 302, headers: { Location: destino.toString(), 'Cache-Control': 'no-store' } });
}

const errorOauth = (error, descripcion) => json({ error, error_description: descripcion }, 400);

async function emitir(env, usuario, clientId) {
  const acceso = azar();
  const refresh = azar();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO mcp_token (hash, tipo, usuario, client_id, vence) VALUES (?, 'acceso', ?, ?, datetime('now', '+${ACCESO_SEG} seconds'))`).bind(
      await sha256(acceso), usuario, clientId
    ),
    env.DB.prepare(`INSERT INTO mcp_token (hash, tipo, usuario, client_id, vence) VALUES (?, 'refresh', ?, ?, datetime('now', '+${REFRESH_DIAS} days'))`).bind(
      await sha256(refresh), usuario, clientId
    ),
  ]);
  return json({ access_token: acceso, token_type: 'Bearer', expires_in: ACCESO_SEG, refresh_token: refresh, scope: SCOPE });
}

async function token(request, env) {
  const f = await cuerpo(request);
  const grant = f.get('grant_type');
  const clientId = String(f.get('client_id') || '');
  if (grant === 'authorization_code') {
    const codigo = String(f.get('code') || '');
    const fila = await env.DB.prepare(
      "UPDATE mcp_codigo SET usado = datetime('now') WHERE hash = ? AND usado IS NULL AND vence > datetime('now') RETURNING client_id, usuario, redirect_uri, challenge"
    )
      .bind(await sha256(codigo))
      .first();
    if (!fila) return errorOauth('invalid_grant', 'El código no existe, ya se usó o venció.');
    if (fila.client_id !== clientId || fila.redirect_uri !== String(f.get('redirect_uri') || ''))
      return errorOauth('invalid_grant', 'El código es de otro cliente.');
    if ((await s256(String(f.get('code_verifier') || ''))) !== fila.challenge) return errorOauth('invalid_grant', 'PKCE no coincide.');
    if (!(await sigueActivo(env, fila.usuario))) return errorOauth('invalid_grant', 'El usuario ya no tiene acceso.');
    return emitir(env, fila.usuario, clientId);
  }
  if (grant === 'refresh_token') {
    const fila = await env.DB.prepare(
      "UPDATE mcp_token SET revocado = datetime('now') WHERE hash = ? AND tipo = 'refresh' AND revocado IS NULL AND vence > datetime('now') RETURNING usuario, client_id"
    )
      .bind(await sha256(String(f.get('refresh_token') || '')))
      .first();
    if (!fila || (clientId && fila.client_id !== clientId)) return errorOauth('invalid_grant', 'El refresh token no sirve.');
    if (!(await sigueActivo(env, fila.usuario))) return errorOauth('invalid_grant', 'El usuario ya no tiene acceso.');
    return emitir(env, fila.usuario, fila.client_id);
  }
  return errorOauth('unsupported_grant_type', 'Solo authorization_code y refresh_token.');
}

/** El usuario sigue existiendo: su secret ADMIN_KEY[_NOMBRE] o su fila en panel_usuarios. */
async function sigueActivo(env, usuario) {
  const secret = usuario === 'juan' ? env.ADMIN_KEY : env[`ADMIN_KEY_${usuario.toUpperCase()}`];
  if (typeof secret === 'string' && secret.length >= 12) return true;
  return !!(await env.DB.prepare('SELECT 1 AS ok FROM panel_usuarios WHERE nombre = ?').bind(usuario).first());
}

/** Limpieza diaria (cron): códigos y tokens vencidos, log de más de 180 días. */
export async function limpiarMcp(env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM mcp_codigo WHERE vence < datetime('now', '-1 day')"),
    env.DB.prepare("DELETE FROM mcp_token WHERE vence < datetime('now', '-1 day')"),
    env.DB.prepare("DELETE FROM mcp_log WHERE at < datetime('now', '-180 days')"),
  ]);
}

/* --- MCP --------------------------------------------------------------------------------- */

const INSTRUCCIONES = `Panel de métricas de Gravity Studios, agencia de marketing para clínicas estéticas. Clientes: gravity (la agencia), caro (Dra. Carolina Alonso, odontóloga, Bogotá) y guille (Dr. Guillermo Cienfuegos, cirujano plástico, Río Cuarto). "all" suma los tres.
Horarios: Argentina es UTC-3 y los días del panel se cortan en hora de Argentina. Las fechas se pasan como "AAAA-MM-DD" (día de Argentina, el "hasta" incluye ese día entero) o "AAAA-MM-DD HH:MM:SS" en UTC.
Frescura: los bots se sincronizan cada 10 minutos; Instagram, Notion (creativos y trials) y Meta Ads una vez por día a las 08:30 de Argentina, así que el día de hoy y el de ayer pueden estar incompletos.
Glosario: conversaciones = contactos nuevos del bot (WhatsApp o DM de Instagram) creados en el período, sin contar contactos previos. Calificados = llegaron a la fase de calificación del bot. Agendados = reservaron una cita en el período (bot o Calendly). Asistieron = citas marcadas "vino" en el CRM; si nadie la marcó, citas no canceladas y sin "no vino" cuyo horario ya pasó. Cierres = tratamientos cerrados cargados en el CRM (tratamiento, monto en la moneda de ventas del cliente y fecha); tasa de cierre = cerraron / (cerraron + no cerraron). Gasto en la moneda de la cuenta de anuncios del cliente (ver la herramienta clientes: config.moneda_ventas); el costo por cierre va en la moneda de los anuncios y el ROAS (ingresos / gasto) pasa el gasto a la moneda de ventas con el tipo de cambio del cliente (config.cambio_manual o la cotización del día en config.cambio; el campo cambio dice cuál se usó). CPR = costo por resultado, HR = hook rate (reproducciones de 3 s / impresiones), RR = reproducciones al 100 % / 3 s, hold = ThruPlays / 3 s, CTR = clics / impresiones. skip_rate = % que se va en los primeros 3 s de un reel; ret_pct = % del video que se ve en promedio (tiempo medio / duración).
Herramientas: para números usá resumen, bot, instagram y anuncios; para saber dónde se pierde la gente semana a semana (cuello de botella), embudo; para tablas filtradas por métrica, publicaciones e historias; para todo sobre un creativo (curva de retención, anuncios, crecimiento de vistas, embudo hasta cierres), ficha; para personas, crm, persona y sugerencias; para cualquier otro dato o cruce, esquema y después sql (SELECT sobre toda la base). Todo es de solo lectura.
Los datos de pacientes y leads (nombres, teléfonos, emails) son confidenciales: usalos para el análisis que te pidan y no los copies afuera sin que te lo pidan.`;

const CLIENTE = {
  type: 'string',
  description: 'Slug del cliente: all (los tres), gravity, caro o guille. Por defecto all.',
  default: 'all',
};
const RANGO = {
  desde: { type: 'string', description: 'Inicio: "AAAA-MM-DD" (día de Argentina) o "AAAA-MM-DD HH:MM:SS" en UTC. Por defecto, hace 7 días.' },
  hasta: { type: 'string', description: 'Fin: "AAAA-MM-DD" (incluye ese día entero, hora de Argentina) o "AAAA-MM-DD HH:MM:SS" en UTC. Por defecto, ahora.' },
};
const SOLO_LECTURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const HERRAMIENTAS = [
  {
    name: 'clientes',
    title: 'Clientes e ingestas',
    description:
      'Lista los clientes (slug, nombre, zona horaria, moneda, qué canales tiene) y cuándo llegó por última vez cada ingesta de datos (bot:* cada 10 min, social:* diaria). Usala primero si no sabés qué slugs existen o para chequear si los datos están al día.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Clientes e ingestas', ...SOLO_LECTURA },
  },
  {
    name: 'resumen',
    title: 'Resumen del período',
    description:
      'Números del período y del período anterior del mismo largo (para comparar): conversaciones, calificados, instagram (conversaciones por DM), agendados, asistieron, gasto, costo_agendado, seguidores (netos), alcance y vistas de Instagram. Trae también la serie diaria (por día de Argentina) y "atención" (leads calientes esperando respuesta del equipo hace más de 2 h, citas de las próximas 48 h sin confirmar, leads listos para agendar e ingestas caídas). Con cliente=all suma todo y además da cada cliente por separado con su mejor creativo de la última semana.',
    inputSchema: { type: 'object', properties: { cliente: CLIENTE, ...RANGO }, additionalProperties: false },
    annotations: { title: 'Resumen del período', ...SOLO_LECTURA },
  },
  {
    name: 'bot',
    title: 'Bot de WhatsApp e Instagram',
    description:
      'Embudo del bot para los contactos creados en el período: cantidad y agendados por fase (número de fase del guion de cada bot; las fases altas están más cerca de agendar), por canal (wa/ig), por modo (bot, humano = lo atiende el equipo, cerrado), origen (palabra o fuente con la que escribió, ej. "yo", "info", anuncio), etiquetas más usadas, servicios consultados, anuncios de Meta que trajeron conversaciones (con calificados y agendados), citas (total, confirmadas, no_vino, canceladas, realizadas, pagadas, pago_pendiente) y la mediana de minutos que tarda el equipo en responder cuando el bot le pasa la charla.',
    inputSchema: { type: 'object', properties: { cliente: CLIENTE, ...RANGO }, additionalProperties: false },
    annotations: { title: 'Bot', ...SOLO_LECTURA },
  },
  {
    name: 'instagram',
    title: 'Instagram y otras redes',
    description:
      'Instagram orgánico: métricas por día y cuenta (seguidores, alcance, vistas, interacciones, visitas al perfil, clics a la web, seguidores nuevos), seguidores actuales por cuenta, publicaciones de IG/TikTok/YouTube del período (hasta 120, las más recientes; vistas, vistas a los 7 días, alcance, likes, comentarios, compartidos, guardados, tiempo medio de reproducción y si es un trial de un creativo), trials de los creativos de Notion publicados desde el inicio (vistas, ganadora, patrón) y "comentarios": qué palabras comentadas y qué publicaciones terminan en agendas (personas que comentaron, respondieron el DM del bot, calificaron y agendaron). Los datos de IG llegan una vez por día.',
    inputSchema: { type: 'object', properties: { cliente: CLIENTE, ...RANGO }, additionalProperties: false },
    annotations: { title: 'Instagram', ...SOLO_LECTURA },
  },
  {
    name: 'anuncios',
    title: 'Anuncios por creativo (semana)',
    description:
      'Meta Ads de una semana lunes a domingo, agrupado por creativo de Notion: gasto, impresiones, resultados, CPR, HR, RR, CTR, más conversaciones, calificados y agendados que trajo cada anuncio en el bot y el costo por agendado y por conversación; cada fila trae sus anuncios y la comparación con la semana anterior. Sin "semana" usa la última semana completa. Caro solo tiene la parte del bot (sin gasto).',
    inputSchema: {
      type: 'object',
      properties: { cliente: CLIENTE, semana: { type: 'string', description: 'Lunes de la semana, "AAAA-MM-DD". Por defecto, la última semana completa.' } },
      additionalProperties: false,
    },
    annotations: { title: 'Anuncios', ...SOLO_LECTURA },
  },
  {
    name: 'embudo',
    title: 'Embudo semanal y cuello de botella',
    description:
      'Embudos de adquisición por cohorte semanal (la gente que entró esa semana, lunes a domingo en hora de Argentina, y hasta dónde llegó aunque haya sido después), con la semana pedida y las 4 anteriores. Gravity tiene cuatro: A quiz (/plan), B landing (/), C recurso (link de Cleo) y D Cleo (todas las charlas); Caro y Guille, anuncios → WhatsApp (impresiones, conversaciones iniciadas de Meta, escribieron, fases, agendaron, confirmaron, vinieron, cerraron). Cada paso trae n, tasa contra el paso anterior, base (tasa ponderada de las 4 semanas anteriores), desvío y perdidos_de_mas ((base − tasa) × los que llegaron al paso anterior). cuello = el paso con más perdidos_de_mas (si el paso anterior tiene al menos 8 personas); estructural = la tasa más baja de la cadena. Cortes: total, frio, retargeting (conjunto o campaña con "RT" en el nombre) y organico (sin anuncio). Vinieron y cerraron no se comparan hasta que la semana tiene 14 días. Pasos con "desde" se miden desde esa fecha. Extras: mediana de respuesta del equipo, seguimiento automático (recibieron / respondieron), no vinieron y reprogramaron, ingresos; tablas: pérdida clic → llegada por anuncio y, en Gravity, carteles del recurso (vistos, cerrados y cómo, clics, escribieron). Con cliente=all devuelve solo el cuello de cada cliente.',
    inputSchema: {
      type: 'object',
      properties: { cliente: CLIENTE, semana: { type: 'string', description: 'Lunes de la semana, "AAAA-MM-DD". Por defecto, la última semana completa.' } },
      additionalProperties: false,
    },
    annotations: { title: 'Embudo', ...SOLO_LECTURA },
  },
  {
    name: 'crm',
    title: 'CRM: lista de personas',
    description:
      'Personas del CRM unificado (una persona = un perfil con todos sus canales), de a 100, ordenadas por última actividad: id, cliente, nombre, estado, temperatura (caliente/tibio/frio), nota, identidades (bot:<contacto>, tel:, igu:<usuario IG>, email:, cw:, web:, cita:), anuncio que la trajo (anuncio, anuncio_id de Meta y anuncio_origen: bot = Click to WhatsApp, web = primer clic pago a la web; "Meta (sin parámetros)" si llegó de Meta sin UTM) y fase máxima del bot. Trae también el total, el conteo por estado y cuántos posibles duplicados hay. Estados: nuevo, conversando, calificado, listo (listo para agendar), agendado, cita_realizada, no_vino, cancelo, cliente, cerrado.',
    inputSchema: {
      type: 'object',
      properties: {
        cliente: CLIENTE,
        q: { type: 'string', description: 'Busca por nombre, teléfono, email o usuario de Instagram.' },
        estado: { type: 'string', description: 'Filtra por estado (ver la lista de estados).' },
        canal: { type: 'string', enum: ['wa', 'ig', 'web'], description: 'Solo personas con ese canal.' },
        temp: { type: 'string', enum: ['caliente', 'tibio', 'frio'], description: 'Filtra por temperatura.' },
        resultado: { type: 'string', enum: ['cerro', 'no_cerro', 'en_proceso', 'sin'], description: 'Resultado comercial cargado (sin = ninguno).' },
        asistencia: { type: 'string', enum: ['vino', 'no_vino', 'sin_marcar'], description: 'Asistencia a la cita marcada en el CRM (sin_marcar = citas pasadas sin marcar).' },
        orden: { type: 'string', enum: ['actividad', 'creado', 'monto', 'cita'], description: 'Orden de la lista. Por defecto, última actividad.' },
        offset: { type: 'integer', minimum: 0, description: 'Para paginar de a 100.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'CRM', ...SOLO_LECTURA },
  },
  {
    name: 'persona',
    title: 'CRM: ficha de una persona',
    description:
      'Ficha completa de una persona del CRM por id (sale de la herramienta crm): identidades unidas, anuncio que la trajo (nombre, campaña, conjunto, página de entrada y fecha del clic), contactos del bot (fase, modo, etiquetas, anuncio, cita), estado, nota y la línea de tiempo unificada (web, bot, Calendly, citas). No incluye el texto de las charlas.',
    inputSchema: { type: 'object', properties: { id: { type: 'integer', description: 'id de la persona.' } }, required: ['id'], additionalProperties: false },
    annotations: { title: 'Persona', ...SOLO_LECTURA },
  },
  {
    name: 'sugerencias',
    title: 'CRM: posibles duplicados',
    description: 'Pares de personas que la IA cree que pueden ser la misma (por ejemplo un perfil de Instagram y uno de WhatsApp), con puntaje y razón, pendientes de confirmar en el panel.',
    inputSchema: { type: 'object', properties: { cliente: CLIENTE }, additionalProperties: false },
    annotations: { title: 'Sugerencias', ...SOLO_LECTURA },
  },
  {
    name: 'publicaciones',
    title: 'Publicaciones filtradas por métrica',
    description:
      'Tabla de publicaciones (Instagram, TikTok, YouTube) con filtros por cualquier métrica, orden y paginado. Métricas: vistas, alcance, likes, comentarios, compartidos, guardados, interacciones, follows, visitas_perfil, ret_s (segundos medios vistos), ret_pct (% del video visto), skip_rate (% que se va en los primeros 3 s), duracion_s, completitud, vistas_1d/3d/7d/30d (vistas a esa edad), tasa_interaccion/guardado/compartido/comentario (% sobre alcance), comentarios_bot (comentarios que respondió el bot), anuncios (cuántos anuncios la usan), edad_d. Trae total y un resumen del conjunto filtrado. Para ver una a fondo, usá ficha con tipo=publicacion e id.',
    inputSchema: {
      type: 'object',
      properties: {
        cliente: CLIENTE,
        ...RANGO,
        cuenta: { type: 'string', description: 'Cuenta (slug), ej. gravity, gravity_clinicas, caro.' },
        plataforma: { type: 'string', enum: ['instagram', 'tiktok', 'youtube'] },
        tipo: { type: 'string', enum: ['reel', 'carrusel', 'foto', 'feed', 'video'] },
        q: { type: 'string', description: 'Busca en el texto de la publicación.' },
        filtros: {
          type: 'object',
          description: 'Rangos por métrica: {"min_comentarios": 20, "max_skip_rate": 40}.',
          additionalProperties: { type: 'number' },
        },
        orden: { type: 'string', description: 'campo:asc|desc, ej. "vistas:desc" o "skip_rate:asc". Por defecto fecha:desc.' },
        limite: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Publicaciones', ...SOLO_LECTURA },
  },
  {
    name: 'historias',
    title: 'Historias de Instagram',
    description:
      'Historias (se miden cada 4 horas mientras viven): vistas, alcance, respuestas, compartidos, follows, visitas_perfil, taps_adelante, taps_atras, salidas, siguiente (pasó a la cuenta siguiente) y las tasas tasa_salida/adelante/atras (% sobre vistas). Con filtros min_/max_, orden y resumen por día.',
    inputSchema: {
      type: 'object',
      properties: {
        cliente: CLIENTE,
        ...RANGO,
        filtros: { type: 'object', additionalProperties: { type: 'number' }, description: 'Rangos por métrica, ej. {"min_vistas": 100}.' },
        orden: { type: 'string', description: 'campo:asc|desc. Por defecto fecha:desc.' },
        limite: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Historias', ...SOLO_LECTURA },
  },
  {
    name: 'audiencia',
    title: 'Audiencia de Instagram',
    description: 'Alcance y vistas por día separados en seguidores y no seguidores, y la última foto de la demografía de seguidores (edad, género, ciudad, país) de cada cuenta.',
    inputSchema: { type: 'object', properties: { cliente: CLIENTE, ...RANGO }, additionalProperties: false },
    annotations: { title: 'Audiencia', ...SOLO_LECTURA },
  },
  {
    name: 'ficha',
    title: 'Ficha de un creativo',
    description:
      'Todo de un creativo: tipo=publicacion (id = media id de Instagram), anuncio (ad_id de Meta) o creativo (id de Notion). Junta las publicaciones y los anuncios del mismo creativo y devuelve: métricas de cada publicación y su comparación con la mediana de la cuenta (90 días, mismo tipo), crecimiento de vistas por medición (publicacion_dia), los anuncios que la usan con gasto, CPR, hook, hold, CTR, CPM y rankings de calidad, la curva de retención del anuncio (curva.puntos: % de los que empezaron que siguen mirando en cada segundo de curva.tramos), p25 a p100, palabras comentadas, trials del creativo, las personas que llegaron por él y el embudo completo hasta asistieron, cierres, ingresos y ROAS.',
    inputSchema: {
      type: 'object',
      properties: {
        tipo: { type: 'string', enum: ['publicacion', 'anuncio', 'creativo'] },
        id: { type: 'string', description: 'id de la publicación, del anuncio o del creativo.' },
      },
      required: ['tipo', 'id'],
      additionalProperties: false,
    },
    annotations: { title: 'Ficha', ...SOLO_LECTURA },
  },
  {
    name: 'esquema',
    title: 'Esquema de la base',
    description:
      'Todas las tablas de la base (D1/SQLite) con su CREATE TABLE y una guía de qué guarda cada una. Usala antes de escribir una consulta con la herramienta sql.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Esquema', ...SOLO_LECTURA },
  },
  {
    name: 'sql',
    title: 'Consulta SQL (solo lectura)',
    description:
      `Corre una consulta SELECT (o WITH … SELECT) de SQLite sobre toda la base y devuelve las filas (máximo 2000; si se corta, paginá con LIMIT/OFFSET o agregá con GROUP BY). Sirve para cualquier dato o cruce que no esté en las otras herramientas. Las fechas están en UTC como texto "AAAA-MM-DD HH:MM:SS" (para días de Argentina: date(col, '-3 hours')); ig_dia.fecha y ads_dia.fecha ya son días de Argentina. Una sola consulta, sin ";". No se pueden leer las tablas de claves y tokens.`,
    inputSchema: {
      type: 'object',
      properties: { consulta: { type: 'string', description: 'La consulta SELECT.' } },
      required: ['consulta'],
      additionalProperties: false,
    },
    annotations: { title: 'SQL', ...SOLO_LECTURA },
  },
];

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const FECHA = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** Día de Argentina → UTC: empieza a las 03:00 UTC; "hasta" incluye el día entero. */
function fechaUtc(v, esFin) {
  v = String(v || '').trim();
  if (FECHA.test(v)) return v;
  if (!DIA.test(v)) return null;
  const d = new Date(v + 'T03:00:00Z');
  if (esFin) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

/* --- SQL de solo lectura ------------------------------------------------------------------ */

// Tablas con claves, hashes y tokens: nunca se leen desde el conector.
const PRIVADAS = ['panel_usuarios', 'panel_invitaciones', 'mcp_token', 'mcp_codigo', 'mcp_cliente', '_cf_kv', '_cf_metadata', 'd1_migrations'];
// Además, la consulta va envuelta en "SELECT * FROM (...)": SQLite no acepta ahí nada que escriba.
const PROHIBIDAS = /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|load_extension)\b/i;
const MAX_FILAS = 2000;
const MAX_BYTES = 400000;

/** Valida que sea una sola consulta SELECT/WITH y que no toque tablas privadas. */
function consultaSegura(sql) {
  const s = String(sql || '').trim().replace(/;\s*$/, '');
  if (!s || s.length > 8000) throw new Error('La consulta está vacía o es demasiado larga.');
  // Sin literales ni comentarios, para revisar solo el código SQL.
  const codigo = s.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (!/^\s*(select|with)\b/i.test(codigo)) throw new Error('Solo se permiten consultas SELECT (o WITH … SELECT).');
  if (codigo.includes(';')) throw new Error('Una sola consulta por vez, sin ";".');
  if (PROHIBIDAS.test(codigo)) throw new Error('La consulta tiene una palabra no permitida: solo lectura.');
  const quitarComillas = codigo.replace(/["`\[\]]/g, ' ').toLowerCase();
  const privada = PRIVADAS.find((t) => new RegExp(`\\b${t}\\b`).test(quitarComillas));
  if (privada) throw new Error(`La tabla ${privada} es privada (claves y tokens).`);
  return s;
}

async function sql(env, consulta) {
  const s = consultaSegura(consulta);
  const filas = (await env.DB.prepare(`SELECT * FROM (${s}) LIMIT ${MAX_FILAS + 1}`).all()).results;
  const cortada = filas.length > MAX_FILAS;
  let salida = { filas: filas.slice(0, MAX_FILAS), cantidad: Math.min(filas.length, MAX_FILAS), cortada };
  let texto = JSON.stringify(salida);
  if (texto.length > MAX_BYTES) {
    // Se recorta por tamaño: mejor pedir menos columnas o agregar en SQL.
    let n = salida.filas.length;
    while (n > 1 && JSON.stringify(salida.filas.slice(0, n)).length > MAX_BYTES) n = Math.floor(n * 0.7);
    salida = { filas: salida.filas.slice(0, n), cantidad: n, cortada: true, aviso: 'Respuesta recortada por tamaño: pedí menos columnas, agregá con GROUP BY o paginá con LIMIT/OFFSET.' };
  }
  return salida;
}

async function esquema(env) {
  const tablas = (
    await env.DB.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  ).results.filter((t) => !PRIVADAS.includes(t.name.toLowerCase()));
  return { tablas: tablas.map((t) => ({ nombre: t.name, sql: t.sql })), guia: GUIA_TABLAS };
}

const GUIA_TABLAS = {
  clientes: 'Clientes de la agencia (slug, moneda, canales, config del bot).',
  bot_contacto: 'Un contacto por cliente y por charla del bot (WhatsApp o "ig:<id>"): nombre, usuario_ig, origen (palabra con la que escribió), fase, modo, etiquetas JSON, anuncio_id, agendada_at, cita_*, servicio, fechas. Sin el texto de la charla.',
  bot_cita: 'Citas (bot, Calendly o creadas desde el panel): estado, inicio, no_show, pago_estado y asistencia marcada en el CRM (asistio | no_vino, gana sobre no_show).',
  crm_cierre: 'Resultado comercial de cada persona cargado en el CRM: cerro (tratamiento, monto, moneda, fecha), no_cerro (motivo) o en_proceso. Una persona puede tener varios.',
  publicacion_dia: 'Una foto por publicación y por día de medición (vistas, alcance, likes…, edad_h): curva de crecimiento de vistas.',
  historias: 'Historias de Instagram con navegación (taps adelante/atrás, salidas, siguiente).',
  ig_demografia: 'Demografía de seguidores por cuenta (dimension: age, gender, city, country), una foto por semana.',
  ads_curva: 'Curva de retención de toda la vida de cada anuncio (video_play_curve_actions de Meta, JSON) y p25 a p100.',
  ads_anuncio: 'Datos de cada anuncio y su creativo: video_id, duración, ig_media_id (el reel de Instagram que usa), texto.',
  ads_desglose: 'Gasto y resultados de una semana por edad/género y por ubicación (Feed, Reels, Historias…).',
  bot_evento: 'Eventos del bot por contacto: cambios de fase, etiquetas, pase al equipo ("pase"), mensajes del equipo ("humano").',
  bot_anuncio: 'Anuncios de Meta vistos por el bot (anuncio_id → nombre).',
  bot_comentario: 'Comentarios de Instagram que el bot respondió con un DM: publicación, usuario, palabra, igsid.',
  crm_persona: 'Personas del CRM unificado: estado (o estado_manual), temperatura, nota, última actividad. unida_a no nulo = duplicado unido a otra.',
  crm_identidad: 'Identidades de cada persona: bot (contacto del bot), tel, igu (usuario de IG), email, cw (Chatwoot), web (visitante), cita.',
  crm_sugerencia: 'Posibles duplicados que propuso la IA.',
  ig_dia: 'Instagram por cuenta y día (fecha de Argentina).',
  publicaciones: 'Publicaciones de IG, TikTok y YouTube con sus métricas.',
  creativos: 'Creativos de Notion (Planificador).',
  trials: 'Trials de Notion (variantes de un creativo) con vistas y ganadora.',
  ads_dia: 'Meta Ads por anuncio y día: gasto, impresiones, alcance, frecuencia, cpm, cpc, ctr, resultados, plays3s, p25 a p100, thruplays, tiempo medio, rankings, acciones (JSON) y moneda.',
  ads_creativo: 'Enlace manual anuncio → creativo.',
  personas: 'Visitantes de la web identificados (quiz, recurso, Calendly).',
  visitantes: 'Visitantes de la web (anónimos o identificados), con UTM y dispositivo.',
  sesiones: 'Sesiones de la web.',
  eventos_web: 'Eventos de la web (páginas, video, quiz, Calendly).',
  usuarios: 'Médicos que usaron el recurso de /recurso.',
  generaciones: 'Textos generados por el recurso y su costo.',
  eventos: 'Eventos del recurso.',
  ingestas: 'Última llegada de cada ingesta de datos.',
  mcp_log: 'Registro de las consultas hechas por este conector.',
};

/** Herramientas que no se pueden limitar a un cliente: solo el equipo. */
const SOLO_EQUIPO = ['sql', 'esquema'];

async function llamar(env, nombre, args, quien = {}) {
  if (!HERRAMIENTAS.some((h) => h.name === nombre)) throw new Error(`No existe la herramienta ${nombre}.`);
  if (quien.cliente && SOLO_EQUIPO.includes(nombre)) throw new Error('Esta herramienta es solo para el equipo de Gravity.');
  if (nombre === 'sql') return sql(env, args.consulta);
  if (nombre === 'esquema') return esquema(env);
  const p = new URLSearchParams();
  for (const k of ['q', 'estado', 'canal', 'temp', 'resultado', 'asistencia', 'orden', 'cuenta', 'plataforma', 'tipo'])
    if (args[k] != null && args[k] !== '') p.set(k, String(args[k]));
  if (args.offset != null) p.set('offset', String(Math.max(0, Number(args.offset) || 0)));
  if (args.limite != null) p.set('limite', String(Math.max(1, Number(args.limite) || 50)));
  if (args.id != null) p.set('id', nombre === 'ficha' ? String(args.id) : String(Number(args.id) || 0));
  if (nombre === 'ficha') p.set('tipo', String(args.tipo || ''));
  for (const [k, v] of Object.entries(args.filtros && typeof args.filtros === 'object' ? args.filtros : {}))
    if (/^(min|max)_[a-z0-9_]{1,30}$/.test(k) && Number.isFinite(Number(v))) p.set(k, String(Number(v)));
  if (args.cliente) p.set('cliente', String(args.cliente).toLowerCase());
  for (const [k, fin] of [['desde', false], ['hasta', true]]) {
    if (args[k] == null || args[k] === '') continue;
    const f = fechaUtc(args[k], fin);
    if (!f) throw new Error(`"${k}" tiene que ser AAAA-MM-DD o AAAA-MM-DD HH:MM:SS.`);
    p.set(k, f);
  }
  if (args.semana) {
    if (!DIA.test(String(args.semana)) || new Date(args.semana + 'T00:00:00Z').getUTCDay() !== 1)
      throw new Error('"semana" tiene que ser un lunes, AAAA-MM-DD.');
    p.set('semana', String(args.semana));
  }
  const r = await lectura(env.DB, nombre, p, { forzado: quien.cliente || null });
  if (nombre === 'instagram') return instagramCorto(r, p);
  if (nombre === 'anuncios') delete r.creativos; // la lista de títulos de Notion es para el selector del panel
  return r;
}

/** La respuesta del panel pesa cientos de KB con todos los clientes: solo lo del período y los campos útiles. */
function instagramCorto(r, p) {
  const hasta = p.get('hasta') || '9999';
  const desde = p.get('desde') || new Date(Date.now() - 7 * 864e5).toISOString().replace('T', ' ').slice(0, 19);
  const enRango = (f) => f && f >= desde && f < hasta;
  const publicaciones = r.publicaciones
    .filter((x) => enRango(x.fecha))
    .slice(0, 120)
    .map((x) => ({
      cliente: x.cliente, cuenta: x.cuenta, plataforma: x.plataforma, tipo: x.tipo, fecha: x.fecha, link: x.link,
      texto: (x.texto || '').slice(0, 70), vistas: x.vistas, vistas_7d: x.vistas_7d, alcance: x.alcance, likes: x.likes,
      comentarios: x.comentarios, compartidos: x.compartidos, guardados: x.guardados,
      seg_medios_vistos: x.ret_ms != null ? Math.round(x.ret_ms / 100) / 10 : null, completitud: x.completitud,
      trial: x.trial_titulo || null,
    }));
  const trials = r.trials
    .filter((t) => t.publicado && t.publicado >= desde.slice(0, 10))
    .slice(0, 120)
    .map((t) => ({ cliente: t.cliente, creativo: t.creativo, titulo: t.titulo, vistas: t.vistas, ganadora: !!t.ganadora, patron: t.patron, publicado: t.publicado }));
  return { dias: r.dias, cuentas: r.cuentas, publicaciones, trials, comentarios: r.comentarios };
}

async function usuarioDelToken(request, env) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('Authorization') || '');
  if (!m) return null;
  const fila = await env.DB.prepare(
    "SELECT usuario, hash FROM mcp_token WHERE hash = ? AND tipo = 'acceso' AND revocado IS NULL AND vence > datetime('now')"
  )
    .bind(await sha256(m[1]))
    .first();
  if (!fila || !(await sigueActivo(env, fila.usuario))) return null;
  // Usuario de un cliente: solo ve ese cliente y no tiene sql.
  return { ...fila, cliente: await clienteDeUsuario(env, fila.usuario) };
}

const respuesta = (id, result) => ({ jsonrpc: '2.0', id, result });
const fallo = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function rpc(request, env, ctx, origen) {
  const quien = await usuarioDelToken(request, env);
  if (!quien)
    return new Response(JSON.stringify({ error: 'invalid_token' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer resource_metadata="${origen}/.well-known/oauth-protected-resource", scope="${SCOPE}"`,
      },
    });
  const raw = await request.text();
  if (raw.length > 100000) return json(fallo(null, -32600, 'Pedido demasiado grande.'), 413);
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return json(fallo(null, -32700, 'JSON inválido.'), 400);
  }
  const lote = Array.isArray(msg);
  const salidas = [];
  for (const m of lote ? msg : [msg]) {
    const r = await atender(m, env, ctx, quien);
    if (r) salidas.push(r);
  }
  if (!salidas.length) return empty(202);
  return json(lote ? salidas : salidas[0]);
}

async function atender(m, env, ctx, quien) {
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return m?.id != null ? fallo(m.id, -32600, 'Pedido inválido.') : null;
  const esNotificacion = m.id === undefined;
  if (esNotificacion) return null;
  const { id, method, params } = m;
  if (method === 'initialize') {
    const pedido = params?.protocolVersion;
    return respuesta(id, {
      protocolVersion: PROTOCOLOS.includes(pedido) ? pedido : PROTOCOLOS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'gravity-panel', title: 'Panel de Gravity Studios', version: '1.0.0' },
      instructions: INSTRUCCIONES,
    });
  }
  if (method === 'ping') return respuesta(id, {});
  if (method === 'tools/list') return respuesta(id, { tools: quien.cliente ? HERRAMIENTAS.filter((h) => !SOLO_EQUIPO.includes(h.name)) : HERRAMIENTAS });
  if (method === 'tools/call') {
    const nombre = String(params?.name || '');
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const t0 = Date.now();
    let ok = 1;
    let resultado;
    try {
      const datos = await llamar(env, nombre, args, quien);
      resultado = { content: [{ type: 'text', text: JSON.stringify(datos) }] };
    } catch (e) {
      ok = 0;
      console.log('mcp tool', nombre, e?.stack || e);
      resultado = { content: [{ type: 'text', text: `Error: ${e?.message || 'no se pudieron leer los datos.'}` }], isError: true };
    }
    ctx.waitUntil(
      env.DB.batch([
        env.DB.prepare('INSERT INTO mcp_log (usuario, herramienta, args, ms, ok) VALUES (?, ?, ?, ?, ?)').bind(
          quien.usuario, nombre.slice(0, 40), JSON.stringify(args).slice(0, 500), Date.now() - t0, ok
        ),
        env.DB.prepare("UPDATE mcp_token SET ultimo_uso = datetime('now') WHERE hash = ?").bind(quien.hash),
      ]).catch((e) => console.log('mcp log', e))
    );
    return respuesta(id, resultado);
  }
  if (method === 'resources/list') return respuesta(id, { resources: [] });
  if (method === 'prompts/list') return respuesta(id, { prompts: [] });
  return fallo(id, -32601, `Método no soportado: ${method}`);
}
