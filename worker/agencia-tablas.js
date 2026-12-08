/**
 * Lecturas nuevas del panel v2 (las usa worker/agencia.js):
 *
 *   publicaciones  tabla de publicaciones con filtros por cualquier métrica, orden y paginado (en SQL)
 *   historias      historias de Instagram (navegación: taps, salidas, siguiente)
 *   audiencia      seguidores vs. no seguidores por día y demografía de seguidores
 *   ficha          todo de un creativo: publicación orgánica, anuncios que la usan, curva de retención,
 *                  crecimiento de vistas, comparación con la mediana, palabras comentadas y el embudo
 *                  hasta cierres e ingresos
 *
 * Asistencia: la marca del panel (bot_cita.asistencia) gana sobre el no_show del bot y sobre la hora.
 */

const todas = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const una = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const J = (v) => JSON.stringify(v);
const FECHA_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const ID_RE = /^[\w:.-]{1,80}$/;

/** Una cita (fila de bot_cita) cuenta como que vino / no vino. */
export const VINO = `(asistencia = 'asistio' OR (asistencia IS NULL AND estado <> 'cancelada' AND no_show = 0 AND inicio < datetime('now')))`;
export const NO_VINO = `(asistencia = 'no_vino' OR (asistencia IS NULL AND no_show = 1))`;
/** Contacto del bot calificado: llegó a la fase `calificado` de la config del cliente (2 si no está). `b` = alias de bot_contacto. */
export const FASE_CALIFICADA = (b = 'b') =>
  `${b}.fase >= COALESCE((SELECT json_extract(k.config, '$.calificado') FROM clientes k WHERE k.slug = ${b}.cliente), 2)`;

export const CALIFICADOS = `('calificado', 'listo', 'agendado', 'cita_realizada', 'no_vino', 'cancelo', 'cliente', 'no_cerro')`;
export const AGENDADOS = `('agendado', 'cita_realizada', 'no_vino', 'cancelo', 'cliente', 'no_cerro')`;
const VINIERON = `('cita_realizada', 'cliente', 'no_cerro')`;

const porCliente = (cliente, col = 'cliente') =>
  cliente && cliente !== 'all' ? { sql: ` AND ${col} = ?`, args: [cliente] } : { sql: '', args: [] };

/* --- Publicaciones ------------------------------------------------------------------- */

/** Métricas filtrables y ordenables: nombre → expresión SQL sobre publicaciones p. */
const METRICAS_PUB = {
  vistas: 'p.vistas',
  alcance: 'p.alcance',
  likes: 'p.likes',
  comentarios: 'p.comentarios',
  compartidos: 'p.compartidos',
  guardados: 'p.guardados',
  interacciones: 'p.interacciones',
  follows: 'p.follows',
  visitas_perfil: 'p.visitas_perfil',
  ret_s: 'p.ret_ms / 1000.0',
  // % del video visto en promedio (tiempo medio ÷ duración).
  ret_pct: 'CASE WHEN p.duracion_s > 0 AND p.ret_ms IS NOT NULL THEN MIN(100.0, p.ret_ms / 10.0 / p.duracion_s) END',
  skip_rate: 'p.skip_rate',
  duracion_s: 'p.duracion_s',
  completitud: 'p.completitud',
  vistas_1d: 'p.vistas_1d',
  vistas_3d: 'p.vistas_3d',
  vistas_7d: 'p.vistas_7d',
  vistas_30d: 'p.vistas_30d',
  tasa_interaccion: 'CASE WHEN p.alcance > 0 THEN 100.0 * p.interacciones / p.alcance END',
  tasa_guardado: 'CASE WHEN p.alcance > 0 THEN 100.0 * p.guardados / p.alcance END',
  tasa_compartido: 'CASE WHEN p.alcance > 0 THEN 100.0 * p.compartidos / p.alcance END',
  tasa_comentario: 'CASE WHEN p.alcance > 0 THEN 100.0 * p.comentarios / p.alcance END',
  comentarios_bot: '(SELECT COUNT(*) FROM bot_comentario k WHERE k.cliente = p.cliente AND k.media_id = p.id)',
  anuncios: '(SELECT COUNT(*) FROM ads_anuncio a WHERE a.ig_media_id = p.id)',
  edad_d: "julianday('now') - julianday(p.fecha)",
};
const TIPOS_PUB = {
  reel: "p.plataforma = 'instagram' AND p.tipo = 'REELS'",
  carrusel: "p.media_type = 'CAROUSEL_ALBUM'",
  foto: "p.media_type = 'IMAGE'",
  feed: "p.plataforma = 'instagram' AND p.tipo = 'FEED'",
  video: "p.plataforma <> 'instagram'",
};

/** "campo:asc|desc" con campo de la lista (o fecha). */
function ordenDe(valor, metricas, defecto = 'fecha:desc') {
  const [campo, dir] = String(valor || defecto).split(':');
  const ok = campo === 'fecha' || Object.hasOwn(metricas, campo);
  return ok ? `${campo} ${dir === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, id` : 'fecha DESC, id';
}

/** Filtros min_<métrica> / max_<métrica> sobre la consulta envuelta. */
function filtrosRango(p, metricas) {
  const where = [];
  const args = [];
  for (const [k, v] of p) {
    const m = /^(min|max)_([a-z0-9_]+)$/.exec(k);
    if (!m || !Object.hasOwn(metricas, m[2]) || v === '' || !Number.isFinite(Number(v))) continue;
    where.push(`${m[2]} ${m[1] === 'min' ? '>=' : '<='} ?`);
    args.push(Number(v));
  }
  return { where, args };
}

export async function publicaciones(db, cliente, p) {
  const where = ['1 = 1'];
  const args = [];
  const c = porCliente(cliente, 'p.cliente');
  where.push('1 = 1' + c.sql);
  args.push(...c.args);
  for (const col of ['cuenta', 'plataforma']) {
    const v = p.get(col);
    if (v && /^[a-z0-9_]{1,40}$/.test(v)) {
      where.push(`p.${col} = ?`);
      args.push(v);
    }
  }
  const tipo = p.get('tipo');
  if (TIPOS_PUB[tipo]) where.push(`(${TIPOS_PUB[tipo]})`);
  if (FECHA_RE.test(p.get('desde') || '')) {
    where.push('p.fecha >= ?');
    args.push(p.get('desde'));
  }
  if (FECHA_RE.test(p.get('hasta') || '')) {
    where.push('p.fecha < ?');
    args.push(p.get('hasta'));
  }
  const q = (p.get('q') || '').trim().slice(0, 80);
  if (q) {
    where.push('(p.texto LIKE ? OR p.id = ?)');
    args.push(`%${q}%`, q);
  }
  if (p.get('anunciada') === '1') where.push('EXISTS (SELECT 1 FROM ads_anuncio a WHERE a.ig_media_id = p.id)');
  if (p.get('trial') === '1') where.push('EXISTS (SELECT 1 FROM trials t WHERE t.ig_media_id = p.id)');

  const f = filtrosRango(p, METRICAS_PUB);
  const base = `SELECT * FROM (
      SELECT p.id, p.cliente, p.cuenta, p.plataforma, p.tipo, p.media_type, p.hijos, p.fecha, p.link, substr(p.texto, 1, 240) AS texto,
        ${Object.entries(METRICAS_PUB).map(([k, e]) => `${e} AS ${k}`).join(', ')},
        (SELECT t.creativo_id FROM trials t WHERE t.ig_media_id = p.id LIMIT 1) AS trial_creativo,
        (SELECT t.titulo FROM trials t WHERE t.ig_media_id = p.id LIMIT 1) AS trial_titulo
      FROM publicaciones p WHERE ${where.join(' AND ')}
    ) WHERE 1 = 1${f.where.map((w) => ' AND ' + w).join('')}`;
  const limite = Math.min(200, Math.max(1, Number(p.get('limite')) || 50));
  const offset = Math.max(0, Number(p.get('offset')) || 0);
  const [filas, resumen] = (
    await db.batch([
      db.prepare(`${base} ORDER BY ${ordenDe(p.get('orden'), METRICAS_PUB)} LIMIT ? OFFSET ?`).bind(...args, ...f.args, limite, offset),
      db
        .prepare(
          `SELECT COUNT(*) AS total, SUM(vistas) AS vistas, SUM(alcance) AS alcance, SUM(comentarios) AS comentarios,
             SUM(compartidos) AS compartidos, SUM(guardados) AS guardados, AVG(ret_pct) AS ret_pct, AVG(skip_rate) AS skip_rate,
             AVG(tasa_interaccion) AS tasa_interaccion, SUM(comentarios_bot) AS comentarios_bot FROM (${base})`
        )
        .bind(...args, ...f.args),
    ])
  ).map((r) => r.results);
  return { total: resumen[0]?.total || 0, resumen: resumen[0] || {}, filas, offset, limite, metricas: Object.keys(METRICAS_PUB) };
}

/* --- Historias ----------------------------------------------------------------------- */

const METRICAS_HIST = {
  vistas: 'h.vistas',
  alcance: 'h.alcance',
  respuestas: 'h.respuestas',
  compartidos: 'h.compartidos',
  follows: 'h.follows',
  visitas_perfil: 'h.visitas_perfil',
  interacciones: 'h.interacciones',
  taps_adelante: 'h.taps_adelante',
  taps_atras: 'h.taps_atras',
  salidas: 'h.salidas',
  siguiente: 'h.siguiente',
  // De cada 100 que la vieron, cuántos se fueron de las historias o saltaron a la siguiente cuenta.
  tasa_salida: 'CASE WHEN h.vistas > 0 THEN 100.0 * h.salidas / h.vistas END',
  tasa_adelante: 'CASE WHEN h.vistas > 0 THEN 100.0 * h.taps_adelante / h.vistas END',
  tasa_atras: 'CASE WHEN h.vistas > 0 THEN 100.0 * h.taps_atras / h.vistas END',
};

export async function historias(db, cliente, p) {
  const c = porCliente(cliente, 'h.cliente');
  const where = ['1 = 1' + c.sql];
  const args = [...c.args];
  if (FECHA_RE.test(p.get('desde') || '')) {
    where.push('h.fecha >= ?');
    args.push(p.get('desde'));
  }
  if (FECHA_RE.test(p.get('hasta') || '')) {
    where.push('h.fecha < ?');
    args.push(p.get('hasta'));
  }
  const f = filtrosRango(p, METRICAS_HIST);
  const base = `SELECT * FROM (
      SELECT h.id, h.cliente, h.cuenta, h.fecha, h.media_type, h.link, h.actualizado,
        ${Object.entries(METRICAS_HIST).map(([k, e]) => `${e} AS ${k}`).join(', ')}
      FROM historias h WHERE ${where.join(' AND ')}) WHERE 1 = 1${f.where.map((w) => ' AND ' + w).join('')}`;
  const limite = Math.min(200, Math.max(1, Number(p.get('limite')) || 50));
  const offset = Math.max(0, Number(p.get('offset')) || 0);
  const [filas, resumen, dias] = (
    await db.batch([
      db.prepare(`${base} ORDER BY ${ordenDe(p.get('orden'), METRICAS_HIST)} LIMIT ? OFFSET ?`).bind(...args, ...f.args, limite, offset),
      db
        .prepare(
          `SELECT COUNT(*) AS total, SUM(vistas) AS vistas, SUM(respuestas) AS respuestas, SUM(follows) AS follows,
             SUM(visitas_perfil) AS visitas_perfil, AVG(tasa_salida) AS tasa_salida, AVG(tasa_adelante) AS tasa_adelante FROM (${base})`
        )
        .bind(...args, ...f.args),
      db
        .prepare(`SELECT date(fecha, '-3 hours') AS dia, COUNT(*) AS historias, SUM(vistas) AS vistas, AVG(tasa_salida) AS tasa_salida
          FROM (${base}) GROUP BY 1 ORDER BY 1`)
        .bind(...args, ...f.args),
    ])
  ).map((r) => r.results);
  return { total: resumen[0]?.total || 0, resumen: resumen[0] || {}, filas, dias, offset, limite, metricas: Object.keys(METRICAS_HIST) };
}

/* --- Audiencia: seguidores vs. no seguidores y demografía ------------------------------ */

export async function audiencia(db, cliente, { desde, hasta }) {
  const c = porCliente(cliente);
  const [dias, demo] = (
    await db.batch([
      db
        .prepare(
          `SELECT cuenta, fecha, alcance, alcance_seguidores, alcance_no_seguidores, vistas, vistas_seguidores, vistas_no_seguidores
           FROM ig_dia WHERE fecha >= date(?, '-3 hours') AND fecha <= date(?, '-3 hours')${c.sql} ORDER BY cuenta, fecha`
        )
        .bind(desde, hasta, ...c.args),
      // La última foto de la demografía de cada cuenta.
      db
        .prepare(
          `SELECT d.cuenta, d.fecha, d.dimension, d.valor, d.cantidad FROM ig_demografia d
           WHERE d.fecha = (SELECT MAX(fecha) FROM ig_demografia x WHERE x.cuenta = d.cuenta)${porCliente(cliente, 'd.cliente').sql}
           ORDER BY d.cuenta, d.dimension, d.cantidad DESC`
        )
        .bind(...c.args),
    ])
  ).map((r) => r.results);
  return { dias, demografia: demo };
}

/* --- Ficha de un creativo ------------------------------------------------------------- */

const mediana = (v) => {
  const x = v.filter((n) => n != null && Number.isFinite(n)).sort((a, b) => a - b);
  if (!x.length) return null;
  const m = Math.floor(x.length / 2);
  return x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2;
};

/** Segundo de cada punto de video_play_curve_actions de Meta: 0 a 15 de a uno, después tramos. */
/**
 * Cuántas unidades de la moneda de ventas vale 1 de la moneda de los anuncios, para el ROAS.
 * Primero el tipo de cambio manual del cliente (config.cambio_manual, "1 USD = X"); si no, la
 * cotización del día (config.cambio.por_usd, la actualiza el cron con actualizarCambio).
 */
export function tasaCambio(config, de, a) {
  if (!de || !a) return null;
  if (de === a) return 1;
  const manual = Number(config?.cambio_manual);
  if (manual > 0) return manual;
  const p = config?.cambio?.por_usd || {};
  return p[de] > 0 && p[a] > 0 ? p[a] / p[de] : null;
}
/** Cómo se pasó la plata a la moneda de ventas (para mostrarlo al lado del ROAS). */
export function infoCambio(config, de, a) {
  const tasa = tasaCambio(config, de, a);
  if (!tasa || tasa === 1) return null;
  return { de, a, tasa, manual: Number(config?.cambio_manual) > 0, fecha: Number(config?.cambio_manual) > 0 ? null : config?.cambio?.fecha || null };
}

/** Cron diario: cotización del dólar (open.er-api.com, sin clave) en el config de cada cliente con moneda de ventas. */
export async function actualizarCambio(db) {
  const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(10000) });
  const d = await r.json().catch(() => null);
  if (!r.ok || d?.result !== 'success' || !d.rates) throw new Error('cotización ' + r.status);
  const clientes = (await db.prepare("SELECT slug, moneda, json_extract(config, '$.moneda_ventas') AS mv FROM clientes").all()).results;
  const fecha = new Date().toISOString().slice(0, 10);
  const stmts = [];
  for (const c of clientes) {
    const monedas = [...new Set(['USD', c.moneda, c.mv].filter((m) => /^[A-Z]{3}$/.test(m || '') && d.rates[m] > 0))];
    if (!c.mv || monedas.length < 2) continue;
    const cambio = { fecha, fuente: 'open.er-api.com', por_usd: Object.fromEntries(monedas.map((m) => [m, d.rates[m]])) };
    stmts.push(db.prepare("UPDATE clientes SET config = json_set(COALESCE(config, '{}'), '$.cambio', json(?)) WHERE slug = ?").bind(JSON.stringify(cambio), c.slug));
  }
  if (stmts.length) await db.batch(stmts);
  return stmts.length;
}

export const TRAMOS_CURVA = [...Array.from({ length: 16 }, (_, i) => i), 20, 25, 30, 40, 50, 60];

const SELECT_PUB = `SELECT p.*, ${['ret_pct', 'tasa_interaccion', 'tasa_guardado', 'tasa_compartido', 'tasa_comentario', 'comentarios_bot']
  .map((k) => `${METRICAS_PUB[k]} AS ${k}`)
  .join(', ')} FROM publicaciones p`;

/**
 * tipo=publicacion&id=<media id> | tipo=anuncio&id=<ad id> | tipo=creativo&id=<id de Notion>
 * Junta las publicaciones y los anuncios del mismo creativo y arma todo sobre ese conjunto.
 */
export async function ficha(db, cliente, p) {
  const tipo = p.get('tipo');
  const id = String(p.get('id') || '');
  if (!ID_RE.test(id) || !['publicacion', 'anuncio', 'creativo'].includes(tipo)) return { error: 'Falta tipo o id.' };

  let medias = [];
  let ads = [];
  let creativo = null;
  let cli = null;
  if (tipo === 'publicacion') {
    const r = await una(db, 'SELECT cliente FROM publicaciones WHERE id = ?', id);
    if (!r) return { error: 'No existe.' };
    cli = r.cliente;
    medias = [id];
    ads = (await todas(db, 'SELECT ad_id FROM ads_anuncio WHERE ig_media_id = ?', id)).map((x) => x.ad_id);
    const t = await una(db, 'SELECT creativo_id FROM trials WHERE ig_media_id = ? AND creativo_id IS NOT NULL LIMIT 1', id);
    if (t) creativo = await una(db, 'SELECT * FROM creativos WHERE id = ?', t.creativo_id);
  } else if (tipo === 'anuncio') {
    const r = (await una(db, 'SELECT cliente, ig_media_id FROM ads_anuncio WHERE ad_id = ?', id)) || (await una(db, 'SELECT cliente, NULL AS ig_media_id FROM ads_dia WHERE ad_id = ? LIMIT 1', id));
    if (!r) return { error: 'No existe.' };
    cli = r.cliente;
    ads = [id];
    if (r.ig_media_id) medias = [r.ig_media_id];
  } else {
    creativo = await una(db, 'SELECT * FROM creativos WHERE id = ?', id);
    if (!creativo) return { error: 'No existe.' };
    cli = creativo.cliente;
    medias = (await todas(db, 'SELECT ig_media_id FROM trials WHERE creativo_id = ? AND ig_media_id IS NOT NULL', id)).map((x) => x.ig_media_id);
    // Anuncios del creativo: por el enlace manual o por el nombre normalizado (igual que la vista Anuncios).
    ads = (
      await todas(
        db,
        `SELECT DISTINCT a.ad_id FROM ads_dia a WHERE a.cliente = ? AND (
           a.creativo_clave IN (SELECT creativo_clave FROM ads_creativo WHERE cliente = ? AND creativo_id = ?)
           OR (a.creativo_clave = ? AND NOT EXISTS (SELECT 1 FROM ads_creativo m WHERE m.cliente = a.cliente AND m.creativo_clave = a.creativo_clave)))`,
        cli, cli, id, creativo.clave
      )
    ).map((x) => x.ad_id);
  }
  if (cliente !== 'all' && cli !== cliente) return { error: 'No existe.' };
  if (medias.length) {
    // Los anuncios que usan cualquiera de esas publicaciones.
    const mas = await todas(db, 'SELECT ad_id FROM ads_anuncio WHERE ig_media_id IN (SELECT value FROM json_each(?))', J(medias));
    ads = [...new Set([...ads, ...mas.map((x) => x.ad_id)])];
  }
  const M = J(medias);
  const A = J(ads);

  const [pubs, serie, adsTot, adsDias, curvas, adsDatos, botAds, trials, palabras, cfg, webAds] = (
    await db.batch([
      db.prepare(`${SELECT_PUB} WHERE p.id IN (SELECT value FROM json_each(?)) ORDER BY p.fecha`).bind(M),
      db.prepare('SELECT * FROM publicacion_dia WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id, fecha').bind(M),
      db
        .prepare(
          `SELECT ad_id, MAX(nombre) AS nombre, MAX(campana) AS campana, MAX(conjunto) AS conjunto, MAX(objetivo) AS objetivo,
             MIN(fecha) AS desde, MAX(fecha) AS hasta, SUM(gasto) AS gasto, SUM(impresiones) AS impresiones, SUM(resultados) AS resultados,
             MAX(tipo_resultado) AS tipo_resultado, SUM(clics) AS clics, SUM(plays3s) AS plays3s, SUM(p25) AS p25, SUM(p50) AS p50,
             SUM(p75) AS p75, SUM(p95) AS p95, SUM(p100) AS p100, SUM(thruplays) AS thruplays, SUM(leads) AS leads, SUM(mensajes) AS mensajes,
             SUM(tiempo_medio_s * plays3s) / NULLIF(SUM(CASE WHEN tiempo_medio_s IS NOT NULL THEN plays3s END), 0) AS tiempo_medio_s,
             MAX(moneda) AS moneda,
             (SELECT rank_calidad FROM ads_dia x WHERE x.ad_id = a.ad_id AND rank_calidad IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS rank_calidad,
             (SELECT rank_interaccion FROM ads_dia x WHERE x.ad_id = a.ad_id AND rank_interaccion IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS rank_interaccion,
             (SELECT rank_conversion FROM ads_dia x WHERE x.ad_id = a.ad_id AND rank_conversion IS NOT NULL ORDER BY fecha DESC LIMIT 1) AS rank_conversion
           FROM ads_dia a WHERE ad_id IN (SELECT value FROM json_each(?)) GROUP BY ad_id ORDER BY gasto DESC`
        )
        .bind(A),
      db
        .prepare(
          `SELECT fecha, SUM(gasto) AS gasto, SUM(impresiones) AS impresiones, SUM(resultados) AS resultados, SUM(plays3s) AS plays3s,
             SUM(thruplays) AS thruplays, SUM(clics) AS clics
           FROM ads_dia WHERE ad_id IN (SELECT value FROM json_each(?)) GROUP BY fecha ORDER BY fecha`
        )
        .bind(A),
      db.prepare('SELECT * FROM ads_curva WHERE ad_id IN (SELECT value FROM json_each(?))').bind(A),
      db.prepare('SELECT * FROM ads_anuncio WHERE ad_id IN (SELECT value FROM json_each(?))').bind(A),
      db
        .prepare(
          `SELECT anuncio_id, COUNT(*) AS conversaciones, SUM(${FASE_CALIFICADA('bot_contacto')}) AS calificados, SUM(agendada_at IS NOT NULL) AS agendados
           FROM bot_contacto WHERE cliente = ? AND anuncio_id IN (SELECT value FROM json_each(?)) GROUP BY anuncio_id`
        )
        .bind(cli, A),
      db
        .prepare(
          `SELECT t.*, k.titulo AS creativo, k.url AS creativo_url FROM trials t LEFT JOIN creativos k ON k.id = t.creativo_id
           WHERE t.ig_media_id IN (SELECT value FROM json_each(?)) OR (? IS NOT NULL AND t.creativo_id = ?)
           ORDER BY COALESCE(t.publicado, '') DESC LIMIT 50`
        )
        .bind(M, creativo?.id || null, creativo?.id || null),
      db
        .prepare(
          `WITH k AS (SELECT k.palabra, COALESCE(k.igsid, k.usuario, k.comment_id) AS quien,
               (SELECT COALESCE(pp.estado_manual, pp.estado) FROM crm_identidad i JOIN crm_persona pp ON pp.id = i.persona_id
                WHERE i.cliente = k.cliente AND ((i.tipo = 'bot' AND i.valor = 'ig:' || k.igsid) OR (i.tipo = 'igu' AND i.valor = k.usuario)) LIMIT 1) AS estado
             FROM bot_comentario k WHERE k.cliente = ? AND k.media_id IN (SELECT value FROM json_each(?)))
           SELECT palabra, COUNT(*) AS comentarios, COUNT(DISTINCT quien) AS personas,
             COUNT(DISTINCT CASE WHEN estado IN ${CALIFICADOS} THEN quien END) AS calificados,
             COUNT(DISTINCT CASE WHEN estado IN ${AGENDADOS} THEN quien END) AS agendados
           FROM k GROUP BY palabra ORDER BY personas DESC LIMIT 20`
        )
        .bind(cli, M),
      db.prepare('SELECT config, moneda FROM clientes WHERE slug = ?').bind(cli),
      // Personas que entraron a la web desde cada anuncio (atribución en crm_persona).
      db
        .prepare(
          'SELECT anuncio_id, COUNT(*) AS web FROM crm_persona WHERE cliente = ? AND unida_a IS NULL AND anuncio_origen = ? AND anuncio_id IN (SELECT value FROM json_each(?)) GROUP BY anuncio_id'
        )
        .bind(cli, 'web', A),
    ])
  ).map((r) => r.results);

  // Personas que llegaron por este creativo: comentaron alguna de sus publicaciones o escribieron desde alguno de sus anuncios.
  const idsSql = `WITH ids AS (
      SELECT i.persona_id AS pid FROM bot_comentario k JOIN crm_identidad i ON i.cliente = k.cliente
        AND ((i.tipo = 'bot' AND i.valor = 'ig:' || k.igsid) OR (i.tipo = 'igu' AND i.valor = k.usuario))
        WHERE k.cliente = ? AND k.media_id IN (SELECT value FROM json_each(?))
      UNION
      SELECT i.persona_id FROM bot_contacto b JOIN crm_identidad i ON i.cliente = b.cliente AND i.tipo = 'bot' AND i.valor = b.contacto
        WHERE b.cliente = ? AND b.anuncio_id IN (SELECT value FROM json_each(?))
      UNION
      -- Entraron a la web desde el anuncio (atribución precalculada en crm_persona).
      SELECT id FROM crm_persona WHERE cliente = ? AND anuncio_id IN (SELECT value FROM json_each(?))
    ), per AS (SELECT DISTINCT COALESCE(x.unida_a, x.id) AS pid FROM ids JOIN crm_persona x ON x.id = ids.pid)`;
  const CIERRES_DE = `FROM crm_cierre z JOIN crm_persona zp ON zp.id = z.persona_id WHERE COALESCE(zp.unida_a, zp.id)`;
  const [embudoR, personas] = (
    await db.batch([
      db
        .prepare(
          `${idsSql} SELECT COUNT(*) AS personas,
             SUM(p.anuncio_origen = 'web' AND p.anuncio_id IN (SELECT value FROM json_each(?))) AS web,
             SUM(COALESCE(p.estado_manual, p.estado) IN ${CALIFICADOS}) AS calificados,
             SUM(COALESCE(p.estado_manual, p.estado) IN ${AGENDADOS}) AS agendados,
             SUM(COALESCE(p.estado_manual, p.estado) IN ${VINIERON}) AS asistieron,
             SUM(EXISTS (SELECT 1 ${CIERRES_DE} = p.id AND z.resultado = 'cerro')) AS cierres,
             (SELECT SUM(z.monto) ${CIERRES_DE} IN (SELECT pid FROM per) AND z.resultado = 'cerro') AS ingresos
           FROM per JOIN crm_persona p ON p.id = per.pid`
        )
        .bind(cli, M, cli, A, cli, A, A),
      db
        .prepare(
          `${idsSql} SELECT p.id, p.nombre, COALESCE(p.estado_manual, p.estado) AS estado, p.ultima_actividad, p.anuncio_origen,
             (SELECT group_concat(z.tratamiento, ', ') ${CIERRES_DE} = p.id AND z.resultado = 'cerro') AS tratamientos,
             (SELECT SUM(z.monto) ${CIERRES_DE} = p.id AND z.resultado = 'cerro') AS monto
           FROM per JOIN crm_persona p ON p.id = per.pid ORDER BY (monto IS NULL), p.ultima_actividad DESC LIMIT 60`
        )
        .bind(cli, M, cli, A, cli, A),
    ])
  ).map((r) => r.results);

  // Comparación con la mediana de la cuenta: publicaciones del mismo tipo de los 90 días anteriores.
  let comparacion = null;
  const principal = pubs[0];
  if (principal) {
    const otras = await todas(
      db,
      `${SELECT_PUB} WHERE p.cuenta = ? AND p.tipo = ? AND p.id <> ? AND p.fecha >= datetime(?, '-90 days') AND p.fecha < ?`,
      principal.cuenta, principal.tipo, principal.id, principal.fecha, principal.fecha
    );
    const claves = ['vistas', 'alcance', 'likes', 'comentarios', 'compartidos', 'guardados', 'follows', 'ret_ms', 'ret_pct', 'skip_rate',
      'tasa_interaccion', 'tasa_guardado', 'tasa_compartido', 'vistas_1d', 'vistas_3d', 'vistas_7d', 'vistas_30d'];
    comparacion = { base: otras.length, mediana: Object.fromEntries(claves.map((k) => [k, mediana(otras.map((o) => o[k]))])) };
  }

  const config = JSON.parse(cfg[0]?.config || '{}');
  const cfgCliente = cfg[0];
  const anuncios = adsTot.map((a) => {
    const b = botAds.find((x) => x.anuncio_id === a.ad_id) || {};
    const w = webAds.find((x) => x.anuncio_id === a.ad_id);
    const d = adsDatos.find((x) => x.ad_id === a.ad_id) || {};
    return {
      ...a,
      ...b,
      web: w?.web || 0,
      ig_media_id: d.ig_media_id || null,
      permalink: d.permalink || null,
      texto: d.texto || null,
      estado: d.estado || null,
      duracion_s: d.duracion_s || null,
      cpr: a.resultados ? a.gasto / a.resultados : null,
      hook: a.impresiones ? a.plays3s / a.impresiones : null,
      hold: a.plays3s ? (a.thruplays ?? a.p100) / a.plays3s : null,
      ctr: a.impresiones ? a.clics / a.impresiones : null,
      cpm: a.impresiones ? (a.gasto / a.impresiones) * 1000 : null,
    };
  });
  for (const d of adsDatos) if (!anuncios.some((a) => a.ad_id === d.ad_id)) anuncios.push({ ...d });

  // Curva: la del anuncio con más reproducciones que la tenga.
  const conCurva = curvas
    .map((c) => ({ ...c, curva: c.curva ? JSON.parse(c.curva) : null }))
    .sort((a, b) => (b.plays3s || 0) - (a.plays3s || 0));
  const elegida = conCurva.find((c) => Array.isArray(c.curva) && c.curva.length) || conCurva[0] || null;
  const dur = elegida && (adsDatos.find((x) => x.ad_id === elegida.ad_id)?.duracion_s || principal?.duracion_s);

  const e = embudoR[0] || {};
  const tot = anuncios.reduce(
    (s, a) => {
      for (const k of ['gasto', 'impresiones', 'plays3s', 'p25', 'p50', 'p75', 'p95', 'p100', 'thruplays', 'clics', 'resultados', 'conversaciones', 'agendados'])
        s[k] = (s[k] || 0) + (a[k] || 0);
      return s;
    },
    {}
  );
  const moneda = anuncios.find((a) => a.moneda)?.moneda || null;
  const monedaAds = moneda || cfgCliente?.moneda || null;
  const tasa = tasaCambio(config, monedaAds, config.moneda_ventas);
  return {
    tipo,
    id,
    cliente: cli,
    creativo,
    publicaciones: pubs,
    serie,
    comparacion,
    anuncios,
    curva: elegida
      ? { ad_id: elegida.ad_id, puntos: elegida.curva, tramos: TRAMOS_CURVA, duracion_s: dur || null,
          plays3s: elegida.plays3s, p25: elegida.p25, p50: elegida.p50, p75: elegida.p75, p95: elegida.p95, p100: elegida.p100,
          thruplays: elegida.thruplays, tiempo_medio_s: elegida.tiempo_medio_s, impresiones: elegida.impresiones }
      : null,
    curvas: conCurva.map((c) => ({ ad_id: c.ad_id, puntos: c.curva, plays3s: c.plays3s })),
    ads_dias: adsDias,
    trials,
    palabras,
    personas,
    embudo: {
      impresiones: tot.impresiones || null,
      plays3s: tot.plays3s || null,
      p25: tot.p25 || null,
      p50: tot.p50 || null,
      p75: tot.p75 || null,
      p100: tot.p100 || null,
      clics: tot.clics || null,
      vistas: pubs.reduce((s, x) => s + (x.vistas || 0), 0) || null,
      personas: e.personas || 0,
      web: e.web || 0,
      conversaciones_ads: tot.conversaciones || 0,
      calificados: e.calificados || 0,
      agendados: e.agendados || 0,
      asistieron: e.asistieron || 0,
      cierres: e.cierres || 0,
      ingresos: e.ingresos || 0,
      gasto: tot.gasto || 0,
      moneda_ads: monedaAds,
      moneda_ventas: config.moneda_ventas || null,
      costo_cierre: tot.gasto && e.cierres ? tot.gasto / e.cierres : null,
      roas: tot.gasto && e.ingresos && tasa ? e.ingresos / (tot.gasto * tasa) : null,
      cambio: infoCambio(config, monedaAds, config.moneda_ventas),
    },
  };
}
