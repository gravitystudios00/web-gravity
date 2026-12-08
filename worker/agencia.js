/**
 * API del super panel (/admin/). Pide X-Admin-Key = ADMIN_KEY.
 * Devuelve números ya calculados, listos para dibujar.
 *
 *   GET  /api/agencia/clientes      clientes y estado de las ingestas
 *   GET  /api/agencia/resumen       cliente=all|slug: tarjetas, series, embudo corto, atención
 *   GET  /api/agencia/bot           embudo por fase, dónde se quedan, canales, etiquetas, citas, anuncios
 *   GET  /api/agencia/instagram     cuentas, publicaciones, trials por creativo, TikTok/YouTube
 *   GET  /api/agencia/anuncios      semana=AAAA-MM-DD (lunes): una fila por creativo + bot
 *   GET  /api/agencia/embudo        semana=AAAA-MM-DD (lunes): embudos por cohorte semanal y cuello de botella
 *   GET  /api/agencia/crm           lista de personas (q, estado, canal, temp, offset)
 *   GET  /api/agencia/persona       id=: identidades, estado, línea de tiempo
 *   GET  /api/agencia/sugerencias   posibles duplicados pendientes
 *   GET  /api/agencia/publicaciones tabla con filtros min_/max_ por métrica, orden=campo:dir, offset
 *   GET  /api/agencia/historias     historias de Instagram (taps, salidas)
 *   GET  /api/agencia/audiencia     seguidores vs. no seguidores y demografía
 *   GET  /api/agencia/ficha         tipo=publicacion|anuncio|creativo&id=: todo del creativo, curva y embudo
 *   GET  /api/agencia/yo            usuario y cliente de la clave
 *   POST /api/agencia/unir | separar | rechazar | estado | creativo | reconstruir
 *   POST /api/agencia/asistencia    { cita_id, cliente, valor: asistio|no_vino|null }
 *   POST /api/agencia/cierre        { persona_id, id?, resultado, tratamiento, monto, fecha, motivo, nota, borrar? }
 *   POST /api/agencia/tratamientos  { cliente, lista }
 *
 * Usuarios de un cliente (panel_usuarios.cliente): todo se fuerza a su cliente; no ven la vista
 * Agencia ni otros clientes, no pueden reconstruir ni enlazar creativos.
 *
 * desde/hasta: "YYYY-MM-DD HH:MM:SS" en UTC (el panel convierte desde la hora de Argentina).
 */
import { empty, json, readJson } from './util.js';
import { accesoPanel, altaUsuario } from './recurso/admin.js';
import { ESTADOS, datosPersona, recalcularPersonas, separar, unir, sembrarWeb } from './crm.js';
import { claveCreativo } from './ingesta.js';
import { embudoSemanal } from './agencia-embudo.js';
import { AGENDADOS, CALIFICADOS, FASE_CALIFICADA, NO_VINO, VINO, audiencia, ficha, historias, infoCambio, publicaciones, tasaCambio } from './agencia-tablas.js';

const FECHA_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
const AR = "'-3 hours'"; // los días del panel se cortan en hora de Argentina
const utc = (d) => d.toISOString().replace('T', ' ').slice(0, 19);

function rango(url) {
  const p = url.searchParams;
  const hasta = FECHA_RE.test(p.get('hasta') || '') ? p.get('hasta') : utc(new Date());
  const desde = FECHA_RE.test(p.get('desde') || '') ? p.get('desde') : utc(new Date(Date.now() - 7 * 864e5));
  const largo = new Date(hasta.replace(' ', 'T') + 'Z') - new Date(desde.replace(' ', 'T') + 'Z');
  const antes = utc(new Date(new Date(desde.replace(' ', 'T') + 'Z').getTime() - largo));
  return { desde, hasta, antes };
}

/** Condición "cliente = ?" o todos los clientes. */
const porCliente = (cliente, col = 'cliente') =>
  cliente && cliente !== 'all' ? { sql: ` AND ${col} = ?`, args: [cliente] } : { sql: '', args: [] };

/**
 * Citas: la tabla bot_cita más las citas que solo están en la ficha del contacto
 * (bot_contacto.cita_*). Los bots empezaron a llenar bot_cita a fines de noviembre de 2026;
 * las anteriores quedaron solo en la ficha.
 */
const CITAS = `(SELECT cliente, contacto, origen, estado, inicio, creado, no_show, pago_estado, asistencia FROM bot_cita
  UNION ALL
  SELECT b.cliente, b.contacto, 'bot', b.cita_estado, b.cita_inicio, b.agendada_at, 0, NULL, NULL FROM bot_contacto b
  WHERE b.agendada_at IS NOT NULL AND b.cita_inicio IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM bot_cita k WHERE k.cliente = b.cliente AND k.contacto = b.contacto))`;
const todas = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const una = (db, sql, ...args) => db.prepare(sql).bind(...args).first();

export async function agencia(request, env, ctx, url) {
  if (!env.DB) return json({ error: 'Sin base.' }, 500);
  // Alta con invitación de un solo uso: no pide clave de admin.
  if (url.pathname === '/api/agencia/alta') {
    if (request.method !== 'POST') return empty(405);
    const r = await altaUsuario(env, await readJson(request).catch(() => null));
    return json(r.error ? { error: r.error } : { ok: true, nombre: r.nombre }, r.status);
  }
  const acceso = await accesoPanel(request, env);
  if (!acceso) return json({ error: 'Clave incorrecta.' }, 401);
  const db = env.DB;
  const ruta = url.pathname.slice('/api/agencia/'.length);
  const p = url.searchParams;
  // Un usuario de cliente solo ve su cliente, pida lo que pida.
  const cliente = acceso.cliente || (/^[a-z0-9_]{1,30}$/.test(p.get('cliente') || '') ? p.get('cliente') : 'all');

  try {
    if (request.method === 'POST') return await acciones(ruta, request, env, ctx, acceso);
    if (request.method !== 'GET') return empty(405);
    if (ruta === 'yo') return json(acceso);
    if (ruta === 'clientes') return json(await clientes(db, acceso.cliente));
    if (ruta === 'resumen') return json(await resumen(db, cliente, rango(url)));
    if (ruta === 'bot') return json(await bot(db, cliente, rango(url)));
    if (ruta === 'instagram') return json(await instagram(db, cliente, rango(url)));
    if (ruta === 'anuncios') return json(await anuncios(db, cliente, p.get('semana')));
    if (ruta === 'embudo') return json(await embudoSemanal(db, cliente, p.get('semana')));
    if (ruta === 'crm') return json(await crm(db, cliente, p));
    if (ruta === 'persona') return json(await persona(db, Number(p.get('id')), cliente));
    if (ruta === 'sugerencias') return json(await sugerencias(db, cliente));
    if (ruta === 'publicaciones') return json(await publicaciones(db, cliente, p));
    if (ruta === 'historias') return json(await historias(db, cliente, p));
    if (ruta === 'audiencia') return json(await audiencia(db, cliente, rango(url)));
    if (ruta === 'ficha') return json(await ficha(db, cliente, p));
    return empty(404);
  } catch (e) {
    console.log('agencia', ruta, e?.stack || e);
    return json({ error: 'Error al leer los datos.' }, 500);
  }
}

/**
 * Lecturas para el conector de Claude (worker/mcp.js): las mismas consultas que la API,
 * incluido el CRM. p: URLSearchParams.
 */
export async function lectura(db, ruta, p, { forzado = null } = {}) {
  const cliente = forzado || (/^[a-z0-9_]{1,30}$/.test(p.get('cliente') || '') ? p.get('cliente') : 'all');
  const u = { searchParams: p };
  if (ruta === 'clientes') return clientes(db, forzado);
  if (ruta === 'resumen') return resumen(db, cliente, rango(u));
  if (ruta === 'bot') return bot(db, cliente, rango(u));
  if (ruta === 'instagram') return instagram(db, cliente, rango(u));
  if (ruta === 'anuncios') return anuncios(db, cliente, p.get('semana'));
  if (ruta === 'embudo') return embudoSemanal(db, cliente, p.get('semana'));
  if (ruta === 'crm') return crm(db, cliente, p);
  if (ruta === 'persona') return persona(db, Number(p.get('id')), cliente);
  if (ruta === 'sugerencias') return sugerencias(db, cliente);
  if (ruta === 'publicaciones') return publicaciones(db, cliente, p);
  if (ruta === 'historias') return historias(db, cliente, p);
  if (ruta === 'audiencia') return audiencia(db, cliente, rango(u));
  if (ruta === 'ficha') return ficha(db, cliente, p);
  throw new Error(`Lectura desconocida: ${ruta}`);
}

/* --- Clientes e ingestas ------------------------------------------------------------- */

async function clientes(db, soloCliente = null) {
  const lista = await todas(db, 'SELECT slug, nombre, zona, moneda, tiene, config FROM clientes ORDER BY orden');
  const ingestas = soloCliente ? [] : await todas(db, 'SELECT clave, ultima, filas FROM ingestas ORDER BY clave');
  return {
    clientes: lista.filter((c) => !soloCliente || c.slug === soloCliente).map((c) => ({ ...c, tiene: JSON.parse(c.tiene), config: JSON.parse(c.config) })),
    ingestas,
    solo: soloCliente,
    estados: ESTADOS,
  };
}

/** Ingestas atrasadas: el bot cada 10 min (aviso a la hora), lo social una vez por día (aviso a las 30 h). */
async function ingestasCaidas(db) {
  const r = await todas(db, 'SELECT clave, ultima FROM ingestas');
  const ahora = Date.now();
  const caidas = [];
  for (const g of [
    { prefijo: 'bot:', horas: 1, nombre: 'Bots (servidor)' },
    { prefijo: 'social:', horas: 30, nombre: 'Redes y anuncios' },
  ]) {
    const ult = r.filter((x) => x.clave.startsWith(g.prefijo)).map((x) => x.ultima).sort().pop();
    if (!ult) caidas.push({ nombre: g.nombre, ultima: null });
    else if (ahora - new Date(ult.replace(' ', 'T') + 'Z').getTime() > g.horas * 36e5) caidas.push({ nombre: g.nombre, ultima: ult });
  }
  return caidas;
}

/* --- Números de un período ---------------------------------------------------------- */

async function numeros(db, cliente, desde, hasta) {
  // Una sola consulta (D1 cuenta consultas por pedido: 50 en el plan gratis).
  const c = porCliente(cliente);
  const conv = `FROM bot_contacto b WHERE creado >= ? AND creado < ? AND etiquetas NOT LIKE '%"contacto_previo"%'${c.sql}`;
  const r = await una(
    db,
    `SELECT
       (SELECT COUNT(*) ${conv}) AS conversaciones,
       (SELECT SUM(fase >= COALESCE((SELECT json_extract(config, '$.calificado') FROM clientes k WHERE k.slug = b.cliente), 2)) ${conv}) AS calificados,
       (SELECT SUM(canal = 'ig') ${conv}) AS instagram,
       (SELECT COUNT(*) FROM bot_contacto WHERE agendada_at >= ? AND agendada_at < ?${c.sql})
         + (SELECT COUNT(*) FROM bot_cita WHERE origen = 'calendly' AND contacto IS NULL AND creado >= ? AND creado < ?${c.sql}) AS agendados,
       (SELECT COUNT(*) FROM ${CITAS} WHERE inicio >= ? AND inicio < ? AND ${VINO}${c.sql}) AS asistieron,
       (SELECT COUNT(*) FROM ${CITAS} WHERE inicio >= ? AND inicio < ? AND ${NO_VINO}${c.sql}) AS no_vinieron,
       -- Cierres cargados en el CRM, por la fecha del cierre.
       (SELECT COUNT(*) FROM crm_cierre WHERE resultado = 'cerro' AND fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS cierres,
       (SELECT SUM(monto) FROM crm_cierre WHERE resultado = 'cerro' AND fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS ingresos,
       (SELECT COUNT(*) FROM crm_cierre WHERE resultado = 'no_cerro' AND fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS no_cerraron,
       (SELECT MAX(moneda) FROM ads_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS moneda_ads,
       (SELECT SUM(gasto) FROM ads_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS gasto,
       -- Seguidores netos: suma de seguidores nuevos por día (follower_count de la API).
       (SELECT SUM(seguidores_nuevos) FROM ig_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS netos,
       (SELECT SUM(alcance) FROM ig_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS alcance,
       (SELECT SUM(vistas) FROM ig_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql}) AS vistas`,
    ...Array.from({ length: 15 }, () => [desde, hasta, ...c.args]).flat()
  );
  const agendados = r?.agendados || 0;
  // La plata se compara por cliente: el gasto se pasa a la moneda de las ventas con el tipo de cambio.
  const cfg = cliente !== 'all' ? await una(db, 'SELECT config, moneda FROM clientes WHERE slug = ?', cliente) : null;
  const config = JSON.parse(cfg?.config || '{}');
  const moneda = config.moneda_ventas || null;
  const monedaAds = r?.moneda_ads || (r?.gasto ? cfg?.moneda : null) || null;
  const tasa = tasaCambio(config, monedaAds, moneda);
  const cierres = r?.cierres || 0;
  const ingresos = cliente !== 'all' ? r?.ingresos || 0 : null;
  const conResultado = cierres + (r?.no_cerraron || 0);
  return {
    conversaciones: r?.conversaciones || 0,
    calificados: r?.calificados || 0,
    instagram: r?.instagram || 0,
    agendados,
    asistieron: r?.asistieron || 0,
    no_vinieron: r?.no_vinieron || 0,
    cierres,
    no_cerraron: r?.no_cerraron || 0,
    tasa_cierre: conResultado ? cierres / conResultado : null,
    ingresos,
    ticket: ingresos && cierres ? ingresos / cierres : null,
    moneda,
    moneda_ads: monedaAds,
    costo_cierre: r?.gasto && cierres ? r.gasto / cierres : null,
    roas: tasa && r?.gasto && ingresos ? ingresos / (r.gasto * tasa) : null,
    cambio: infoCambio(config, monedaAds, moneda),
    gasto: r?.gasto ?? null,
    costo_agendado: r?.gasto && agendados ? r.gasto / agendados : null,
    seguidores: r?.netos ?? null,
    alcance: r?.alcance ?? null,
    vistas: r?.vistas ?? null,
  };
}

/** Series diarias para las sparklines y el gráfico principal. */
async function series(db, cliente, desde, hasta) {
  const c = porCliente(cliente);
  // Una pasada agrupada por día por tabla (antes era una subconsulta por día: leía todo N veces).
  // Los días se cortan en hora de Argentina: [ini, fin) son los bordes en UTC de esos días.
  const ini = `datetime(date(?, ${AR}), '+3 hours')`;
  const fin = `datetime(date(?, ${AR}), '+1 day', '+3 hours')`;
  const dias = await todas(
    db,
    `WITH RECURSIVE d(dia) AS (SELECT date(?, ${AR}) UNION ALL SELECT date(dia, '+1 day') FROM d WHERE dia < date(?, ${AR})),
     conv AS (SELECT date(creado, ${AR}) AS dia, COUNT(*) AS n FROM bot_contacto
       WHERE creado >= ${ini} AND creado < ${fin} AND etiquetas NOT LIKE '%"contacto_previo"%'${c.sql} GROUP BY 1),
     ag AS (SELECT date(agendada_at, ${AR}) AS dia, COUNT(*) AS n FROM bot_contacto
       WHERE agendada_at >= ${ini} AND agendada_at < ${fin}${c.sql} GROUP BY 1),
     cal AS (SELECT date(creado, ${AR}) AS dia, COUNT(*) AS n FROM bot_cita
       WHERE origen = 'calendly' AND contacto IS NULL AND creado >= ${ini} AND creado < ${fin}${c.sql} GROUP BY 1),
     g AS (SELECT fecha AS dia, SUM(gasto) AS n FROM ads_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql} GROUP BY 1),
     s AS (SELECT fecha AS dia, SUM(seguidores_nuevos) AS n FROM ig_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql} GROUP BY 1)
     SELECT d.dia, COALESCE(conv.n, 0) AS conversaciones, COALESCE(ag.n, 0) + COALESCE(cal.n, 0) AS agendados,
       g.n AS gasto, s.n AS seguidores
     FROM d LEFT JOIN conv ON conv.dia = d.dia LEFT JOIN ag ON ag.dia = d.dia LEFT JOIN cal ON cal.dia = d.dia
       LEFT JOIN g ON g.dia = d.dia LEFT JOIN s ON s.dia = d.dia
     ORDER BY d.dia`,
    desde, hasta,
    ...Array.from({ length: 5 }, () => [desde, hasta, ...c.args]).flat()
  );
  return dias;
}

/** Lo que pide acción ya. */
async function atencion(db, cliente) {
  const c = porCliente(cliente, 'p.cliente');
  const esperando = await todas(
    db,
    `SELECT p.id, p.cliente, p.nombre, p.estado, b.ultimo_cliente_at, b.canal
     FROM crm_persona p JOIN crm_identidad i ON i.persona_id = p.id AND i.tipo = 'bot'
     JOIN bot_contacto b ON b.cliente = p.cliente AND b.contacto = i.valor
     WHERE p.unida_a IS NULL AND p.temperatura = 'caliente' AND b.modo IN ('humano', 'listo')
       AND b.ultimo_cliente_at > COALESCE(b.ultimo_humano_at, '') AND b.ultimo_cliente_at < datetime('now', '-2 hours')
       AND b.ultimo_cliente_at > datetime('now', '-7 days')${c.sql}
     ORDER BY b.ultimo_cliente_at LIMIT 20`,
    ...c.args
  );
  const c2 = porCliente(cliente);
  const sinConfirmar = await todas(
    db,
    `SELECT cliente, id, contacto, nombre, inicio, estado FROM bot_cita
     WHERE estado IN ('reservada', 'recordada', 'avisada', 'sin_confirmar') AND origen <> 'calendly'
       AND inicio > datetime('now') AND inicio < datetime('now', '+2 days')${c2.sql}
     ORDER BY inicio LIMIT 20`,
    ...c2.args
  );
  const listos = await todas(
    db,
    `SELECT id, cliente, nombre, ultima_actividad FROM crm_persona p
     WHERE unida_a IS NULL AND estado = 'listo' AND ultima_actividad > datetime('now', '-14 days')${c.sql}
     ORDER BY ultima_actividad DESC LIMIT 20`,
    ...c.args
  );
  return { esperando, sin_confirmar: sinConfirmar, listos, ingestas: await ingestasCaidas(db) };
}

/** El creativo con más agendados (o resultados) de la última semana. */
async function mejorCreativo(db, cliente) {
  const r = await anuncios(db, cliente, null);
  return r.filas.filter((f) => f.gasto || f.conversaciones).sort((a, b) => (b.agendados - a.agendados) || (b.resultados - a.resultados))[0] || null;
}

async function resumen(db, cliente, { desde, hasta, antes }) {
  const base = {
    actual: await numeros(db, cliente, desde, hasta),
    anterior: await numeros(db, cliente, antes, desde),
    series: await series(db, cliente, desde, hasta),
    atencion: await atencion(db, cliente),
  };
  if (cliente !== 'all') return { ...base, mejor_creativo: await mejorCreativo(db, cliente) };
  const lista = await todas(db, 'SELECT slug, nombre FROM clientes ORDER BY orden');
  base.clientes = [];
  for (const k of lista)
    base.clientes.push({
      ...k,
      actual: await numeros(db, k.slug, desde, hasta),
      anterior: await numeros(db, k.slug, antes, desde),
      mejor_creativo: await mejorCreativo(db, k.slug),
    });
  return base;
}

/* --- Bot ------------------------------------------------------------------------------ */

async function bot(db, cliente, { desde, hasta }) {
  const c = porCliente(cliente);
  const base = `FROM bot_contacto WHERE creado >= ? AND creado < ? AND etiquetas NOT LIKE '%"contacto_previo"%'${c.sql}`;
  const args = [desde, hasta, ...c.args];
  const fases = await todas(db, `SELECT fase, COUNT(*) AS n, SUM(agendada_at IS NOT NULL) AS agendados ${base} GROUP BY fase`, ...args);
  const canales = await todas(db, `SELECT canal, COUNT(*) AS n, SUM(agendada_at IS NOT NULL) AS agendados ${base} GROUP BY canal`, ...args);
  const modos = await todas(db, `SELECT modo, COUNT(*) AS n ${base} GROUP BY modo`, ...args);
  const origenes = await todas(db, `SELECT COALESCE(origen, 'sin dato') AS origen, COUNT(*) AS n ${base} GROUP BY 1 ORDER BY n DESC LIMIT 12`, ...args);
  const etiquetas = await todas(
    db,
    `SELECT j.value AS etiqueta, COUNT(*) AS n FROM bot_contacto, json_each(bot_contacto.etiquetas) j
     WHERE creado >= ? AND creado < ?${c.sql} GROUP BY 1 ORDER BY n DESC LIMIT 15`,
    ...args
  );
  const servicios = await todas(
    db,
    `SELECT servicio, COUNT(*) AS n, SUM(agendada_at IS NOT NULL) AS agendados ${base} AND servicio IS NOT NULL GROUP BY 1 ORDER BY n DESC`,
    ...args
  );
  const anuncios = await todas(
    db,
    `SELECT b.anuncio_id, COALESCE(a.nombre, substr(MIN(b.anuncio_texto), 1, 80)) AS nombre, COUNT(*) AS n,
       SUM(${FASE_CALIFICADA()}) AS calificados, SUM(b.agendada_at IS NOT NULL) AS agendados
     FROM bot_contacto b LEFT JOIN bot_anuncio a ON a.anuncio_id = b.anuncio_id
     WHERE b.creado >= ? AND b.creado < ? AND b.anuncio_id IS NOT NULL${porCliente(cliente, 'b.cliente').sql}
     GROUP BY b.anuncio_id ORDER BY n DESC LIMIT 20`,
    ...args
  );
  const citas = await una(
    db,
    `SELECT COUNT(*) AS total, SUM(estado = 'confirmada') AS confirmadas, SUM(${NO_VINO}) AS no_vino,
       SUM(estado = 'cancelada') AS canceladas, SUM(${VINO}) AS realizadas,
       SUM(asistencia IS NOT NULL) AS marcadas, SUM(asistencia IS NULL AND inicio < datetime('now') AND estado <> 'cancelada') AS sin_marcar,
       SUM(pago_estado = 'recibido') AS pagadas, SUM(pago_estado IN ('pendiente', 'vencido', 'revisar')) AS pago_pendiente
     FROM ${CITAS} WHERE creado >= ? AND creado < ?${c.sql}`,
    ...args
  );
  // Tiempo de respuesta del equipo: desde que el contacto pasa a una persona hasta el primer mensaje del equipo.
  const respuesta = await todas(
    db,
    `SELECT (julianday(MIN(h.at)) - julianday(p.at)) * 1440 AS minutos
     FROM bot_evento p JOIN bot_evento h ON h.cliente = p.cliente AND h.contacto = p.contacto AND h.tipo = 'humano' AND h.at >= p.at
     WHERE p.tipo = 'pase' AND p.at >= ? AND p.at < ?${porCliente(cliente, 'p.cliente').sql}
     GROUP BY p.cliente, p.contacto, p.id`,
    ...args
  );
  const mins = respuesta.map((r) => r.minutos).filter((x) => x != null).sort((a, b) => a - b);
  return {
    fases, canales, modos, origenes, etiquetas, servicios, anuncios, citas,
    respuesta: mins.length ? { mediana: mins[Math.floor(mins.length / 2)], casos: mins.length } : null,
  };
}

/* --- Instagram y otras redes ------------------------------------------------------------ */

async function instagram(db, cliente, { desde, hasta }) {
  const c = porCliente(cliente);
  const dias = await todas(
    db,
    `SELECT cuenta, fecha, seguidores, alcance, vistas, interacciones, visitas_perfil, clics_web, seguidores_nuevos, cuentas_interactuaron
     FROM ig_dia WHERE fecha >= date(?, ${AR}) AND fecha <= date(?, ${AR})${c.sql} ORDER BY cuenta, fecha`,
    desde, hasta, ...c.args
  );
  const cuentas = await todas(
    db,
    `SELECT cuenta, cliente, MAX(fecha) AS fecha,
       (SELECT seguidores FROM ig_dia x WHERE x.cuenta = ig_dia.cuenta AND seguidores IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS seguidores
     FROM ig_dia WHERE 1 = 1${c.sql} GROUP BY cuenta`,
    ...c.args
  );
  const publicaciones = await todas(
    db,
    `SELECT p.*, t.creativo_id AS trial_creativo, t.titulo AS trial_titulo,
       (SELECT url FROM creativos k WHERE k.id = t.creativo_id) AS creativo_url
     FROM publicaciones p LEFT JOIN trials t ON t.ig_media_id = p.id
     WHERE p.fecha >= datetime(?, '-30 days') AND p.fecha < ?${porCliente(cliente, 'p.cliente').sql}
     ORDER BY p.fecha DESC LIMIT 1500`,
    desde, hasta, ...c.args
  );
  const trials = await todas(
    db,
    `SELECT t.*, k.titulo AS creativo, k.url AS creativo_url, k.formato
     FROM trials t LEFT JOIN creativos k ON k.id = t.creativo_id
     WHERE 1 = 1${porCliente(cliente, 't.cliente').sql}
     ORDER BY COALESCE(t.publicado, '') DESC LIMIT 300`,
    ...c.args
  );
  return { dias, cuentas, publicaciones, trials, comentarios: await comentarios(db, cliente, { desde, hasta }) };
}

/**
 * Qué publicación y qué palabra terminan en agendas. Cada comentario respondido por el bot
 * (bot_comentario) se cruza con su persona del CRM por el DM ("ig:<igsid>") o por el usuario
 * de IG; así cuenta aunque haya agendado después por WhatsApp. Las palabras de WhatsApp salen
 * del origen del contacto ("yo", "info"…). Se cuentan personas, no comentarios.
 */
async function comentarios(db, cliente, { desde, hasta }) {
  const c = porCliente(cliente, 'k.cliente');
  const base = `WITH k AS (
      SELECT k.cliente, k.media_id, k.palabra, k.igsid, k.comentado_at,
        COALESCE(k.igsid, k.usuario, k.comment_id) AS quien,
        (SELECT i.persona_id FROM crm_identidad i WHERE i.cliente = k.cliente
           AND ((i.tipo = 'bot' AND i.valor = 'ig:' || k.igsid) OR (i.tipo = 'igu' AND i.valor = k.usuario)) LIMIT 1) AS pid,
        EXISTS (SELECT 1 FROM bot_contacto b WHERE b.cliente = k.cliente AND b.contacto = 'ig:' || k.igsid) AS respondio
      FROM bot_comentario k WHERE k.comentado_at >= ? AND k.comentado_at < ?${c.sql}),
    j AS (SELECT k.*, COALESCE(p.estado_manual, p.estado) AS estado FROM k LEFT JOIN crm_persona p ON p.id = k.pid)`;
  const cuentas = `COUNT(DISTINCT quien) AS personas, COUNT(*) AS comentarios,
      COUNT(DISTINCT CASE WHEN respondio THEN quien END) AS respondieron,
      COUNT(DISTINCT CASE WHEN estado IN ${CALIFICADOS} THEN quien END) AS calificados,
      COUNT(DISTINCT CASE WHEN estado IN ${AGENDADOS} THEN quien END) AS agendados`;
  const cw = porCliente(cliente, 'b.cliente');
  const [pubs, palabras, whatsapp] = (
    await db.batch([
      db.prepare(
        `${base} SELECT j.media_id, j.cliente, ${cuentas}, GROUP_CONCAT(DISTINCT j.palabra) AS palabras,
           MIN(j.comentado_at) AS primero, p.link, p.fecha, p.tipo, substr(p.texto, 1, 120) AS texto, p.vistas
         FROM j LEFT JOIN publicaciones p ON p.id = j.media_id
         GROUP BY j.media_id ORDER BY agendados DESC, respondieron DESC, personas DESC LIMIT 50`
      ).bind(desde, hasta, ...c.args),
      db.prepare(
        `${base} SELECT 'Comentario en IG' AS canal, palabra, ${cuentas} FROM j
         GROUP BY palabra ORDER BY agendados DESC, personas DESC LIMIT 30`
      ).bind(desde, hasta, ...c.args),
      // WhatsApp: la palabra con la que escribió primero (origen del contacto).
      db.prepare(
        `SELECT 'WhatsApp' AS canal, b.origen AS palabra, COUNT(*) AS personas, COUNT(*) AS comentarios, COUNT(*) AS respondieron,
           SUM(COALESCE(p.estado_manual, p.estado) IN ${CALIFICADOS}) AS calificados,
           SUM(b.agendada_at IS NOT NULL OR COALESCE(p.estado_manual, p.estado) IN ${AGENDADOS}) AS agendados
         FROM bot_contacto b
         LEFT JOIN crm_identidad i ON i.cliente = b.cliente AND i.tipo = 'bot' AND i.valor = b.contacto
         LEFT JOIN crm_persona p ON p.id = i.persona_id
         WHERE b.canal = 'wa' AND b.creado >= ? AND b.creado < ? AND b.origen IS NOT NULL
           AND b.origen NOT IN ('organico', 'comentario')${cw.sql}
         GROUP BY b.origen ORDER BY agendados DESC, personas DESC LIMIT 30`
      ).bind(desde, hasta, ...cw.args),
    ])
  ).map((r) => r.results);
  const total = pubs.reduce(
    (a, p) => ({ personas: a.personas + p.personas, respondieron: a.respondieron + p.respondieron, agendados: a.agendados + p.agendados }),
    { personas: 0, respondieron: 0, agendados: 0 }
  );
  return { publicaciones: pubs, palabras: [...palabras, ...whatsapp], total };
}

/* --- Anuncios por creativo ------------------------------------------------------------- */

/** Nombre de anuncio sin "AD01 - " (o "ADO1 - ") ni " - Copia", para mostrar. */
const limpiarNombre = (n) =>
  String(n || '')
    .replace(/^\s*AD\s*O?\d+\s*[-–:]\s*/i, '')
    .replace(/(\s*[-–]\s*copia(\s*\d+)?)+\s*$/i, '')
    .trim();

/** Lunes de la semana cerrada anterior (o el lunes pedido). */
function semanaDe(lunes) {
  if (DIA_RE.test(lunes || '')) {
    const d = new Date(lunes + 'T00:00:00Z');
    return { lunes, domingo: new Date(d.getTime() + 6 * 864e5).toISOString().slice(0, 10) };
  }
  const hoy = new Date(Date.now() - 3 * 36e5); // Argentina
  const dow = (hoy.getUTCDay() + 6) % 7; // 0 = lunes
  const l = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() - dow - 7));
  return { lunes: l.toISOString().slice(0, 10), domingo: new Date(l.getTime() + 6 * 864e5).toISOString().slice(0, 10) };
}

const EMBUDO_BOT = ['conversaciones', 'calificados', 'agendados', 'asistieron', 'cierres', 'ingresos'];

/** Tasas y costos de un anuncio o de un creativo (suma de anuncios). cfg: config del cliente (moneda de ventas y tipo de cambio, para el ROAS). */
function metricasAds(g, cfg) {
  const tasa = tasaCambio(cfg, g.moneda || cfg?.moneda_ads, cfg?.moneda_ventas);
  return {
    cpr: g.resultados ? g.gasto / g.resultados : null,
    hr: g.impresiones ? g.plays3s / g.impresiones : null,
    rr: g.plays3s ? g.p100 / g.plays3s : null,
    hold: g.plays3s && g.thruplays ? g.thruplays / g.plays3s : null,
    p25_pct: g.plays3s && g.p25 ? g.p25 / g.plays3s : null,
    p50_pct: g.plays3s && g.p50 ? g.p50 / g.plays3s : null,
    p75_pct: g.plays3s && g.p75 ? g.p75 / g.plays3s : null,
    tiempo_medio_s: g.plays_con_tiempo ? g.tiempo_x_plays / g.plays_con_tiempo : null,
    ctr: g.impresiones ? g.clics / g.impresiones : null,
    cpm: g.impresiones ? (g.gasto / g.impresiones) * 1000 : null,
    cpc: g.clics ? g.gasto / g.clics : null,
    costo_agendado: g.agendados && g.gasto ? g.gasto / g.agendados : null,
    costo_conversacion: g.conversaciones && g.gasto ? g.gasto / g.conversaciones : null,
    costo_cierre: g.cierres && g.gasto ? g.gasto / g.cierres : null,
    roas: tasa && g.ingresos && g.gasto ? g.ingresos / (g.gasto * tasa) : null,
  };
}

async function filasSemana(db, cliente, { lunes, domingo }) {
  const c = porCliente(cliente, 'a.cliente');
  const ads = await todas(
    db,
    `SELECT a.cliente, a.ad_id, MAX(a.nombre) AS nombre, MAX(a.campana) AS campana, MAX(a.objetivo) AS objetivo, a.creativo_clave,
       SUM(gasto) AS gasto, SUM(impresiones) AS impresiones, SUM(resultados) AS resultados, MAX(tipo_resultado) AS tipo_resultado,
       SUM(plays3s) AS plays3s, SUM(p100) AS p100, SUM(clics) AS clics, SUM(leads) AS leads, SUM(mensajes) AS mensajes,
       SUM(p25) AS p25, SUM(p50) AS p50, SUM(p75) AS p75, SUM(p95) AS p95, SUM(thruplays) AS thruplays, MAX(moneda) AS moneda,
       SUM(tiempo_medio_s * plays3s) AS tiempo_x_plays, SUM(CASE WHEN tiempo_medio_s IS NOT NULL THEN plays3s END) AS plays_con_tiempo,
       MAX(alcance) AS alcance_max_dia,
       (SELECT rank_calidad FROM ads_dia x WHERE x.ad_id = a.ad_id AND rank_calidad IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS rank_calidad,
       (SELECT rank_interaccion FROM ads_dia x WHERE x.ad_id = a.ad_id AND rank_interaccion IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS rank_interaccion,
       (SELECT rank_conversion FROM ads_dia x WHERE x.ad_id = a.ad_id AND rank_conversion IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS rank_conversion,
       (SELECT ig_media_id FROM ads_anuncio n WHERE n.ad_id = a.ad_id) AS ig_media_id,
       EXISTS (SELECT 1 FROM ads_curva v WHERE v.ad_id = a.ad_id AND v.curva IS NOT NULL) AS tiene_curva
     FROM ads_dia a WHERE fecha >= ? AND fecha <= ?${c.sql} GROUP BY a.ad_id`,
    lunes, domingo, ...c.args
  );
  // Lo que generó cada anuncio en el bot esa semana (por el id del anuncio de Click to WhatsApp).
  const desde = `${lunes} 03:00:00`;
  const hasta = new Date(new Date(domingo + 'T03:00:00Z').getTime() + 864e5).toISOString().replace('T', ' ').slice(0, 19);
  // Cohorte: la gente que escribió esa semana desde cada anuncio, y si vino y cerró (aunque haya sido después).
  const bot = await todas(
    db,
    `WITH b AS (SELECT b.cliente, b.anuncio_id, b.contacto, b.fase, b.agendada_at, b.anuncio_texto,
         (SELECT i.persona_id FROM crm_identidad i WHERE i.cliente = b.cliente AND i.tipo = 'bot' AND i.valor = b.contacto LIMIT 1) AS pid
       FROM bot_contacto b WHERE b.creado >= ? AND b.creado < ? AND b.anuncio_id IS NOT NULL${porCliente(cliente, 'b.cliente').sql})
     SELECT b.cliente, b.anuncio_id, COALESCE(x.nombre, substr(MIN(b.anuncio_texto), 1, 80)) AS nombre, COUNT(*) AS conversaciones,
       SUM(${FASE_CALIFICADA()}) AS calificados, SUM(b.agendada_at IS NOT NULL) AS agendados,
       SUM(EXISTS (SELECT 1 FROM bot_cita c WHERE c.cliente = b.cliente AND c.contacto = b.contacto AND ${VINO})) AS asistieron,
       SUM(EXISTS (SELECT 1 FROM crm_cierre z JOIN crm_persona zp ON zp.id = z.persona_id
         WHERE COALESCE(zp.unida_a, zp.id) = b.pid AND z.resultado = 'cerro')) AS cierres,
       SUM((SELECT SUM(z.monto) FROM crm_cierre z JOIN crm_persona zp ON zp.id = z.persona_id
         WHERE COALESCE(zp.unida_a, zp.id) = b.pid AND z.resultado = 'cerro')) AS ingresos
     FROM b LEFT JOIN bot_anuncio x ON x.anuncio_id = b.anuncio_id
     GROUP BY b.cliente, b.anuncio_id`,
    desde, hasta, ...porCliente(cliente, 'b.cliente').args
  );
  const [creativos, mapa, creativosCfg] = (
    await db.batch([
      db.prepare(`SELECT id, cliente, titulo, clave, url, formato FROM creativos WHERE 1 = 1${porCliente(cliente).sql}`).bind(...porCliente(cliente).args),
      db.prepare(`SELECT * FROM ads_creativo WHERE 1 = 1${porCliente(cliente).sql}`).bind(...porCliente(cliente).args),
      db.prepare('SELECT slug, config, moneda FROM clientes'),
    ])
  ).map((r) => r.results);
  const ventas = Object.fromEntries(creativosCfg.map((c) => [c.slug, { ...JSON.parse(c.config || '{}'), moneda_ads: c.moneda }]));
  const creativoDe = (cli, clave) => {
    const m = mapa.find((x) => x.cliente === cli && x.creativo_clave === clave);
    return creativos.find((k) => k.cliente === cli && (m ? k.id === m.creativo_id : k.clave === clave)) || null;
  };

  const grupos = new Map();
  const grupo = (cli, clave, nombre) => {
    const k = cli + '|' + clave;
    if (!grupos.has(k)) {
      const cr = creativoDe(cli, clave);
      grupos.set(k, {
        cliente: cli, clave, nombre: cr?.titulo || limpiarNombre(nombre), creativo_id: cr?.id || null, url: cr?.url || null,
        formato: cr?.formato || null, gasto: 0, impresiones: 0, resultados: 0, plays3s: 0, p100: 0, clics: 0,
        p25: 0, p50: 0, p75: 0, p95: 0, thruplays: 0, tiempo_x_plays: 0, plays_con_tiempo: 0,
        conversaciones: 0, calificados: 0, agendados: 0, asistieron: 0, cierres: 0, ingresos: 0, tipo_resultado: null, moneda: null,
        ig_media_id: null, tiene_curva: 0, anuncios: [],
      });
    }
    return grupos.get(k);
  };
  const adIds = new Set(ads.map((a) => a.ad_id));
  for (const a of ads) {
    const g = grupo(a.cliente, a.creativo_clave, a.nombre);
    for (const k of ['gasto', 'impresiones', 'resultados', 'plays3s', 'p100', 'clics', 'p25', 'p50', 'p75', 'p95', 'thruplays', 'tiempo_x_plays', 'plays_con_tiempo'])
      g[k] += a[k] || 0;
    g.tipo_resultado ||= a.tipo_resultado;
    g.moneda ||= a.moneda;
    g.ig_media_id ||= a.ig_media_id;
    g.tiene_curva ||= a.tiene_curva;
    const b = bot.find((x) => x.anuncio_id === a.ad_id);
    for (const k of EMBUDO_BOT) {
      a[k] = b?.[k] || 0;
      g[k] += a[k];
    }
    Object.assign(a, metricasAds(a, ventas[a.cliente]));
    g.anuncios.push(a);
  }
  // Anuncios que trajeron gente al bot pero de los que Meta no da datos (Caro, o fuera de la semana de gasto).
  for (const b of bot.filter((x) => !adIds.has(x.anuncio_id))) {
    const g = grupo(b.cliente, claveCreativo(b.nombre) || 'anuncio ' + b.anuncio_id, b.nombre || 'Anuncio ' + b.anuncio_id);
    for (const k of EMBUDO_BOT) g[k] += b[k] || 0;
    g.anuncios.push({ ad_id: b.anuncio_id, nombre: b.nombre, ...Object.fromEntries(EMBUDO_BOT.map((k) => [k, b[k] || 0])), sin_meta: true });
  }
  const filas = [...grupos.values()].map((g) => ({ ...g, ...metricasAds(g, ventas[g.cliente]) }));
  filas.sort((a, b) => (b.gasto || 0) - (a.gasto || 0) || b.conversaciones - a.conversaciones);
  return filas;
}

async function anuncios(db, cliente, lunes) {
  const semana = semanaDe(lunes);
  const anterior = semanaDe(new Date(new Date(semana.lunes + 'T00:00:00Z').getTime() - 7 * 864e5).toISOString().slice(0, 10));
  const filas = await filasSemana(db, cliente, semana);
  const previas = await filasSemana(db, cliente, anterior);
  for (const f of filas) {
    const p = previas.find((x) => x.cliente === f.cliente && x.clave === f.clave);
    f.anterior = p
      ? { cpr: p.cpr, hr: p.hr, rr: p.rr, hold: p.hold, ctr: p.ctr, cpm: p.cpm, gasto: p.gasto, agendados: p.agendados,
          costo_agendado: p.costo_agendado, cierres: p.cierres, roas: p.roas }
      : null;
  }
  const sinCreativo = filas.filter((f) => !f.creativo_id && f.gasto).map((f) => ({ cliente: f.cliente, clave: f.clave, nombre: f.nombre }));
  const creativos = await todas(db, `SELECT id, cliente, titulo FROM creativos WHERE 1 = 1${porCliente(cliente).sql} ORDER BY titulo`, ...porCliente(cliente).args);
  return { semana, anterior, filas, sin_creativo: sinCreativo, creativos };
}

/* --- CRM ------------------------------------------------------------------------------- */

const ORDEN_CRM = {
  actividad: 'p.ultima_actividad DESC',
  creado: 'p.creado DESC',
  monto: 'monto DESC NULLS LAST, p.ultima_actividad DESC',
  cita: 'cita DESC NULLS LAST',
};

async function crm(db, cliente, p) {
  const where = ['p.unida_a IS NULL'];
  const args = [];
  if (cliente !== 'all') {
    where.push('p.cliente = ?');
    args.push(cliente);
  }
  const estado = p.get('estado');
  if (estado && ESTADOS[estado]) {
    where.push('COALESCE(p.estado_manual, p.estado) = ?');
    args.push(estado);
  }
  const temp = p.get('temp');
  if (['caliente', 'tibio', 'frio'].includes(temp)) {
    where.push('p.temperatura = ?');
    args.push(temp);
  }
  const canal = p.get('canal');
  if (canal === 'ig') where.push("EXISTS (SELECT 1 FROM crm_identidad i WHERE i.persona_id = p.id AND i.tipo = 'bot' AND i.valor LIKE 'ig:%')");
  if (canal === 'wa') where.push("EXISTS (SELECT 1 FROM crm_identidad i WHERE i.persona_id = p.id AND i.tipo = 'bot' AND i.valor NOT LIKE 'ig:%')");
  if (canal === 'web') where.push("EXISTS (SELECT 1 FROM crm_identidad i WHERE i.persona_id = p.id AND i.tipo = 'web')");
  // Cierres de la persona y de las que se unieron a ella.
  const DE_P = '(z.persona_id = p.id OR z.persona_id IN (SELECT id FROM crm_persona u WHERE u.unida_a = p.id))';
  const resultado = p.get('resultado');
  if (['cerro', 'no_cerro', 'en_proceso'].includes(resultado)) {
    where.push(`EXISTS (SELECT 1 FROM crm_cierre z WHERE ${DE_P} AND z.resultado = ?)`);
    args.push(resultado);
  }
  if (resultado === 'sin') where.push(`NOT EXISTS (SELECT 1 FROM crm_cierre z WHERE ${DE_P})`);
  const CITAS_P = `FROM crm_identidad i JOIN bot_cita c ON c.cliente = i.cliente
      AND ((i.tipo = 'cita' AND c.id = i.valor) OR (i.tipo = 'bot' AND c.contacto = i.valor)) WHERE i.persona_id = p.id`;
  const asis = p.get('asistencia');
  if (asis === 'vino') where.push(`EXISTS (SELECT 1 ${CITAS_P} AND c.asistencia = 'asistio')`);
  if (asis === 'no_vino') where.push(`EXISTS (SELECT 1 ${CITAS_P} AND c.asistencia = 'no_vino')`);
  // Citas que ya pasaron y nadie marcó.
  if (asis === 'sin_marcar')
    where.push(`EXISTS (SELECT 1 ${CITAS_P} AND c.asistencia IS NULL AND c.estado <> 'cancelada' AND c.inicio < datetime('now'))`);
  const q = (p.get('q') || '').trim().slice(0, 80);
  if (q) {
    where.push(`(p.nombre LIKE ? OR EXISTS (SELECT 1 FROM crm_identidad i WHERE i.persona_id = p.id AND i.valor LIKE ?))`);
    args.push(`%${q}%`, `%${q.replace(/^@/, '').replace(/^\+/, '')}%`);
  }
  const offset = Math.max(0, Number(p.get('offset')) || 0);
  const orden = ORDEN_CRM[p.get('orden')] || ORDEN_CRM.actividad;
  // Si el orden es por columnas propias de crm_persona, primero se eligen las 100 de la página y
  // recién después se calculan las subconsultas (cierres, citas, fase) para esas 100: si no, SQLite
  // las calcula para todas las personas antes de ordenar (cientos de miles de filas leídas por pedido).
  const simple = /^p\.\w+ DESC$/.test(orden);
  const desde = simple
    ? `(SELECT p.* FROM crm_persona p WHERE ${where.join(' AND ')} ORDER BY ${orden} LIMIT 100 OFFSET ?) p`
    : `crm_persona p WHERE ${where.join(' AND ')}`;
  const sql = `
    SELECT p.id, p.cliente, p.nombre, COALESCE(p.estado_manual, p.estado) AS estado, p.estado_manual IS NOT NULL AS manual,
      p.temperatura, p.ultima_actividad, p.creado, p.nota,
      (SELECT group_concat(tipo || ':' || valor, '|') FROM crm_identidad i WHERE i.persona_id = p.id) AS ids,
      p.anuncio_nombre AS anuncio, p.anuncio_id, p.anuncio_origen,
      (SELECT MAX(b.fase) FROM crm_identidad i JOIN bot_contacto b ON b.cliente = p.cliente AND b.contacto = i.valor
         WHERE i.persona_id = p.id AND i.tipo = 'bot') AS fase,
      (SELECT COUNT(*) FROM crm_cierre z WHERE ${DE_P} AND z.resultado = 'cerro') AS cierres,
      (SELECT SUM(z.monto) FROM crm_cierre z WHERE ${DE_P} AND z.resultado = 'cerro') AS monto,
      (SELECT group_concat(z.tratamiento, ', ') FROM crm_cierre z WHERE ${DE_P} AND z.resultado = 'cerro') AS tratamientos,
      (SELECT z.resultado FROM crm_cierre z WHERE ${DE_P} ORDER BY z.fecha DESC, z.id DESC LIMIT 1) AS resultado,
      (SELECT c.inicio || '|' || COALESCE(c.asistencia, '') || '|' || COALESCE(c.estado, '') ${CITAS_P}
         ORDER BY c.inicio DESC LIMIT 1) AS cita
    FROM ${desde}
    ORDER BY ${orden}${simple ? '' : ' LIMIT 100 OFFSET ?'}`;
  const personas = await todas(db, sql, ...args, offset);
  const total = await una(db, `SELECT COUNT(*) AS n FROM crm_persona p WHERE ${where.join(' AND ')}`, ...args);
  const conteo = await todas(
    db,
    `SELECT COALESCE(estado_manual, estado) AS estado, COUNT(*) AS n FROM crm_persona p
     WHERE unida_a IS NULL${cliente !== 'all' ? ' AND cliente = ?' : ''} GROUP BY 1`,
    ...(cliente !== 'all' ? [cliente] : [])
  );
  const pendientes = await una(
    db,
    `SELECT COUNT(*) AS n FROM crm_sugerencia WHERE estado = 'pendiente'${cliente !== 'all' ? ' AND cliente = ?' : ''}`,
    ...(cliente !== 'all' ? [cliente] : [])
  );
  return {
    total: total?.n || 0,
    conteo,
    sugerencias: pendientes?.n || 0,
    personas: personas.map((x) => {
      const [inicio, asistencia, estadoCita] = (x.cita || '').split('|');
      return { ...x, anuncio: x.anuncio ? limpiarNombre(x.anuncio) || x.anuncio : null, ids: (x.ids || '').split('|').filter(Boolean), cita: x.cita ? { inicio, asistencia: asistencia || null, estado: estadoCita || null } : null };
    }),
  };
}

async function persona(db, id, cliente = 'all') {
  if (!id) return { error: 'Falta id.' };
  let d = await datosPersona(db, id);
  if (!d || (cliente !== 'all' && d.p.cliente !== cliente)) return { error: 'No existe.' };
  // Si se unió a otra, se muestra la principal.
  if (d.p.unida_a) d = await datosPersona(db, d.p.unida_a);
  const { p, ids, bot, web } = d;
  // Citas que solo están en la ficha del contacto (antes de bot_cita): se pueden marcar igual (crea la fila al marcar).
  const citas = [...d.citas];
  for (const b of bot)
    if (b.agendada_at && b.cita_inicio && !citas.some((c) => c.contacto === b.contacto))
      citas.push({ cliente: b.cliente, id: 'panel:' + b.contacto, contacto: b.contacto, origen: 'ficha', estado: b.cita_estado,
        inicio: b.cita_inicio, creado: b.agendada_at, no_show: 0, asistencia: null });
  citas.sort((a, b) => String(a.inicio || '').localeCompare(String(b.inicio || '')));
  const cierres = await todas(
    db,
    'SELECT * FROM crm_cierre WHERE persona_id = ? OR persona_id IN (SELECT id FROM crm_persona WHERE unida_a = ?) ORDER BY fecha DESC, id DESC',
    p.id, p.id
  );
  const linea = [];

  const bots = bot.map((b) => b.contacto);
  if (bots.length) {
    const ev = await todas(
      db,
      `SELECT contacto, tipo, detalle, at FROM bot_evento WHERE cliente = ? AND contacto IN (${bots.map(() => '?').join(',')})
       ORDER BY at DESC LIMIT 300`,
      p.cliente, ...bots
    );
    for (const e of ev) linea.push({ at: e.at, fuente: e.contacto.startsWith('ig:') ? 'instagram' : 'whatsapp', tipo: e.tipo, dato: JSON.parse(e.detalle || '{}') });
    for (const b of bot) linea.push({ at: b.creado, fuente: b.canal === 'ig' ? 'instagram' : 'whatsapp', tipo: 'primer_mensaje', dato: { origen: b.origen, anuncio: b.anuncio_texto } });
  }
  for (const c of citas) {
    linea.push({ at: c.creado, fuente: c.origen === 'calendly' ? 'calendly' : 'agenda', tipo: 'cita_reservada', dato: { inicio: c.inicio, estado: c.estado, sede: c.sede, tipo: c.tipo } });
  }
  if (web.length) {
    const ev = await todas(
      db,
      `SELECT e.ts, e.pagina, e.evento, e.dato FROM eventos_web e
       WHERE e.vid IN (SELECT vid FROM visitantes WHERE persona_id IN (${web.map(() => '?').join(',')}))
         AND e.evento NOT IN ('page_leave', 'section_view', 'quiz_step')
       ORDER BY e.ts DESC LIMIT 300`,
      ...web.map((w) => w.id)
    );
    for (const e of ev) linea.push({ at: e.ts, fuente: 'web', tipo: e.evento, dato: { pagina: e.pagina, ...JSON.parse(e.dato || '{}') } });
  }
  linea.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  const visitantes = web.length
    ? await todas(
        db,
        `SELECT vid, primera_vez, ultima_vez, visitas, first_source, first_campaign, first_content, ciudad, pais, dispositivo, navegador
         FROM visitantes WHERE persona_id IN (${web.map(() => '?').join(',')})`,
        ...web.map((w) => w.id)
      )
    : [];
  const sugerencias = await todas(
    db,
    `SELECT s.*, CASE WHEN s.a = ? THEN s.b ELSE s.a END AS otra,
       (SELECT nombre FROM crm_persona WHERE id = CASE WHEN s.a = ? THEN s.b ELSE s.a END) AS otra_nombre
     FROM crm_sugerencia s WHERE s.estado = 'pendiente' AND (s.a = ? OR s.b = ?)`,
    p.id, p.id, p.id, p.id
  );
  const unidas = await todas(db, 'SELECT id, nombre FROM crm_persona WHERE unida_a = ?', p.id);
  const cfg = await una(db, 'SELECT config FROM clientes WHERE slug = ?', p.cliente);
  const config = JSON.parse(cfg?.config || '{}');
  return {
    cierres,
    tratamientos: config.tratamientos || [],
    moneda_ventas: config.moneda_ventas || null,
    persona: { ...p, estado_final: p.estado_manual || p.estado },
    // Qué anuncio la trajo (precalculado en recalcularPersonas): bot = Click to WhatsApp, web = primer clic pago.
    anuncio: p.anuncio_nombre
      ? { id: p.anuncio_id, nombre: limpiarNombre(p.anuncio_nombre) || p.anuncio_nombre, completo: p.anuncio_nombre,
          campana: p.anuncio_campana, conjunto: p.anuncio_conjunto, origen: p.anuncio_origen, pagina: p.anuncio_pagina, fecha: p.anuncio_fecha }
      : null,
    identidades: ids,
    bot: bot.map((b) => ({ ...b, etiquetas: JSON.parse(b.etiquetas || '[]'), datos: JSON.parse(b.datos || '{}') })),
    citas,
    web: web.map((w) => ({ ...w, datos: JSON.parse(w.datos || '{}') })),
    visitantes,
    linea: linea.slice(0, 400),
    sugerencias,
    unidas,
    fases: config.fases || [],
  };
}

async function sugerencias(db, cliente) {
  const c = porCliente(cliente, 's.cliente');
  const filas = await todas(
    db,
    `SELECT s.id, s.cliente, s.a, s.b, s.puntaje, s.razon, s.creado,
       pa.nombre AS a_nombre, pb.nombre AS b_nombre,
       (SELECT group_concat(tipo || ':' || valor, '|') FROM crm_identidad WHERE persona_id = s.a) AS a_ids,
       (SELECT group_concat(tipo || ':' || valor, '|') FROM crm_identidad WHERE persona_id = s.b) AS b_ids,
       (SELECT usuario_ig FROM bot_contacto b JOIN crm_identidad i ON i.tipo = 'bot' AND i.valor = b.contacto AND b.cliente = s.cliente
          WHERE i.persona_id = s.b AND b.usuario_ig IS NOT NULL LIMIT 1) AS b_usuario
     FROM crm_sugerencia s JOIN crm_persona pa ON pa.id = s.a JOIN crm_persona pb ON pb.id = s.b
     WHERE s.estado = 'pendiente' AND pa.unida_a IS NULL AND pb.unida_a IS NULL${c.sql}
     ORDER BY s.puntaje DESC LIMIT 100`,
    ...c.args
  );
  return { sugerencias: filas.map((s) => ({ ...s, a_ids: (s.a_ids || '').split('|'), b_ids: (s.b_ids || '').split('|') })) };
}

/* --- Acciones ------------------------------------------------------------------------- */

const MOTIVOS = ['precio', 'lo_piensa', 'miedo', 'otro_lugar', 'no_califica', 'otro'];
const texto = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const hoyAr = () => new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);

/**
 * Aviso al bot cuando se marca la asistencia en el panel (workflow de n8n "Panel → asistencia").
 * Solo si están PANEL_ASISTENCIA_URL y PANEL_ASISTENCIA_SECRET; el bot decide si manda el mensaje para reprogramar.
 */
/** Le avisa al bot la asistencia marcada. Devuelve { ok, accion, texto } o { ok: false, error }. */
async function avisarBot(env, datos) {
  try {
    const r = await fetch(env.PANEL_ASISTENCIA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Panel-Secret': env.PANEL_ASISTENCIA_SECRET },
      body: JSON.stringify(datos),
      signal: AbortSignal.timeout(15000),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok) console.log('aviso asistencia', r.status, JSON.stringify(d).slice(0, 200));
    return d && typeof d === 'object' ? { ...d, ok: r.ok && d.ok !== false } : { ok: false, error: `El bot no respondió bien (${r.status}).` };
  } catch (e) {
    console.log('aviso asistencia', e?.message || e);
    return { ok: false, error: 'No se pudo avisar al bot (quedó marcado solo en el panel).' };
  }
}

async function acciones(ruta, request, env, ctx, acceso = { usuario: null, cliente: null }) {
  const db = env.DB;
  const body = (await readJson(request, 4000)) || {};
  const num = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  // Un usuario de cliente solo toca lo de su cliente.
  const propia = (cli) => !!cli && (!acceso.cliente || acceso.cliente === cli);
  const deCliente = async (id) => (await una(db, 'SELECT cliente FROM crm_persona WHERE id = ?', id))?.cliente;
  const prohibido = () => json({ error: 'No tenés acceso.' }, 403);

  if (ruta === 'unir') {
    const a = num(body.a);
    const b = num(body.b);
    if (!a || !b || a === b) return json({ error: 'Faltan personas.' }, 400);
    const pa = await una(db, 'SELECT cliente FROM crm_persona WHERE id = ?', a);
    const pb = await una(db, 'SELECT cliente FROM crm_persona WHERE id = ?', b);
    if (!pa || !pb || pa.cliente !== pb.cliente) return json({ error: 'Son de clientes distintos.' }, 400);
    if (!propia(pa.cliente)) return prohibido();
    await unir(db, a, b);
    return json({ ok: true, id: a });
  }
  if (ruta === 'separar') {
    const id = num(body.id);
    if (!id) return json({ error: 'Falta id.' }, 400);
    if (!propia(await deCliente(id))) return prohibido();
    return json({ ok: true, principal: await separar(db, id) });
  }
  if (ruta === 'rechazar') {
    const id = num(body.id);
    if (!id) return json({ error: 'Falta id.' }, 400);
    const sug = await una(db, 'SELECT cliente FROM crm_sugerencia WHERE id = ?', id);
    if (!propia(sug?.cliente)) return prohibido();
    await db.prepare("UPDATE crm_sugerencia SET estado = 'rechazada' WHERE id = ?").bind(id).run();
    return json({ ok: true });
  }
  if (ruta === 'asistencia') {
    const citaId = texto(body.cita_id, 200);
    const cli = texto(body.cliente, 30);
    const valor = ['asistio', 'no_vino'].includes(body.valor) ? body.valor : null;
    if (!citaId || !cli) return json({ error: 'Faltan datos.' }, 400);
    if (!propia(cli)) return prohibido();
    let cita = await una(db, 'SELECT * FROM bot_cita WHERE cliente = ? AND id = ?', cli, citaId);
    if (!cita && citaId.startsWith('panel:')) {
      // Cita que solo estaba en la ficha del contacto: se crea la fila para poder marcarla.
      const contacto = citaId.slice(6);
      const b = await una(db, 'SELECT * FROM bot_contacto WHERE cliente = ? AND contacto = ? AND cita_inicio IS NOT NULL', cli, contacto);
      if (!b) return json({ error: 'No existe la cita.' }, 404);
      await db
        .prepare("INSERT INTO bot_cita (cliente, id, contacto, origen, estado, inicio, creado, nombre) VALUES (?, ?, ?, 'panel', ?, ?, ?, ?)")
        .bind(cli, citaId, contacto, b.cita_estado, b.cita_inicio, b.agendada_at, b.nombre)
        .run();
      cita = await una(db, 'SELECT * FROM bot_cita WHERE cliente = ? AND id = ?', cli, citaId);
    }
    if (!cita) return json({ error: 'No existe la cita.' }, 404);
    await db
      .prepare("UPDATE bot_cita SET asistencia = ?, asistencia_por = ?, asistencia_at = datetime('now') WHERE cliente = ? AND id = ?")
      .bind(valor, acceso.usuario, cli, citaId)
      .run();
    const pids = await todas(
      db,
      "SELECT DISTINCT persona_id FROM crm_identidad WHERE cliente = ? AND ((tipo = 'cita' AND valor = ?) OR (tipo = 'bot' AND valor = ?))",
      cli, citaId, cita.contacto || ''
    );
    await recalcularPersonas(db, pids.map((x) => x.persona_id));
    // Aviso al bot (Caro y Guille), workflow "Bots · Panel → asistencia" de n8n (n8n/panel-asistencia/):
    // "No vino" le ofrece reprogramar (o deja una nota si no se puede), "Vino" y "Sin marcar" cambian
    // las etiquetas. Se espera la respuesta para mostrar en el panel qué hizo el bot.
    let aviso = null;
    const conBot = ['caro', 'guille'].includes(cli) && cita.contacto && cita.origen !== 'calendly';
    if (conBot && valor !== (cita.asistencia || null) && env.PANEL_ASISTENCIA_URL && env.PANEL_ASISTENCIA_SECRET) {
      aviso = await avisarBot(env, {
        cliente: cli, contacto: cita.contacto, cita_id: cita.origen === 'panel' ? null : cita.id, inicio: cita.inicio, valor, usuario: acceso.usuario,
      });
    }
    return json({ ok: true, aviso: !!aviso?.ok, accion: aviso?.accion || null, texto: aviso?.texto || aviso?.error || null });
  }
  if (ruta === 'cierre') {
    const per = await una(db, 'SELECT id, cliente, unida_a FROM crm_persona WHERE id = ?', num(body.persona_id));
    if (!per) return json({ error: 'No existe la persona.' }, 404);
    if (!propia(per.cliente)) return prohibido();
    const principal = per.unida_a || per.id;
    const id = num(body.id);
    if (id) {
      const z = await una(db, 'SELECT cliente FROM crm_cierre WHERE id = ?', id);
      if (!z || z.cliente !== per.cliente) return json({ error: 'No existe el cierre.' }, 404);
    }
    if (body.borrar) {
      if (!id) return json({ error: 'Falta id.' }, 400);
      await db.prepare('DELETE FROM crm_cierre WHERE id = ?').bind(id).run();
      await recalcularPersonas(db, [principal]);
      return json({ ok: true });
    }
    const resultado = ['cerro', 'no_cerro', 'en_proceso'].includes(body.resultado) ? body.resultado : null;
    if (!resultado) return json({ error: 'Falta el resultado.' }, 400);
    const tratamiento = texto(body.tratamiento, 120);
    if (resultado === 'cerro' && !tratamiento) return json({ error: 'Falta el tratamiento.' }, 400);
    const monto = body.monto === '' || body.monto == null ? null : Number(body.monto);
    if (monto != null && !(Number.isFinite(monto) && monto >= 0 && monto < 1e12)) return json({ error: 'Monto inválido.' }, 400);
    const cfg = await una(db, "SELECT json_extract(config, '$.moneda_ventas') AS m FROM clientes WHERE slug = ?", per.cliente);
    const moneda = /^[A-Z]{3}$/.test(body.moneda || '') ? body.moneda : cfg?.m || null;
    const fecha = DIA_RE.test(body.fecha || '') ? body.fecha : hoyAr();
    const motivo = resultado === 'no_cerro' && MOTIVOS.includes(body.motivo) ? body.motivo : null;
    const nota = texto(body.nota, 1000);
    let nuevo = id;
    if (id) {
      await db
        .prepare(
          "UPDATE crm_cierre SET resultado = ?, tratamiento = ?, monto = ?, moneda = ?, fecha = ?, motivo = ?, nota = ?, actualizado = datetime('now') WHERE id = ?"
        )
        .bind(resultado, tratamiento, monto, moneda, fecha, motivo, nota, id)
        .run();
    } else {
      const r = await db
        .prepare(
          'INSERT INTO crm_cierre (persona_id, cliente, resultado, tratamiento, monto, moneda, fecha, motivo, nota, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id'
        )
        .bind(principal, per.cliente, resultado, tratamiento, monto, moneda, fecha, motivo, nota, acceso.usuario)
        .first();
      nuevo = r?.id;
    }
    await recalcularPersonas(db, [principal]);
    return json({ ok: true, id: nuevo });
  }
  if (ruta === 'tratamientos') {
    const cli = texto(body.cliente, 30);
    if (!propia(cli)) return prohibido();
    const lista = [...new Set((Array.isArray(body.lista) ? body.lista : []).map((x) => texto(x, 60)).filter(Boolean))].slice(0, 60);
    if (!lista.length) return json({ error: 'La lista está vacía.' }, 400);
    // Tipo de cambio manual para el ROAS ("1 USD = X" en la moneda de ventas). Vacío = la cotización del día.
    const cambio = body.cambio_manual === '' || body.cambio_manual == null ? null : Number(body.cambio_manual);
    if (cambio !== null && !(cambio > 0 && cambio < 1e7)) return json({ error: 'El tipo de cambio no es válido.' }, 400);
    await db
      .prepare("UPDATE clientes SET config = json_set(COALESCE(config, '{}'), '$.tratamientos', json(?), '$.cambio_manual', ?) WHERE slug = ?")
      .bind(JSON.stringify(lista), cambio, cli)
      .run();
    return json({ ok: true, lista, cambio_manual: cambio });
  }
  if (ruta === 'estado') {
    const id = num(body.id);
    if (!id) return json({ error: 'Falta id.' }, 400);
    if (!propia(await deCliente(id))) return prohibido();
    const estado = body.estado === null || body.estado === '' ? null : ESTADOS[body.estado] ? body.estado : undefined;
    if (estado !== undefined) await db.prepare('UPDATE crm_persona SET estado_manual = ? WHERE id = ?').bind(estado, id).run();
    if (typeof body.nota === 'string') await db.prepare('UPDATE crm_persona SET nota = ? WHERE id = ?').bind(body.nota.slice(0, 2000) || null, id).run();
    await recalcularPersonas(db, [id]);
    return json({ ok: true });
  }
  // Solo el equipo de Gravity.
  if (acceso.cliente && ['creativo', 'reconstruir'].includes(ruta)) return prohibido();
  if (ruta === 'creativo') {
    const { cliente, clave, creativo_id: cid } = body;
    if (!cliente || !clave) return json({ error: 'Faltan datos.' }, 400);
    if (cid) {
      await db
        .prepare('INSERT INTO ads_creativo (cliente, creativo_clave, creativo_id) VALUES (?, ?, ?) ON CONFLICT (cliente, creativo_clave) DO UPDATE SET creativo_id = excluded.creativo_id')
        .bind(String(cliente), String(clave).slice(0, 200), String(cid).slice(0, 40))
        .run();
    } else {
      await db.prepare('DELETE FROM ads_creativo WHERE cliente = ? AND creativo_clave = ?').bind(String(cliente), String(clave)).run();
    }
    return json({ ok: true });
  }
  if (ruta === 'reconstruir') {
    // Suma al CRM las personas de la web que falten y recalcula todos los estados (después de cambiar reglas).
    await sembrarWeb(env);
    const { results: todasP } = await db.prepare('SELECT id FROM crm_persona WHERE unida_a IS NULL').all();
    await recalcularPersonas(db, todasP.map((x) => x.id));
    return json({ ok: true, personas: todasP.length });
  }
  return empty(404);
}
