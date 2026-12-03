/**
 * Ingesta del super panel (/admin/). Los datos de afuera llegan empujados acá,
 * con el header X-Ingesta-Key igual al secret INGESTA_KEY:
 *
 *   GET  /api/ingesta/cursor   hasta dónde llegó cada sincronización del bot (n8n pide desde ahí)
 *   POST /api/ingesta/bot      { tipo, filas, cursor? }  n8n del servidor, cada 10 min
 *   POST /api/ingesta/social   { tipo, filas }           repo de publicación, una vez por día
 *
 * Todo es upsert: mandar dos veces la misma tanda no duplica nada. Después de
 * cada tanda del bot se actualizan las personas del CRM que tocó (crm.js).
 */
import { empty, json } from './util.js';
import { mismaClave } from './recurso/admin.js';
import { vincularBot, vincularCitas, unificarPendientes, sembrarWeb } from './crm.js';

const MAX_BODY = 1_500_000;
const MAX_FILAS = 2000;
const CLIENTES = new Set(['gravity', 'caro', 'guille']);

/* --- Helpers ------------------------------------------------------------------ */

const s = (v, max = 300) => (v == null || v === '' ? null : String(v).slice(0, max));
const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const i = (v) => (n(v) == null ? null : Math.round(Number(v)));
/** Fecha ISO o "YYYY-MM-DD HH:MM:SS" → "YYYY-MM-DD HH:MM:SS" (UTC), o null. */
function f(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace('T', ' ').slice(0, 19);
}
const dia = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
const cliente = (v) => (v === 'guillermo' ? 'guille' : CLIENTES.has(v) ? v : null);
const arr = (v) => JSON.stringify(Array.isArray(v) ? v.map((x) => String(x).slice(0, 60)).slice(0, 60) : []);

/**
 * Nombre de anuncio o título de creativo → clave para cruzarlos:
 * sin "AD01 - ", sin " - Copia", minúsculas, sin tildes ni signos.
 */
export function claveCreativo(nombre) {
  return String(nombre || '')
    .replace(/^\s*AD\s*\d+\s*[-–:]\s*/i, '')
    .replace(/(\s*[-–]\s*copia(\s*\d+)?)+\s*$/i, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Ejecuta sentencias en tandas de 200: cada db.batch cuenta como una sola consulta para el límite de D1 por pedido. */
async function enTandas(db, stmts) {
  for (let k = 0; k < stmts.length; k += 200) await db.batch(stmts.slice(k, k + 200));
}

async function marcar(db, clave, filas, cursor) {
  await db
    .prepare(
      `INSERT INTO ingestas (clave, ultima, cursor, filas) VALUES (?, datetime('now'), ?, ?)
       ON CONFLICT (clave) DO UPDATE SET ultima = datetime('now'), filas = ingestas.filas + excluded.filas,
         cursor = COALESCE(excluded.cursor, ingestas.cursor)`
    )
    .bind(clave, cursor ?? null, filas)
    .run();
}

/* --- Ruteo -------------------------------------------------------------------- */

export async function ingesta(request, env, ctx, url) {
  if (!env.INGESTA_KEY || !mismaClave(request.headers.get('X-Ingesta-Key') || '', env.INGESTA_KEY))
    return json({ error: 'Clave incorrecta.' }, 401);
  if (!env.DB) return json({ error: 'Sin base.' }, 500);
  const ruta = url.pathname.slice('/api/ingesta/'.length);

  if (ruta === 'cursor' && request.method === 'GET') {
    const { results } = await env.DB.prepare("SELECT clave, cursor FROM ingestas WHERE clave LIKE 'bot:%'").all();
    const cursor = {};
    for (const r of results) cursor[r.clave.slice(4)] = r.cursor;
    return json({ cursor });
  }

  if (request.method !== 'POST') return empty(405);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'Tanda demasiado grande.' }, 400);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: 'JSON inválido.' }, 400);
  }
  const filas = Array.isArray(body?.filas) ? body.filas : null;
  if (!filas || filas.length > MAX_FILAS) return json({ error: 'Faltan filas o son demasiadas.' }, 400);
  const tipo = String(body.tipo || '');

  const tabla = ruta === 'bot' ? BOT : ruta === 'social' ? SOCIAL : null;
  if (!tabla || !tabla[tipo]) return json({ error: 'Tipo desconocido.' }, 400);

  const tocados = await tabla[tipo](env.DB, filas.filter((x) => x && typeof x === 'object'));
  const cursor = body.cursor != null ? String(body.cursor).slice(0, 40) : null;
  await marcar(env.DB, `${ruta}:${tipo}`, filas.length, cursor);

  // CRM: crear o actualizar a las personas que tocó esta tanda.
  if (tocados?.length) {
    await sembrarWeb(env);
    await vincularBot(env, tocados);
    // La unificación con IA recorre el CRM entero: como mucho una vez cada 30 minutos
    // (antes corría en cada tanda, ~600 veces por día, y se comía el límite de lecturas de D1).
    const toca = await env.DB.prepare(
      `INSERT INTO ingestas (clave, ultima, filas) VALUES ('crm:unificar', datetime('now'), 0)
       ON CONFLICT (clave) DO UPDATE SET ultima = excluded.ultima WHERE ingestas.ultima < datetime('now', '-30 minutes')
       RETURNING clave`
    ).first();
    if (toca) ctx.waitUntil(unificarPendientes(env).catch((e) => console.log('unificar', e?.message)));
  }
  return json({ ok: true, n: filas.length });
}

/* --- Bot ---------------------------------------------------------------------- */

// Fases de texto del bot de Gravity → número (mismo orden que clientes.config.fases).
const FASE_GRAVITY = { nuevo: 0, problema: 1, problema_otro: 1, intentos: 2, fuente: 3, instagram: 4, fin: 5 };

const UPSERT_CONTACTO = `
INSERT INTO bot_contacto (cliente, contacto, canal, nombre, origen, fase, fase_txt, modo, etiquetas,
  anuncio_id, anuncio_texto, agendada_at, cita_estado, cita_inicio, servicio, web_id, conversacion_id,
  datos, creado, actualizado, ultimo_cliente_at, ultimo_bot_at, ultimo_humano_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '[]'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (cliente, contacto) DO UPDATE SET
  canal = excluded.canal, nombre = COALESCE(excluded.nombre, bot_contacto.nombre), origen = excluded.origen,
  fase = excluded.fase, fase_txt = excluded.fase_txt, modo = excluded.modo,
  etiquetas = CASE WHEN ? THEN excluded.etiquetas ELSE bot_contacto.etiquetas END,
  anuncio_id = COALESCE(excluded.anuncio_id, bot_contacto.anuncio_id),
  anuncio_texto = COALESCE(excluded.anuncio_texto, bot_contacto.anuncio_texto),
  agendada_at = COALESCE(excluded.agendada_at, bot_contacto.agendada_at),
  cita_estado = excluded.cita_estado, cita_inicio = excluded.cita_inicio, servicio = excluded.servicio,
  web_id = COALESCE(excluded.web_id, bot_contacto.web_id), conversacion_id = excluded.conversacion_id,
  datos = excluded.datos, creado = excluded.creado, actualizado = excluded.actualizado,
  ultimo_cliente_at = excluded.ultimo_cliente_at, ultimo_bot_at = excluded.ultimo_bot_at,
  ultimo_humano_at = excluded.ultimo_humano_at`;

function contactoStmt(db, cli, r, { fase, faseTxt, etiquetas }) {
  const contacto = s(r.contacto, 80);
  return db.prepare(UPSERT_CONTACTO).bind(
    cli, contacto, contacto.startsWith('ig:') ? 'ig' : 'wa',
    s(r.nombre_completo || r.nombre, 120), s(r.origen, 40), fase, faseTxt, s(r.modo, 20),
    etiquetas, s(r.anuncio_id, 40), s(r.anuncio_texto, 200), f(r.agendada_at),
    s(r.cita_estado, 20), f(r.cita_inicio), s(r.servicio, 40), s(r.web_id, 20), i(r.conversacion_id),
    JSON.stringify(r.datos && typeof r.datos === 'object' ? r.datos : {}).slice(0, 4000),
    f(r.creado_at), f(r.actualizado_at), f(r.ultimo_cliente_at), f(r.ultimo_bot_at),
    f(r.ultimo_humano_at || r.humano_at),
    etiquetas != null ? 1 : 0
  );
}

const BOT = {
  /** bot_contactos de Caro y Guille (y los que se sumen con la tabla compartida). */
  async contactos(db, filas) {
    const ok = filas.filter((r) => cliente(r.cliente) && r.contacto);
    await enTandas(
      db,
      ok.map((r) =>
        contactoStmt(db, cliente(r.cliente), r, {
          fase: Math.max(0, Math.min(9, i(r.fase) ?? 0)),
          faseTxt: null,
          etiquetas: arr(r.etiquetas),
        })
      )
    );
    return ok.map((r) => ({ cliente: cliente(r.cliente), contacto: String(r.contacto) }));
  },

  /** contactos del bot de Gravity (fase en texto; las etiquetas llegan aparte desde Chatwoot). */
  async gravity(db, filas) {
    const ok = filas.filter((r) => r.contacto);
    await enTandas(
      db,
      ok.map((r) =>
        contactoStmt(db, 'gravity', r, {
          fase: FASE_GRAVITY[r.fase] ?? 0,
          faseTxt: s(r.fase, 30),
          etiquetas: null,
        })
      )
    );
    return ok.map((r) => ({ cliente: 'gravity', contacto: String(r.contacto) }));
  },

  /** Etiquetas de las conversaciones de Gravity (Chatwoot, cuenta 2). Solo escribe si cambiaron. */
  async etiquetas_gravity(db, filas) {
    const ok = filas.filter((r) => i(r.conversacion_id));
    await enTandas(
      db,
      ok.map((r) => {
        const e = arr(r.etiquetas);
        return db
          .prepare("UPDATE bot_contacto SET etiquetas = ? WHERE cliente = 'gravity' AND conversacion_id = ? AND etiquetas <> ?")
          .bind(e, i(r.conversacion_id), e);
      })
    );
    return [];
  },

  /** Usuario y nombre de Instagram de los contactos "ig:<id>" (contactos de Chatwoot). */
  async ig(db, filas) {
    const ok = filas.filter((r) => String(r.contacto || '').startsWith('ig:'));
    await enTandas(
      db,
      ok.map((r) =>
        db
          .prepare(
            `UPDATE bot_contacto SET usuario_ig = COALESCE(?, usuario_ig), nombre = COALESCE(nombre, ?)
             WHERE contacto = ? AND (usuario_ig IS NOT ? OR nombre IS NULL)`
          )
          .bind(s(r.usuario, 60), s(r.nombre, 120), s(r.contacto, 80), s(r.usuario, 60))
      )
    );
    const { results } = ok.length
      ? await db
          .prepare(`SELECT cliente, contacto FROM bot_contacto WHERE contacto IN (${ok.map(() => '?').join(',')})`)
          .bind(...ok.map((r) => s(r.contacto, 80)))
          .all()
      : { results: [] };
    return results;
  },

  /** Citas del bot (bot_citas). */
  async citas(db, filas) {
    const ok = filas.filter((r) => cliente(r.cliente) && r.id != null);
    const stmts = [];
    for (const r of ok) {
      const cli = cliente(r.cliente);
      stmts.push(
        db
          .prepare(
            `INSERT INTO bot_cita (cliente, id, contacto, tipo, origen, sede, estado, inicio, creado, no_show, pago_estado)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (cliente, id) DO UPDATE SET contacto = excluded.contacto, tipo = excluded.tipo,
               origen = excluded.origen, sede = excluded.sede, estado = excluded.estado, inicio = excluded.inicio,
               no_show = excluded.no_show, pago_estado = excluded.pago_estado`
          )
          .bind(
            cli, String(r.id), s(r.contacto, 80), s(r.tipo, 30), s(r.origen, 30), s(r.sede, 30), s(r.estado, 30),
            f(r.inicio), f(r.creado_at), r.no_show ? 1 : 0, s(r.pago_estado, 20)
          )
      );
      // Si el contacto no tenía fecha de agenda, la cita la marca.
      if (r.contacto && r.estado !== 'cancelada')
        stmts.push(
          db
            .prepare('UPDATE bot_contacto SET agendada_at = ? WHERE cliente = ? AND contacto = ? AND agendada_at IS NULL')
            .bind(f(r.creado_at), cli, s(r.contacto, 80))
        );
    }
    await enTandas(db, stmts);
    for (const cli of new Set(ok.map((r) => cliente(r.cliente)))) await vincularCitas(db, cli, ok.filter((r) => cliente(r.cliente) === cli).map((r) => String(r.id)));
    return ok.filter((r) => r.contacto).map((r) => ({ cliente: cliente(r.cliente), contacto: String(r.contacto) }));
  },

  /** Reservas de Calendly de Gravity (calendly_reservas). */
  async calendly(db, filas) {
    const ok = filas.filter((r) => r.id);
    const stmts = [];
    for (const r of ok) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO bot_cita (cliente, id, contacto, tipo, origen, estado, inicio, creado, nombre, telefono)
             VALUES ('gravity', ?, ?, 'llamada', 'calendly', 'reservada', ?, ?, ?, ?)
             ON CONFLICT (cliente, id) DO UPDATE SET contacto = COALESCE(excluded.contacto, bot_cita.contacto),
               inicio = excluded.inicio, nombre = excluded.nombre, telefono = excluded.telefono`
          )
          .bind(s(r.id, 200), s(r.contacto, 80), f(r.inicio), f(r.reservada_at || r.creado_at), s(r.nombre, 120), s(r.telefono, 40))
      );
      if (r.contacto)
        stmts.push(
          db
            .prepare("UPDATE bot_contacto SET agendada_at = ? WHERE cliente = 'gravity' AND contacto = ? AND agendada_at IS NULL")
            .bind(f(r.reservada_at || r.creado_at), s(r.contacto, 80))
        );
    }
    await enTandas(db, stmts);
    await vincularCitas(db, 'gravity', ok.map((r) => s(r.id, 200)));
    return ok.filter((r) => r.contacto).map((r) => ({ cliente: 'gravity', contacto: String(r.contacto) }));
  },

  /** bot_eventos (cambios de fase, etiquetas, agenda, pases). Sin textos de la charla. */
  async eventos(db, filas) {
    const ok = filas.filter((r) => cliente(r.cliente) && i(r.id) && r.contacto && r.tipo);
    await enTandas(
      db,
      ok.map((r) => {
        const det = r.detalle && typeof r.detalle === 'object' ? { ...r.detalle } : {};
        delete det.texto;
        delete det.error;
        return db
          .prepare('INSERT OR IGNORE INTO bot_evento (id, cliente, contacto, tipo, detalle, at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(i(r.id), cliente(r.cliente), s(r.contacto, 80), s(r.tipo, 40), JSON.stringify(det).slice(0, 1000), f(r.at));
      })
    );
    return [];
  },

  /** Comentarios de Instagram respondidos con DM automático (bot_comentarios). */
  async comentarios(db, filas) {
    const palabra = (t) =>
      String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || null;
    const usuario = (u) => String(u || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40) || null;
    await enTandas(
      db,
      filas
        .filter((r) => r.comment_id && cliente(r.cliente))
        .map((r) =>
          db
            .prepare(
              `INSERT INTO bot_comentario (comment_id, cliente, media_id, usuario, igsid, palabra, dm_enviado, comentado_at, creado)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (comment_id) DO UPDATE SET igsid = COALESCE(excluded.igsid, bot_comentario.igsid),
                 dm_enviado = excluded.dm_enviado`
            )
            .bind(s(r.comment_id, 60), cliente(r.cliente), s(r.media_id, 60), usuario(r.usuario), s(r.igsid, 60),
              palabra(r.texto), r.dm_enviado ? 1 : 0, f(r.comentado_at || r.creado_at), f(r.creado_at))
        )
    );
    return [];
  },

  /** Nombres de los anuncios (tabla anuncios del servidor). */
  async anuncios(db, filas) {
    await enTandas(
      db,
      filas
        .filter((r) => r.anuncio_id)
        .map((r) =>
          db
            .prepare(
              `INSERT INTO bot_anuncio (anuncio_id, nombre, campana) VALUES (?, ?, ?)
               ON CONFLICT (anuncio_id) DO UPDATE SET nombre = excluded.nombre, campana = excluded.campana`
            )
            .bind(s(r.anuncio_id, 40), s(r.nombre, 200), s(r.campana, 200))
        )
    );
    return [];
  },
};

/* --- Redes y anuncios ----------------------------------------------------------- */

const SOCIAL = {
  async ig_dia(db, filas) {
    await enTandas(
      db,
      filas
        .filter((r) => cliente(r.cliente) && r.cuenta && dia(r.fecha))
        .map((r) =>
          db
            .prepare(
              `INSERT INTO ig_dia (cliente, cuenta, fecha, seguidores, alcance, vistas, cuentas_interactuaron,
                 interacciones, visitas_perfil, clics_web, seguidores_nuevos)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (cuenta, fecha) DO UPDATE SET
                 seguidores = COALESCE(excluded.seguidores, ig_dia.seguidores),
                 alcance = COALESCE(excluded.alcance, ig_dia.alcance), vistas = COALESCE(excluded.vistas, ig_dia.vistas),
                 cuentas_interactuaron = COALESCE(excluded.cuentas_interactuaron, ig_dia.cuentas_interactuaron),
                 interacciones = COALESCE(excluded.interacciones, ig_dia.interacciones),
                 visitas_perfil = COALESCE(excluded.visitas_perfil, ig_dia.visitas_perfil),
                 clics_web = COALESCE(excluded.clics_web, ig_dia.clics_web),
                 seguidores_nuevos = COALESCE(excluded.seguidores_nuevos, ig_dia.seguidores_nuevos)`
            )
            .bind(
              cliente(r.cliente), s(r.cuenta, 40), dia(r.fecha), i(r.seguidores), i(r.alcance), i(r.vistas),
              i(r.cuentas_interactuaron), i(r.interacciones), i(r.visitas_perfil), i(r.clics_web), i(r.seguidores_nuevos)
            )
        )
    );
  },

  async publicaciones(db, filas) {
    await enTandas(
      db,
      filas
        .filter((r) => cliente(r.cliente) && r.id && r.plataforma)
        .map((r) => {
          const fecha = f(r.fecha);
          // Vistas a los 7 días: se congela la primera medición hecha con 7 días o más de publicado.
          const edad = fecha ? (Date.now() - new Date(fecha + 'Z').getTime()) / 864e5 : 0;
          return db
            .prepare(
              `INSERT INTO publicaciones (id, cliente, cuenta, plataforma, tipo, fecha, link, texto, vistas, alcance,
                 likes, comentarios, compartidos, guardados, interacciones, ret_ms, completitud, ig_id, vistas_7d, actualizado)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT (id) DO UPDATE SET cliente = excluded.cliente, cuenta = excluded.cuenta, tipo = excluded.tipo,
                 fecha = excluded.fecha, link = excluded.link, texto = excluded.texto, vistas = excluded.vistas,
                 alcance = excluded.alcance, likes = excluded.likes, comentarios = excluded.comentarios,
                 compartidos = excluded.compartidos, guardados = excluded.guardados, interacciones = excluded.interacciones,
                 ret_ms = excluded.ret_ms, completitud = excluded.completitud, ig_id = COALESCE(excluded.ig_id, publicaciones.ig_id),
                 vistas_7d = COALESCE(publicaciones.vistas_7d, excluded.vistas_7d), actualizado = datetime('now')`
            )
            .bind(
              s(r.id, 80), cliente(r.cliente), s(r.cuenta, 40), s(r.plataforma, 20), s(r.tipo, 20), fecha,
              s(r.link, 300), s(r.texto, 300), i(r.vistas), i(r.alcance), i(r.likes), i(r.comentarios),
              i(r.compartidos), i(r.guardados), i(r.interacciones), i(r.ret_ms), n(r.completitud), s(r.ig_id, 80),
              edad >= 7 && edad < 9 ? i(r.vistas) : null
            );
        })
    );
  },

  async creativos(db, filas) {
    await enTandas(
      db,
      filas
        .filter((r) => cliente(r.cliente) && r.id && r.titulo)
        .map((r) =>
          db
            .prepare(
              `INSERT INTO creativos (id, cliente, titulo, clave, url, formato, org_anun, angulo, fecha_pub)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (id) DO UPDATE SET cliente = excluded.cliente, titulo = excluded.titulo, clave = excluded.clave,
                 url = excluded.url, formato = excluded.formato, org_anun = excluded.org_anun,
                 angulo = excluded.angulo, fecha_pub = excluded.fecha_pub`
            )
            .bind(
              s(r.id, 40).replace(/-/g, ''), cliente(r.cliente), s(r.titulo, 200), claveCreativo(r.titulo), s(r.url, 300),
              s(r.formato, 60), s(r.org_anun, 40), s(r.angulo, 120), dia(r.fecha_pub)
            )
        )
    );
  },

  async trials(db, filas) {
    await enTandas(
      db,
      filas
        .filter((r) => cliente(r.cliente) && r.id)
        .map((r) =>
          db
            .prepare(
              `INSERT INTO trials (id, cliente, titulo, ig_media_id, creativo_id, vistas, ganadora, patron, publicado)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (id) DO UPDATE SET titulo = excluded.titulo, ig_media_id = excluded.ig_media_id,
                 creativo_id = excluded.creativo_id, vistas = excluded.vistas, ganadora = excluded.ganadora,
                 patron = excluded.patron, publicado = excluded.publicado`
            )
            .bind(
              s(r.id, 40).replace(/-/g, ''), cliente(r.cliente), s(r.titulo, 200), s(r.ig_media_id, 40),
              r.creativo_id ? s(r.creativo_id, 40).replace(/-/g, '') : null, i(r.vistas), r.ganadora ? 1 : 0,
              s(r.patron, 80), dia(r.publicado)
            )
        )
    );
  },

  async ads_dia(db, filas) {
    await enTandas(
      db,
      filas
        .filter((r) => cliente(r.cliente) && r.ad_id && dia(r.fecha))
        .map((r) =>
          db
            .prepare(
              `INSERT INTO ads_dia (ad_id, fecha, cliente, nombre, campana, conjunto, objetivo, creativo_clave, gasto,
                 impresiones, resultados, tipo_resultado, leads, mensajes, plays3s, p100, clics)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (ad_id, fecha) DO UPDATE SET nombre = excluded.nombre, campana = excluded.campana,
                 conjunto = excluded.conjunto, objetivo = excluded.objetivo, creativo_clave = excluded.creativo_clave,
                 gasto = excluded.gasto, impresiones = excluded.impresiones, resultados = excluded.resultados,
                 tipo_resultado = excluded.tipo_resultado, leads = excluded.leads, mensajes = excluded.mensajes,
                 plays3s = excluded.plays3s, p100 = excluded.p100, clics = excluded.clics`
            )
            .bind(
              s(r.ad_id, 40), dia(r.fecha), cliente(r.cliente), s(r.nombre, 200), s(r.campana, 200), s(r.conjunto, 200),
              s(r.objetivo, 60), claveCreativo(r.nombre), n(r.gasto), i(r.impresiones), n(r.resultados),
              s(r.tipo_resultado, 80), i(r.leads), i(r.mensajes), i(r.plays3s), i(r.p100), i(r.clics)
            )
        )
    );
  },
};
