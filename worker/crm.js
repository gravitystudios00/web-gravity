/**
 * CRM del super panel: una persona por perfil, con todas sus identidades.
 *
 * Identidades (crm_identidad.tipo):
 *   bot    contacto del bot (teléfono +… o ig:<id>), tal cual está en bot_contacto
 *   tel    últimos 10 dígitos del teléfono (WhatsApp, quiz, recurso, Calendly)
 *   igu    usuario de Instagram sin @ (DM del bot o el que dejó en el quiz)
 *   email  email en minúsculas
 *   cw     código ?cw= del link de Cleo a la web (Gravity)
 *   web    id de `personas` (registro propio de la web, Gravity)
 *   cita   id de bot_cita (citas del bot y reservas de Calendly)
 *
 * Dos identidades iguales dentro del mismo cliente son la misma persona: se
 * unen solas. Instagram ↔ WhatsApp sin dato en común se resuelve por nombre:
 * candidatos por parecido y la IA decide (unificarPendientes). Si está segura
 * une, si duda queda como sugerencia. Toda unión se puede deshacer (separar).
 *
 * Todo se hace en bloque (pocas consultas y db.batch, que cuenta como una):
 * D1 permite 50 consultas por pedido en el plan gratis y 1000 en el pago.
 */

/* --- Normalización -------------------------------------------------------------- */

/** Últimos 10 dígitos: "+54 9 11 2757-0674" y "+541127570674" dan lo mismo. */
export const telKey = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-10) : null;
};
/**
 * Teléfono de un contacto del bot. Solo si el contacto ES un teléfono (+549…): los de Instagram (ig:…)
 * y los de WhatsApp con nombre de usuario (wa:CO.1419…, WhatsApp no da el número) no lo son, y sus
 * últimos 10 dígitos unirían a la persona con un teléfono que no existe.
 */
const telContacto = (contacto) => (/^\+?\d[\d\s-]*$/.test(String(contacto || '')) ? telKey(contacto) : null);
/** Instagram que la persona le dijo al bot (Cleo lo guarda en datos.instagram). */
const igDatos = (datos) => {
  try {
    return JSON.parse(datos || '{}').instagram || null;
  } catch {
    return null;
  }
};
const igu = (v) => {
  const u = String(v || '').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{2,30}$/.test(u) ? u : null;
};
const email = (v) => {
  const e = String(v || '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e.slice(0, 254) : null;
};
const ahora = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const max = (...v) => v.filter(Boolean).sort().pop() || null;
const J = (v) => JSON.stringify(v);
const todas = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
async function enTandas(db, stmts) {
  for (let k = 0; k < stmts.length; k += 200) await db.batch(stmts.slice(k, k + 200));
}

/* --- Personas e identidades (en bloque) ---------------------------------------------- */

/**
 * grupos: [{ cliente, ids: [[tipo, valor]…], nombre, actividad }]
 * Cada grupo es "esto es una persona". Los grupos que comparten una identidad
 * entre sí o con una persona existente se juntan. Devuelve los ids de persona tocados.
 */
export async function asegurarPersonas(db, grupos) {
  grupos = grupos
    .map((g) => ({ ...g, ids: g.ids.filter(([, v]) => v).map(([t, v]) => [t, String(v).slice(0, 200)]) }))
    .filter((g) => g.ids.length);
  if (!grupos.length) return [];
  const clave = (cli, t, v) => `${cli}|${t}|${v}`;
  const claves = [...new Set(grupos.flatMap((g) => g.ids.map(([t, v]) => clave(g.cliente, t, v))))];

  // Personas que ya tienen alguna de estas identidades.
  const existente = new Map();
  for (let k = 0; k < claves.length; k += 500) {
    // json_each primero (CROSS JOIN fija el orden): cada clave se busca por la clave primaria.
    const tri = claves.slice(k, k + 500).map((x) => {
      const [c, t, ...v] = x.split('|');
      return [c, t, v.join('|')];
    });
    const filas = await todas(
      db,
      `SELECT i.cliente || '|' || i.tipo || '|' || i.valor AS k, i.persona_id
       FROM json_each(?) j CROSS JOIN crm_identidad i
       WHERE i.cliente = json_extract(j.value, '$[0]') AND i.tipo = json_extract(j.value, '$[1]') AND i.valor = json_extract(j.value, '$[2]')`,
      J(tri)
    );
    for (const f of filas) existente.set(f.k, f.persona_id);
  }

  // Unión de grupos que comparten claves (union-find sobre las claves).
  const padre = new Map();
  const raiz = (x) => {
    while (padre.get(x) !== x) {
      padre.set(x, padre.get(padre.get(x)));
      x = padre.get(x);
    }
    return x;
  };
  for (const k of claves) padre.set(k, k);
  for (const g of grupos) {
    const ks = g.ids.map(([t, v]) => clave(g.cliente, t, v));
    for (const k of ks.slice(1)) padre.set(raiz(k), raiz(ks[0]));
  }
  const comps = new Map();
  for (const g of grupos) {
    const r = raiz(clave(g.cliente, g.ids[0][0], g.ids[0][1]));
    if (!comps.has(r)) comps.set(r, { cliente: g.cliente, claves: new Set(), nombre: null, actividad: null });
    const c = comps.get(r);
    for (const [t, v] of g.ids) c.claves.add(clave(g.cliente, t, v));
    c.nombre ||= g.nombre || null;
    c.actividad = max(c.actividad, g.actividad);
  }

  // Personas nuevas (en un batch, con RETURNING) y uniones entre existentes.
  const lista = [...comps.values()];
  for (const c of lista) {
    c.pids = [...new Set([...c.claves].map((k) => existente.get(k)).filter(Boolean))].sort((a, b) => a - b);
  }
  const nuevas = lista.filter((c) => !c.pids.length);
  for (let k = 0; k < nuevas.length; k += 200) {
    const tanda = nuevas.slice(k, k + 200);
    const res = await db.batch(
      tanda.map((c) =>
        db
          .prepare('INSERT INTO crm_persona (cliente, nombre, ultima_actividad) VALUES (?, ?, ?) RETURNING id')
          .bind(c.cliente, c.nombre, c.actividad || ahora())
      )
    );
    tanda.forEach((c, i) => (c.pids = [res[i].results[0].id]));
  }
  for (const c of lista) for (const otra of c.pids.slice(1)) await unir(db, c.pids[0], otra, { recalc: false });

  const stmts = [];
  for (const c of lista) {
    const id = c.pids[0];
    for (const k of c.claves) {
      if (existente.get(k) === id) continue;
      const [cli, t, ...v] = k.split('|');
      stmts.push(
        db.prepare('INSERT OR IGNORE INTO crm_identidad (persona_id, cliente, tipo, valor) VALUES (?, ?, ?, ?)').bind(id, cli, t, v.join('|'))
      );
    }
    stmts.push(
      db
        .prepare(
          `UPDATE crm_persona SET nombre = COALESCE(nombre, ?),
             ultima_actividad = MAX(COALESCE(ultima_actividad, ''), COALESCE(?, '')) WHERE id = ?`
        )
        .bind(c.nombre, c.actividad, id)
    );
  }
  await enTandas(db, stmts);
  return lista.map((c) => c.pids[0]);
}

/** Junta `b` dentro de `a`. Las identidades recuerdan de quién eran, para poder separar. */
export async function unir(db, a, b, { recalc = true } = {}) {
  if (!a || !b || a === b) return;
  const pb = await db.prepare('SELECT nombre, nota, estado_manual FROM crm_persona WHERE id = ?').bind(b).first();
  if (!pb) return;
  await db.batch([
    db
      .prepare('UPDATE crm_identidad SET persona_original = COALESCE(persona_original, persona_id), persona_id = ? WHERE persona_id = ?')
      .bind(a, b),
    db
      .prepare(
        `UPDATE crm_persona SET nombre = COALESCE(nombre, ?), nota = CASE WHEN ? IS NULL THEN nota
           WHEN nota IS NULL THEN ? ELSE nota || char(10) || ? END,
           estado_manual = COALESCE(estado_manual, ?) WHERE id = ?`
      )
      .bind(pb.nombre, pb.nota, pb.nota, pb.nota, pb.estado_manual, a),
    db.prepare('UPDATE crm_persona SET unida_a = ? WHERE id = ?').bind(a, b),
    db.prepare("UPDATE crm_sugerencia SET estado = 'unida' WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)").bind(a, b, b, a),
  ]);
  if (recalc) await recalcularPersonas(db, [a]);
}

/** Deshace la unión de `b`: sus identidades vuelven a ser suyas. */
export async function separar(db, b) {
  const p = await db.prepare('SELECT unida_a FROM crm_persona WHERE id = ?').bind(b).first();
  if (!p?.unida_a) return null;
  await db.batch([
    db.prepare('UPDATE crm_identidad SET persona_id = ?, persona_original = NULL WHERE persona_original = ?').bind(b, b),
    db.prepare('UPDATE crm_persona SET unida_a = NULL WHERE id = ?').bind(b),
    db.prepare("UPDATE crm_sugerencia SET estado = 'rechazada' WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)").bind(p.unida_a, b, b, p.unida_a),
  ]);
  await recalcularPersonas(db, [p.unida_a, b]);
  return p.unida_a;
}

/* --- Vincular lo que llega -------------------------------------------------------- */

/** Personas web (registro propio de Gravity) → grupos de identidades. */
function gruposWeb(personas) {
  return personas.map((p) => ({
    cliente: 'gravity',
    ids: [['web', String(p.id)], ['tel', telKey(p.telefono)], ['email', email(p.email)], ['cw', p.cw], ['igu', igu(p.instagram)]],
    nombre: p.nombre,
    actividad: p.actualizado,
  }));
}

/** Contactos del bot que cambiaron → personas (en bloque). */
export async function vincularBot(env, tocados) {
  const db = env.DB;
  const keys = [...new Set(tocados.map((t) => `${t.cliente}|${t.contacto}`))];
  const filas = [];
  for (let k = 0; k < keys.length; k += 500)
    filas.push(
      ...(await todas(
        db,
        `SELECT b.* FROM json_each(?) j CROSS JOIN bot_contacto b
         WHERE b.cliente = json_extract(j.value, '$[0]') AND b.contacto = json_extract(j.value, '$[1]')`,
        J(keys.slice(k, k + 500).map((x) => [x.slice(0, x.indexOf('|')), x.slice(x.indexOf('|') + 1)]))
      ))
    );
  const grupos = filas.map((c) => {
    const ig = c.contacto.startsWith('ig:');
    return {
      cliente: c.cliente,
      ids: [['bot', c.contacto], ['tel', ig ? null : telContacto(c.contacto)], ['igu', igu(c.usuario_ig || igDatos(c.datos))], ['cw', c.web_id]],
      nombre: c.nombre,
      actividad: max(c.ultimo_cliente_at, c.ultimo_humano_at, c.creado),
    };
  });
  // Gravity: las personas de la web con el mismo teléfono o código de Cleo entran en el mismo grupo.
  const gr = filas.filter((c) => c.cliente === 'gravity');
  if (gr.length) {
    const tels = gr.map((c) => telContacto(c.contacto)).filter(Boolean);
    const cws = gr.map((c) => c.web_id).filter(Boolean);
    const web = await todas(
      db,
      `SELECT * FROM personas WHERE (cw IS NOT NULL AND cw IN (SELECT value FROM json_each(?)))
         OR (telefono IS NOT NULL AND substr(telefono, -10) IN (SELECT value FROM json_each(?)))`,
      J(cws),
      J(tels)
    );
    grupos.push(...gruposWeb(web));
  }
  const ids = await asegurarPersonas(db, grupos);
  await recalcularPersonas(db, ids);
}

/** Personas del registro web → CRM de Gravity. */
export async function vincularWeb(env, webIds) {
  const db = env.DB;
  if (!db) return;
  try {
    const lista = (Array.isArray(webIds) ? webIds : [webIds]).map(Number).filter(Boolean);
    if (!lista.length) return;
    const personas = await todas(db, 'SELECT * FROM personas WHERE id IN (SELECT value FROM json_each(?))', J(lista));
    const ids = await asegurarPersonas(db, gruposWeb(personas));
    await recalcularPersonas(db, ids);
  } catch (e) {
    console.log('vincularWeb', e?.message);
  }
}

/** Personas web que todavía no están en el CRM (la primera vez, todas). De a 300 por llamada. */
export async function sembrarWeb(env) {
  const faltan = await todas(
    env.DB,
    `SELECT id FROM personas p WHERE NOT EXISTS
       (SELECT 1 FROM crm_identidad i WHERE i.cliente = 'gravity' AND i.tipo = 'web' AND i.valor = CAST(p.id AS TEXT))
     ORDER BY id LIMIT 300`
  );
  if (faltan.length) await vincularWeb(env, faltan.map((f) => f.id));
}

/** Citas o reservas → identidad de su persona (por el contacto del bot o por el teléfono). */
export async function vincularCitas(db, cliente, citaIds) {
  const citas = await todas(
    db,
    'SELECT * FROM bot_cita WHERE cliente = ? AND id IN (SELECT value FROM json_each(?))',
    cliente,
    J(citaIds.map(String))
  );
  const ids = await asegurarPersonas(
    db,
    citas.map((c) => ({
      cliente,
      ids: [['cita', c.id], ['bot', c.contacto], ['tel', telKey(c.telefono) || telContacto(c.contacto)]],
      nombre: c.nombre,
      actividad: c.creado,
    }))
  );
  await recalcularPersonas(db, ids);
}

/* --- Estado del lead ---------------------------------------------------------------- */

export const ESTADOS = {
  nuevo: 'Nuevo',
  conversando: 'Conversando',
  calificado: 'Calificado',
  listo: 'Listo para agendar',
  agendado: 'Agendado',
  cita_realizada: 'Cita realizada',
  no_vino: 'No vino',
  cancelo: 'Canceló',
  cliente: 'Cliente',
  no_cerro: 'No cerró',
  cerrado: 'Cerrado',
};

/** Todo lo que se sabe de una persona (la ficha del panel). */
export async function datosPersona(db, id) {
  const p = await db.prepare('SELECT * FROM crm_persona WHERE id = ?').bind(id).first();
  if (!p) return null;
  const [ids, bot, citas, web] = (
    await db.batch([
      db.prepare('SELECT tipo, valor FROM crm_identidad WHERE persona_id = ?').bind(id),
      db
        .prepare(
          `SELECT b.* FROM crm_identidad i JOIN bot_contacto b ON b.cliente = i.cliente AND b.contacto = i.valor
           WHERE i.persona_id = ? AND i.tipo = 'bot'`
        )
        .bind(id),
      db
        .prepare(
          `SELECT DISTINCT c.* FROM crm_identidad i JOIN bot_cita c ON c.cliente = i.cliente
             AND ((i.tipo = 'cita' AND c.id = i.valor) OR (i.tipo = 'bot' AND c.contacto = i.valor))
           WHERE i.persona_id = ? ORDER BY c.inicio`
        )
        .bind(id),
      db
        .prepare(
          `SELECT p.* FROM crm_identidad i JOIN personas p ON p.id = CAST(i.valor AS INTEGER)
           WHERE i.persona_id = ? AND i.tipo = 'web'`
        )
        .bind(id),
    ])
  ).map((r) => r.results);
  return { p, ids, bot, citas, web };
}

/* --- Atribución: qué anuncio trajo a la persona ------------------------------------- */

const ATRIB = ['anuncio_id', 'nombre', 'campana', 'conjunto', 'origen', 'pagina', 'fecha', 'trafico'];
export const SIN_PARAMETROS = 'Meta (sin parámetros)';

/**
 * Frío o retargeting, solo por el nombre (convención de Gravity: los conjuntos de
 * retargeting llevan "RT" en el nombre). Retargeting si el conjunto o la campaña
 * dicen RT (como palabra), retargeting o remarketing; si no, frío.
 */
const RT_RE = /(^|[^a-z0-9])(rt|retargeting|remarketing)([^a-z0-9]|$)/i;
export function traficoDe(campana, conjunto) {
  return RT_RE.test(String(conjunto || '')) || RT_RE.test(String(campana || '')) ? 'retargeting' : 'frio';
}

/** Nombre de anuncio para comparar: minúsculas, un solo espacio, sin " - Copia". */
export const normAd = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/(\s*[-–]\s*copia(\s*\d+)?)+\s*$/i, '')
    .trim();

const diaMas = (dia, n) => new Date(Date.parse(dia + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/**
 * Anuncio de Meta para una visita paga sin ad_id: utm_content es {{ad.name}}
 * cortado a 100 caracteres, así que se busca por prefijo. Con varios candidatos
 * (el mismo anuncio duplicado en otro conjunto) desempatan el conjunto
 * (utm_term), la campaña (utm_campaign), que haya tenido gasto ese día y el gasto.
 */
function anuncioPorNombre(catalogo, s) {
  const c = normAd(s.utm_content);
  if (c.length < 6) return null;
  let cand = catalogo.filter((a) => normAd(a.nombre).startsWith(c));
  if (!cand.length) return null;
  const preferir = (f) => {
    const x = cand.filter(f);
    if (x.length) cand = x;
  };
  const conj = normAd(s.utm_term);
  const camp = normAd(s.utm_campaign);
  if (conj) preferir((a) => normAd(a.conjunto) === conj);
  if (camp) preferir((a) => normAd(a.campana) === camp);
  const dia = String(s.inicio || '').slice(0, 10);
  if (dia) preferir((a) => a.desde && a.desde <= diaMas(dia, 1) && a.hasta >= diaMas(dia, -1));
  return cand.sort((a, b) => (b.gasto || 0) - (a.gasto || 0))[0];
}

/**
 * Los UTM que mandó el formulario del quiz (personas.datos.utm), como una visita más:
 * respaldo para cuando el navegador no se pudo unir a sus sesiones (sin vid).
 * Si sí se unió, es la misma visita y gana la más vieja.
 */
function visitasDelFormulario(webs) {
  const out = [];
  for (const w of webs) {
    let d = {};
    try {
      d = JSON.parse(w.datos || '{}');
    } catch {}
    const u = d.utm || {};
    const pago = u.medium === 'paid' || d.ad_id || (u.source === 'meta' && !u.medium);
    if (!pago) continue;
    out.push({
      pid: w.pid,
      inicio: String(d.quiz_at || w.creado || '').replace('T', ' ').slice(0, 19),
      pagina_entrada: '/plan',
      utm_source: u.source || null,
      utm_medium: u.medium || null,
      utm_campaign: u.campaign || null,
      utm_term: u.term || null,
      utm_content: u.content || null,
      ad_id: d.ad_id || null,
    });
  }
  return out;
}

/**
 * Atribución de cada persona (Map pid → {anuncio_id, nombre, campana, conjunto, origen, pagina, fecha}):
 *  1. bot: el anuncio de Click to WhatsApp del primer contacto que lo tenga (exacto).
 *  2. web: la visita paga más vieja (utm_medium = 'paid' o ad_id) de cualquiera de sus navegadores;
 *     se pasa al anuncio por ad_id o por nombre. Si no hay match queda el utm_content.
 *  3. web: llegó de Meta con fbclid y sin parámetros → "Meta (sin parámetros)".
 * Lee el catálogo de anuncios solo si hace falta (una consulta).
 */
async function atribuciones(db, personas, bots, pagos) {
  const res = new Map();
  const porBot = new Map();
  for (const b of bots) {
    if (!b.anuncio_id) continue;
    const prev = porBot.get(b.pid);
    if (!prev || String(b.creado || '') < String(prev.creado || '')) porBot.set(b.pid, b);
  }
  const porWeb = new Map();
  for (const s of [...pagos].sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)))) {
    const pago = s.utm_medium === 'paid' || s.ad_id;
    const prev = porWeb.get(s.pid);
    // La visita paga más vieja; la de Meta sin parámetros solo si no hay ninguna paga.
    if (!prev || (pago && !(prev.utm_medium === 'paid' || prev.ad_id))) porWeb.set(s.pid, s);
  }
  const webs = personas.filter((p) => !porBot.has(p.id) && porWeb.has(p.id)).map((p) => porWeb.get(p.id));
  const ids = [...new Set([...porBot.values()].map((b) => b.anuncio_id).concat(webs.map((s) => s.ad_id)).filter(Boolean))];
  const nombres = webs.some((s) => !s.ad_id && s.utm_content);
  const clis = [...new Set(personas.filter((p) => porWeb.has(p.id)).map((p) => p.cliente))];
  let catalogo = [];
  if (ids.length || nombres)
    catalogo = await todas(
      db,
      `WITH a AS (SELECT ad_id, cliente, MAX(nombre) AS nombre, MAX(campana) AS campana, MAX(conjunto) AS conjunto,
           MIN(CASE WHEN gasto > 0 THEN fecha END) AS desde, MAX(CASE WHEN gasto > 0 THEN fecha END) AS hasta, SUM(gasto) AS gasto
         FROM ads_dia WHERE ad_id IN (SELECT value FROM json_each(?)) OR (? AND cliente IN (SELECT value FROM json_each(?)))
         GROUP BY ad_id)
       SELECT * FROM a
       UNION ALL
       SELECT ad_id, cliente, nombre, NULL, NULL, NULL, NULL, 0 FROM ads_anuncio n
       WHERE (ad_id IN (SELECT value FROM json_each(?)) OR (? AND cliente IN (SELECT value FROM json_each(?))))
         AND NOT EXISTS (SELECT 1 FROM a WHERE a.ad_id = n.ad_id)`,
      J(ids), nombres ? 1 : 0, J(clis), J(ids), nombres ? 1 : 0, J(clis)
    );
  const porId = new Map(catalogo.map((a) => [a.ad_id, a]));

  for (const p of personas) {
    const b = porBot.get(p.id);
    if (b) {
      const a = porId.get(b.anuncio_id) || {};
      res.set(p.id, {
        anuncio_id: b.anuncio_id,
        nombre: b.ba_nombre || a.nombre || (b.anuncio_texto ? String(b.anuncio_texto).slice(0, 60) : null),
        campana: b.ba_campana || a.campana || null,
        conjunto: a.conjunto || null,
        origen: 'bot',
        pagina: null,
        fecha: b.creado || null,
        trafico: traficoDe(b.ba_campana || a.campana, a.conjunto),
      });
      continue;
    }
    const s = porWeb.get(p.id);
    if (!s) continue;
    const pago = s.utm_medium === 'paid' || s.ad_id;
    const a = s.ad_id
      ? porId.get(s.ad_id) || null
      : pago
        ? anuncioPorNombre(catalogo.filter((x) => x.cliente === p.cliente), s)
        : null;
    res.set(p.id, {
      anuncio_id: s.ad_id || a?.ad_id || null,
      nombre: a?.nombre || s.utm_content || (pago ? s.utm_campaign : SIN_PARAMETROS) || null,
      campana: a?.campana || s.utm_campaign || null,
      conjunto: a?.conjunto || s.utm_term || null,
      origen: 'web',
      pagina: s.pagina_entrada || null,
      fecha: s.inicio || null,
      trafico: traficoDe(a?.campana || s.utm_campaign, a?.conjunto || s.utm_term),
    });
  }
  return res;
}

/**
 * Atribución pendiente (cada 30 minutos con la unificación y al llegar anuncios):
 *  - personas que nunca se calcularon (anuncio_origen NULL; '' = calculada y sin anuncio);
 *  - personas web de los últimos 45 días con el nombre del anuncio pero sin ad_id, por si ya llegó a ads_dia.
 * Hasta 1200 por llamada (la primera vez, todo el CRM).
 */
export async function atribuirPendientes(db) {
  const ids = (
    await todas(
      db,
      `SELECT id FROM crm_persona WHERE anuncio_origen IS NULL AND unida_a IS NULL
       UNION
       SELECT id FROM crm_persona WHERE anuncio_origen = 'web' AND anuncio_id IS NULL AND unida_a IS NULL
         AND anuncio_nombre <> ? AND anuncio_fecha >= datetime('now', '-45 days')
       LIMIT 1200`,
      SIN_PARAMETROS
    )
  ).map((r) => r.id);
  if (ids.length) await recalcularPersonas(db, ids);
  return ids.length;
}

/**
 * Recalcula estado, temperatura, nombre y última actividad de varias personas
 * con pocas consultas (todo en un db.batch) y guarda el resultado en otro.
 */
export async function recalcularPersonas(db, ids) {
  ids = [...new Set(ids.filter(Boolean))];
  for (let k = 0; k < ids.length; k += 400) await recalcularTanda(db, ids.slice(k, k + 400));
}

async function recalcularTanda(db, ids) {
  const L = J(ids);
  const [personas, bots, citas, webs, horarios, clientes, cierres, pagos] = (
    await db.batch([
      db.prepare('SELECT * FROM crm_persona WHERE id IN (SELECT value FROM json_each(?))').bind(L),
      db
        .prepare(
          `SELECT i.persona_id AS pid, b.*, x.nombre AS ba_nombre, x.campana AS ba_campana FROM crm_identidad i
             JOIN bot_contacto b ON b.cliente = i.cliente AND b.contacto = i.valor LEFT JOIN bot_anuncio x ON x.anuncio_id = b.anuncio_id
           WHERE i.tipo = 'bot' AND i.persona_id IN (SELECT value FROM json_each(?))`
        )
        .bind(L),
      db
        .prepare(
          `SELECT DISTINCT i.persona_id AS pid, c.* FROM crm_identidad i JOIN bot_cita c ON c.cliente = i.cliente
             AND ((i.tipo = 'cita' AND c.id = i.valor) OR (i.tipo = 'bot' AND c.contacto = i.valor))
           WHERE i.persona_id IN (SELECT value FROM json_each(?))`
        )
        .bind(L),
      db
        .prepare(
          `SELECT i.persona_id AS pid, p.* FROM crm_identidad i JOIN personas p ON p.id = CAST(i.valor AS INTEGER)
           WHERE i.tipo = 'web' AND i.persona_id IN (SELECT value FROM json_each(?))`
        )
        .bind(L),
      // Eligió horario en Calendly y no agendó (por persona del CRM).
      db
        .prepare(
          `SELECT i.persona_id AS pid, MAX(e.evento = 'calendly_time') AS h, MAX(e.evento = 'calendly_booked') AS b
           FROM crm_identidad i JOIN visitantes v ON v.persona_id = CAST(i.valor AS INTEGER)
           JOIN eventos_web e ON e.vid = v.vid AND e.evento IN ('calendly_time', 'calendly_booked')
           WHERE i.tipo = 'web' AND i.persona_id IN (SELECT value FROM json_each(?)) GROUP BY i.persona_id`
        )
        .bind(L),
      db.prepare('SELECT slug, config FROM clientes'),
      // Cierres cargados a mano, también los de personas que se unieron a esta.
      db
        .prepare(
          `SELECT COALESCE(p.unida_a, p.id) AS pid, c.resultado, c.fecha, c.creado FROM crm_cierre c JOIN crm_persona p ON p.id = c.persona_id
           WHERE COALESCE(p.unida_a, p.id) IN (SELECT value FROM json_each(?))`
        )
        .bind(L),
      // Visitas pagas de la web (de todos los navegadores de la persona), para saber qué anuncio la trajo.
      db
        .prepare(
          `SELECT i.persona_id AS pid, s.inicio, s.pagina_entrada, s.utm_source, s.utm_medium, s.utm_campaign, s.utm_term,
             s.utm_content, s.ad_id
           FROM crm_identidad i JOIN visitantes v ON v.persona_id = CAST(i.valor AS INTEGER) JOIN sesiones s ON s.vid = v.vid
           WHERE i.tipo = 'web' AND i.persona_id IN (SELECT value FROM json_each(?))
             AND (s.utm_medium = 'paid' OR s.ad_id IS NOT NULL OR (s.utm_source = 'meta' AND COALESCE(s.utm_medium, '') = ''))`
        )
        .bind(L),
    ])
  ).map((r) => r.results);
  const cfgs = new Map(clientes.map((c) => [c.slug, JSON.parse(c.config || '{}')]));
  const de = (lista, pid) => lista.filter((x) => x.pid === pid);
  const atrib = await atribuciones(db, personas, bots, [...pagos, ...visitasDelFormulario(webs)]);
  const t = ahora();
  const stmts = [];
  for (const p of personas) {
    const cfg = cfgs.get(p.cliente) || {};
    const bot = de(bots, p.id);
    const cs = de(citas, p.id).sort((a, b) => String(a.inicio || '').localeCompare(String(b.inicio || '')));
    const web = de(webs, p.id);
    const h = horarios.find((x) => x.pid === p.id);
    const eligioHorario = !!h?.h && !h?.b;
    const listoTags = cfg.listo || [];
    const etiquetas = bot.flatMap((b) => JSON.parse(b.etiquetas || '[]'));
    const fase = Math.max(0, ...bot.map((b) => b.fase || 0));
    const quiz = web.map((w) => JSON.parse(w.datos || '{}')).find((x) => x.temperatura || x.quiz);

    const vivas = cs.filter((c) => c.estado !== 'cancelada' || c.asistencia);
    const ultima = vivas[vivas.length - 1];
    // La asistencia marcada en el panel gana sobre el no_show del bot y sobre la hora.
    const noVino = (c) => (c.asistencia ? c.asistencia === 'no_vino' : !!c.no_show);
    let estado;
    if (ultima && noVino(ultima)) estado = 'no_vino';
    else if (ultima?.asistencia === 'asistio') estado = 'cita_realizada';
    else if (ultima) estado = ultima.inicio && ultima.inicio < t ? 'cita_realizada' : 'agendado';
    else if (cs.length) estado = 'cancelo';
    else if (bot.some((b) => b.agendada_at)) {
      // Cita que solo está en la ficha del contacto (antes de que existiera bot_cita).
      const b = bot.filter((x) => x.agendada_at && x.cita_inicio).sort((x, y) => String(x.cita_inicio).localeCompare(String(y.cita_inicio))).pop();
      estado = b?.cita_estado === 'cancelada' ? 'cancelo' : b && b.cita_inicio < t ? 'cita_realizada' : 'agendado';
    }
    else if (bot.some((b) => b.modo === 'cerrado' || b.modo === 'silencio') || etiquetas.includes('no_paciente')) estado = 'cerrado';
    else if (etiquetas.some((e) => listoTags.includes(e)) || eligioHorario || fase >= (cfg.fase_listo ?? 4)) estado = 'listo';
    else if (fase >= (cfg.calificado ?? 2) || quiz) estado = 'calificado';
    else if (bot.length) estado = 'conversando';
    else estado = 'nuevo';
    // El resultado comercial manda: un tratamiento cerrado la hace cliente; si el último es "no cerró", no_cerro.
    const cier = de(cierres, p.id).sort((a, b) => String(a.fecha || a.creado).localeCompare(String(b.fecha || b.creado)));
    if (cier.some((c) => c.resultado === 'cerro')) estado = 'cliente';
    else if (cier.at(-1)?.resultado === 'no_cerro') estado = 'no_cerro';

    const actividad = max(
      p.ultima_actividad,
      ...bot.flatMap((b) => [b.ultimo_cliente_at, b.ultimo_humano_at, b.creado]),
      ...cs.map((c) => c.creado),
      ...web.map((w) => w.actualizado)
    );
    const reciente = actividad && Date.now() - new Date(actividad.replace(' ', 'T') + 'Z').getTime() < 7 * 864e5;
    const temperatura = ['agendado', 'cita_realizada', 'cerrado', 'cliente', 'no_vino', 'cancelo', 'no_cerro'].includes(estado)
      ? null
      : estado === 'listo' || quiz?.temperatura === 'caliente'
        ? 'caliente'
        : (estado === 'calificado' || estado === 'conversando') && reciente
          ? 'tibio'
          : 'frio';
    const nombre =
      p.nombre || bot.find((b) => b.nombre)?.nombre || web.find((w) => w.nombre)?.nombre || cs.find((c) => c.nombre)?.nombre || null;
    stmts.push(
      db
        .prepare(
          `UPDATE crm_persona SET estado = ?, temperatura = ?, nombre = ?, ultima_actividad = ?, anuncio_id = ?, anuncio_nombre = ?,
             anuncio_campana = ?, anuncio_conjunto = ?, anuncio_origen = ?, anuncio_pagina = ?, anuncio_fecha = ?, anuncio_trafico = ? WHERE id = ?`
        )
        // Sin anuncio: origen '' (calculada), para no volver a buscarla en atribuirPendientes, y tráfico orgánico.
        .bind(estado, temperatura, nombre, actividad, ...ATRIB.map((k) => atrib.get(p.id)?.[k] ?? (k === 'origen' ? '' : k === 'trafico' ? 'organico' : null)), p.id)
    );
  }
  await enTandas(db, stmts);
}

/* --- Instagram ↔ WhatsApp por nombre ------------------------------------------------- */

/** "Laurita.Gonzalez.oc" → ["laurita", "gonzalez"] */
const tokens = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()
    .split(' ')
    .filter((x) => x.length >= 3 && !['dra', 'doctor', 'doctora', 'lic', 'oficial', 'the'].includes(x));

/** Dos palabras se parecen si una contiene a la otra o comparten un comienzo largo (laura / laurita). */
function parecidas(a, b) {
  if (a === b) return true;
  if (a.length >= 4 && b.includes(a)) return true;
  if (b.length >= 4 && a.includes(b)) return true;
  let k = 0;
  while (k < a.length && a[k] === b[k]) k++;
  return k >= 4 && k >= 0.6 * Math.min(a.length, b.length);
}

/**
 * Parecido de 0 a 1: qué parte de las palabras del nombre más corto aparece en
 * el otro. El usuario de IG pegado ("lauragonzalez") se compara entero.
 */
export function parecido(nombresA, nombresB) {
  const A = [...new Set(nombresA.flatMap(tokens))];
  const B = [...new Set(nombresB.flatMap(tokens))];
  if (!A.length || !B.length) return 0;
  const [corto, largo] = A.length <= B.length ? [A, B] : [B, A];
  const pegado = largo.join('');
  let ok = 0;
  let fuerte = false;
  for (const t of corto) {
    if (largo.some((x) => parecidas(t, x)) || (t.length >= 4 && pegado.includes(t))) {
      ok++;
      if (t.length >= 4) fuerte = true;
    }
  }
  if (!fuerte) return 0;
  // Un solo nombre de pila en común vale poco: "Laura" hay muchas.
  return corto.length === 1 ? Math.min(0.55, ok / corto.length) : ok / corto.length;
}

const MAX_IA = 8;

/**
 * Le pregunta a OpenAI (API de Responses, la misma clave OPENAI_API_KEY y el
 * modelo OPENAI_MODEL que usa el recurso) si dos perfiles son la misma persona.
 * La respuesta sale como JSON con un esquema fijo.
 */
async function preguntarIA(env, a, b) {
  const res = await fetch(env.OPENAI_URL || 'https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || 'gpt-6.1-terra',
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 1000,
      instructions:
        'Sos el CRM de una agencia de marketing para profesionales de la salud. Te paso dos contactos del mismo cliente: ' +
        'uno escribió por Instagram y otro por WhatsApp o reservó por Calendly (origen "calendly"). Decidí si es la misma ' +
        'persona. Mirá el nombre, el usuario de Instagram (suele tener apodos, diminutivos, números, "dr"/"dra" o el apellido ' +
        'pegado), las fechas (la misma persona suele pasar de Instagram a WhatsApp o a Calendly en pocas horas o días) y lo que respondió. Confianza "alta" solo si el nombre y el apellido ' +
        'coinciden de forma clara o hay un dato que lo confirma; un nombre de pila común solo no alcanza. Respondé en español, ' +
        'la razón en una oración.',
      input: JSON.stringify({ instagram: a, whatsapp: b }),
      text: {
        format: {
          type: 'json_schema',
          name: 'misma_persona',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              misma: { type: 'boolean' },
              confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
              razon: { type: 'string' },
            },
            required: ['misma', 'confianza', 'razon'],
            additionalProperties: false,
          },
        },
      },
    }),
  });
  if (!res.ok) {
    console.log(`OpenAI unificar ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return null;
  }
  const data = await res.json();
  const texto = (data.output || [])
    .filter((o) => o.type === 'message')
    .flatMap((o) => o.content || [])
    .find((c) => c.type === 'output_text')?.text;
  try {
    return JSON.parse(texto || '');
  } catch {
    return null;
  }
}

const resumen = (c) => ({
  nombre: c.nombre,
  usuario_ig: c.usuario_ig,
  primer_contacto: c.creado,
  ultimo_mensaje: c.ultimo_cliente_at,
  fase: c.fase_txt || c.fase,
  origen: c.origen,
  anuncio: c.anuncio_texto ? String(c.anuncio_texto).slice(0, 80) : null,
  respuestas: (() => {
    const d = JSON.parse(c.datos || '{}');
    return { ciudad: d.ciudad, servicio: c.servicio, motivo: d.motivo };
  })(),
});

/**
 * Busca, para cada persona que solo tiene Instagram, alguien que solo tenga
 * WhatsApp con un nombre parecido. La IA decide: si está segura se unen, si
 * duda queda como sugerencia para confirmar en el panel. Sin clave de la IA,
 * todo queda como sugerencia. Hasta MAX_IA consultas a la IA por llamada; lo
 * que falta se revisa en la próxima.
 */
export async function unificarPendientes(env) {
  const db = env.DB;
  const conIA = !!env.OPENAI_API_KEY;
  const [igs, was, vistas, calendly] = (
    await db.batch([
      db.prepare(
        `SELECT p.id, b.* FROM crm_persona p
         JOIN crm_identidad i ON i.persona_id = p.id AND i.tipo = 'bot' AND i.valor LIKE 'ig:%'
         JOIN bot_contacto b ON b.cliente = p.cliente AND b.contacto = i.valor
         WHERE p.unida_a IS NULL AND p.ultima_actividad > datetime('now', '-60 days')
           AND NOT EXISTS (SELECT 1 FROM crm_identidad t WHERE t.persona_id = p.id AND t.tipo = 'tel')
         ORDER BY p.ultima_actividad DESC LIMIT 200`
      ),
      db.prepare(
        `SELECT p.id AS pid, b.* FROM crm_persona p
         JOIN crm_identidad i ON i.persona_id = p.id AND i.tipo = 'bot' AND i.valor NOT LIKE 'ig:%'
         JOIN bot_contacto b ON b.cliente = p.cliente AND b.contacto = i.valor
         WHERE p.unida_a IS NULL AND p.ultima_actividad > datetime('now', '-90 days')
           AND NOT EXISTS (SELECT 1 FROM crm_identidad t WHERE t.persona_id = p.id AND t.tipo = 'bot' AND t.valor LIKE 'ig:%')`
      ),
      db.prepare('SELECT a, b FROM crm_sugerencia'),
      // Reservas de Calendly sin contacto del bot (Gravity: agendan desde el link que manda el DM).
      db.prepare(
        `SELECT p.id AS pid, p.cliente, c.nombre, c.creado, 'calendly' AS origen, 'reservó por Calendly' AS fase_txt,
           c.creado AS ultimo_cliente_at, '{}' AS datos
         FROM crm_persona p
         JOIN crm_identidad i ON i.persona_id = p.id AND i.tipo = 'cita'
         JOIN bot_cita c ON c.cliente = p.cliente AND c.id = i.valor AND c.origen = 'calendly'
         WHERE p.unida_a IS NULL AND c.creado > datetime('now', '-90 days')
           AND NOT EXISTS (SELECT 1 FROM crm_identidad t WHERE t.persona_id = p.id AND t.tipo = 'bot' AND t.valor LIKE 'ig:%')`
      ),
    ])
  ).map((r) => r.results);
  was.push(...calendly.filter((c) => !was.some((w) => w.pid === c.pid)));
  if (!igs.length) return;
  const ya = new Set(vistas.map((v) => v.a + '-' + v.b));
  let consultas = 0;
  const nuevas = [];
  const uniones = [];
  for (const ig of igs) {
    const candidatos = was
      .filter((w) => w.cliente === ig.cliente)
      .map((w) => ({ w, s: parecido([ig.nombre, ig.usuario_ig], [w.nombre]) }))
      .filter((x) => x.s >= 0.5 && !ya.has(x.w.pid + '-' + ig.id))
      .sort((x, y) => y.s - x.s)
      .slice(0, 2);
    for (const { w, s } of candidatos) {
      let r = null;
      if (conIA) {
        if (consultas >= MAX_IA) break;
        consultas++;
        r = await preguntarIA(env, resumen(ig), resumen(w)).catch((e) => {
          console.log('IA unificar', e?.message);
          return null;
        });
        if (!r) continue; // se reintenta en la próxima llamada
      }
      const unida = r && r.misma && r.confianza === 'alta';
      nuevas.push(
        db
          .prepare('INSERT OR IGNORE INTO crm_sugerencia (cliente, a, b, puntaje, razon, estado) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(ig.cliente, w.pid, ig.id, s, r?.razon || 'Nombres parecidos (sin revisión de la IA).', r && !r.misma ? 'rechazada' : 'pendiente')
      );
      ya.add(w.pid + '-' + ig.id);
      // La persona de WhatsApp queda como principal; la de Instagram se une a ella.
      if (unida) {
        uniones.push([w.pid, ig.id]);
        break;
      }
    }
  }
  await enTandas(db, nuevas);
  for (const [a, b] of uniones) await unir(db, a, b, { recalc: false });
  await recalcularPersonas(db, uniones.map(([a]) => a));
}
