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
 */
import Anthropic from '@anthropic-ai/sdk';

/* --- Normalización -------------------------------------------------------------- */

/** Últimos 10 dígitos: "+54 9 11 2757-0674" y "+541127570674" dan lo mismo. */
export const telKey = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-10) : null;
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

/* --- Personas e identidades ------------------------------------------------------ */

/**
 * Busca la persona de cualquiera de estas identidades; si no hay, la crea. Si
 * aparecen varias (las une un dato exacto), se juntan en la más vieja.
 * ids: [[tipo, valor], …] (los valores vacíos se ignoran).
 */
export async function asegurarPersona(db, cliente, ids, { nombre, actividad } = {}) {
  ids = ids.filter(([, v]) => v);
  if (!ids.length) return null;
  const cond = ids.map(() => '(tipo = ? AND valor = ?)').join(' OR ');
  const { results } = await db
    .prepare(`SELECT DISTINCT persona_id FROM crm_identidad WHERE cliente = ? AND (${cond}) ORDER BY persona_id`)
    .bind(cliente, ...ids.flat())
    .all();
  let id = results[0]?.persona_id;
  if (!id) {
    const r = await db
      .prepare('INSERT INTO crm_persona (cliente, nombre, ultima_actividad) VALUES (?, ?, ?)')
      .bind(cliente, nombre || null, actividad || ahora())
      .run();
    id = r.meta.last_row_id;
  } else {
    for (const otra of results.slice(1)) await unir(db, id, otra.persona_id);
  }
  await db.batch([
    ...ids.map(([t, v]) =>
      db
        .prepare('INSERT OR IGNORE INTO crm_identidad (persona_id, cliente, tipo, valor) VALUES (?, ?, ?, ?)')
        .bind(id, cliente, t, String(v).slice(0, 200))
    ),
    db
      .prepare(
        `UPDATE crm_persona SET nombre = COALESCE(nombre, ?),
           ultima_actividad = MAX(COALESCE(ultima_actividad, ''), COALESCE(?, '')) WHERE id = ?`
      )
      .bind(nombre || null, actividad || null, id),
  ]);
  return id;
}

/** Junta `b` dentro de `a`. Las identidades recuerdan de quién eran, para poder separar. */
export async function unir(db, a, b) {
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
  await recalcular(db, a);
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
  await recalcular(db, p.unida_a);
  await recalcular(db, b);
  return p.unida_a;
}

/* --- Vincular lo que llega -------------------------------------------------------- */

/** Contactos del bot que cambiaron → personas. */
export async function vincularBot(env, tocados) {
  const db = env.DB;
  const vistos = new Set();
  for (const { cliente, contacto } of tocados) {
    const k = cliente + '|' + contacto;
    if (vistos.has(k)) continue;
    vistos.add(k);
    const c = await db.prepare('SELECT * FROM bot_contacto WHERE cliente = ? AND contacto = ?').bind(cliente, contacto).first();
    if (!c) continue;
    const ig = c.contacto.startsWith('ig:');
    const ids = [
      ['bot', c.contacto],
      ['tel', ig ? null : telKey(c.contacto)],
      ['igu', igu(c.usuario_ig)],
      ['cw', c.web_id],
    ];
    const id = await asegurarPersona(db, cliente, ids, {
      nombre: c.nombre,
      actividad: max(c.ultimo_cliente_at, c.ultimo_humano_at, c.creado),
    });
    // Gravity: si la persona también está en el registro de la web, se suma.
    if (cliente === 'gravity' && id) {
      const w = await db
        .prepare('SELECT id FROM personas WHERE (cw = ? AND cw IS NOT NULL) OR (telefono IS NOT NULL AND substr(telefono, -10) = ?) LIMIT 1')
        .bind(c.web_id || '', ig ? '' : telKey(c.contacto) || '')
        .first();
      if (w) await vincularWeb(env, w.id, { recalc: false });
    }
    if (id) await recalcular(db, id);
  }
}

/** Una persona del registro web (quiz, recurso, Calendly, Cleo) → persona del CRM de Gravity. */
export async function vincularWeb(env, webId, { recalc = true } = {}) {
  const db = env.DB;
  if (!db) return;
  try {
    const p = await db.prepare('SELECT * FROM personas WHERE id = ?').bind(webId).first();
    if (!p) return;
    const id = await asegurarPersona(
      db,
      'gravity',
      [['web', String(p.id)], ['tel', telKey(p.telefono)], ['email', email(p.email)], ['cw', p.cw], ['igu', igu(p.instagram)]],
      { nombre: p.nombre, actividad: p.actualizado }
    );
    if (id && recalc) await recalcular(db, id);
  } catch (e) {
    console.log('vincularWeb', e?.message);
  }
}

/** Una cita o reserva → identidad de la persona (por el contacto del bot o por el teléfono). */
export async function vincularCita(db, cliente, citaId) {
  const c = await db.prepare('SELECT * FROM bot_cita WHERE cliente = ? AND id = ?').bind(cliente, citaId).first();
  if (!c) return;
  const id = await asegurarPersona(db, cliente, [['cita', c.id], ['bot', c.contacto], ['tel', telKey(c.telefono || c.contacto)]], {
    nombre: c.nombre,
    actividad: c.creado,
  });
  if (id) await recalcular(db, id);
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
  cerrado: 'Cerrado',
};

const configs = new Map();
async function configDe(db, cliente) {
  if (!configs.has(cliente)) {
    const r = await db.prepare('SELECT config FROM clientes WHERE slug = ?').bind(cliente).first('config');
    configs.set(cliente, JSON.parse(r || '{}'));
  }
  return configs.get(cliente);
}

/** Todo lo que se sabe de una persona, junto (lo usan el estado y la ficha del panel). */
export async function datosPersona(db, id) {
  const p = await db.prepare('SELECT * FROM crm_persona WHERE id = ?').bind(id).first();
  if (!p) return null;
  const { results: ids } = await db.prepare('SELECT tipo, valor FROM crm_identidad WHERE persona_id = ?').bind(id).all();
  const de = (t) => ids.filter((x) => x.tipo === t).map((x) => x.valor);
  const lista = (v) => (v.length ? v : ['']);
  const enLista = (v) => lista(v).map(() => '?').join(',');
  const bots = de('bot');
  const { results: bot } = await db
    .prepare(`SELECT * FROM bot_contacto WHERE cliente = ? AND contacto IN (${enLista(bots)})`)
    .bind(p.cliente, ...lista(bots))
    .all();
  const { results: citas } = await db
    .prepare(
      `SELECT * FROM bot_cita WHERE cliente = ? AND (id IN (${enLista(de('cita'))}) OR contacto IN (${enLista(bots)}))
       ORDER BY inicio`
    )
    .bind(p.cliente, ...lista(de('cita')), ...lista(bots))
    .all();
  const webIds = de('web').map(Number).filter(Boolean);
  const { results: web } = webIds.length
    ? await db.prepare(`SELECT * FROM personas WHERE id IN (${webIds.map(() => '?').join(',')})`).bind(...webIds).all()
    : { results: [] };
  return { p, ids, bot, citas, web };
}

/** Recalcula estado, temperatura, nombre y última actividad. */
export async function recalcular(db, id) {
  const d = await datosPersona(db, id);
  if (!d) return;
  const { p, bot, citas, web } = d;
  const cfg = await configDe(db, p.cliente);
  const listoTags = cfg.listo || [];
  const etiquetas = bot.flatMap((b) => JSON.parse(b.etiquetas || '[]'));
  const fase = Math.max(0, ...bot.map((b) => b.fase || 0));
  const quiz = web.map((w) => JSON.parse(w.datos || '{}')).find((x) => x.temperatura || x.quiz);

  // Eventos web clave de las personas de la web (eligió horario sin agendar).
  let eligioHorario = false;
  if (web.length) {
    const r = await db
      .prepare(
        `SELECT MAX(evento = 'calendly_time') AS h, MAX(evento = 'calendly_booked') AS b FROM eventos_web
         WHERE vid IN (SELECT vid FROM visitantes WHERE persona_id IN (${web.map(() => '?').join(',')}))
           AND evento IN ('calendly_time', 'calendly_booked')`
      )
      .bind(...web.map((w) => w.id))
      .first();
    eligioHorario = !!r?.h && !r?.b;
  }

  const vivas = citas.filter((c) => c.estado !== 'cancelada');
  const ultima = vivas[vivas.length - 1];
  const t = ahora();
  let estado;
  if (ultima?.no_show) estado = 'no_vino';
  else if (ultima) estado = ultima.inicio && ultima.inicio < t ? 'cita_realizada' : 'agendado';
  else if (citas.length) estado = 'cancelo';
  else if (bot.some((b) => b.agendada_at)) estado = 'agendado';
  else if (bot.some((b) => b.modo === 'cerrado' || b.modo === 'silencio') || etiquetas.includes('no_paciente')) estado = 'cerrado';
  else if (etiquetas.some((e) => listoTags.includes(e)) || eligioHorario || fase >= 4) estado = 'listo';
  else if (fase >= (cfg.calificado ?? 2) || quiz) estado = 'calificado';
  else if (bot.length) estado = 'conversando';
  else estado = 'nuevo';

  const actividad = max(
    p.ultima_actividad,
    ...bot.flatMap((b) => [b.ultimo_cliente_at, b.ultimo_humano_at, b.creado]),
    ...citas.map((c) => c.creado),
    ...web.map((w) => w.actualizado)
  );
  const reciente = actividad && Date.now() - new Date(actividad.replace(' ', 'T') + 'Z').getTime() < 7 * 864e5;
  const temperatura = ['agendado', 'cita_realizada', 'cerrado', 'cliente', 'no_vino', 'cancelo'].includes(estado)
    ? null
    : estado === 'listo' || quiz?.temperatura === 'caliente'
      ? 'caliente'
      : (estado === 'calificado' || estado === 'conversando') && reciente
        ? 'tibio'
        : 'frio';
  const nombre = p.nombre || bot.find((b) => b.nombre)?.nombre || web.find((w) => w.nombre)?.nombre || citas.find((c) => c.nombre)?.nombre || null;

  await db
    .prepare('UPDATE crm_persona SET estado = ?, temperatura = ?, nombre = ?, ultima_actividad = ? WHERE id = ?')
    .bind(estado, temperatura, nombre, actividad, id)
    .run();
}

/* --- Instagram ↔ WhatsApp por nombre ------------------------------------------------- */

/** "Laurita.Gonzalez.oc" → ["laurita", "gonzalez", "oc"] */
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

/** Le pregunta a Claude si dos perfiles son la misma persona. */
async function preguntarIA(env, a, b) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const response = await client.messages.create({
    model: 'claude-haiku-5-5',
    max_tokens: 1024,
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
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
    system:
      'Sos el CRM de una agencia de marketing para profesionales de la salud. Te paso dos contactos del mismo cliente: ' +
      'uno escribió por Instagram y otro por WhatsApp. Decidí si es la misma persona. Mirá el nombre, el usuario de ' +
      'Instagram (suele tener apodos, diminutivos, números o el apellido pegado), las fechas (la misma persona suele ' +
      'pasar de Instagram a WhatsApp en pocos días) y lo que respondió. Confianza "alta" solo si el nombre y el apellido ' +
      'coinciden de forma clara o hay un dato que lo confirma; un nombre de pila común solo no alcanza. Respondé en español, ' +
      'la razón en una oración.',
    messages: [{ role: 'user', content: JSON.stringify({ instagram: a, whatsapp: b }) }],
  });
  if (response.stop_reason === 'refusal') return null;
  const texto = response.content.find((x) => x.type === 'text')?.text;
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
 * duda queda como sugerencia para confirmar en el panel.
 */
export async function unificarPendientes(env) {
  const db = env.DB;
  const { results: igs } = await db
    .prepare(
      `SELECT p.id, p.cliente, b.* FROM crm_persona p
       JOIN crm_identidad i ON i.persona_id = p.id AND i.tipo = 'bot' AND i.valor LIKE 'ig:%'
       JOIN bot_contacto b ON b.cliente = p.cliente AND b.contacto = i.valor
       WHERE p.unida_a IS NULL AND p.ultima_actividad > datetime('now', '-60 days')
         AND NOT EXISTS (SELECT 1 FROM crm_identidad t WHERE t.persona_id = p.id AND t.tipo = 'tel')
       ORDER BY p.ultima_actividad DESC LIMIT 200`
    )
    .all();
  if (!igs.length) return;
  const clientes = [...new Set(igs.map((x) => x.cliente))];
  let consultas = 0;
  for (const cliente of clientes) {
    const { results: was } = await db
      .prepare(
        `SELECT p.id AS pid, b.* FROM crm_persona p
         JOIN crm_identidad i ON i.persona_id = p.id AND i.tipo = 'bot' AND i.valor NOT LIKE 'ig:%'
         JOIN bot_contacto b ON b.cliente = p.cliente AND b.contacto = i.valor
         WHERE p.cliente = ? AND p.unida_a IS NULL AND p.ultima_actividad > datetime('now', '-90 days')
           AND NOT EXISTS (SELECT 1 FROM crm_identidad t WHERE t.persona_id = p.id AND t.tipo = 'bot' AND t.valor LIKE 'ig:%')`
      )
      .bind(cliente)
      .all();
    const { results: vistas } = await db
      .prepare('SELECT a, b FROM crm_sugerencia WHERE cliente = ?')
      .bind(cliente)
      .all();
    const ya = new Set(vistas.map((v) => v.a + '-' + v.b));

    for (const ig of igs.filter((x) => x.cliente === cliente)) {
      const candidatos = was
        .map((w) => ({ w, s: parecido([ig.nombre, ig.usuario_ig], [w.nombre]) }))
        .filter((x) => x.s >= 0.5 && !ya.has(x.w.pid + '-' + ig.id))
        .sort((x, y) => y.s - x.s)
        .slice(0, 2);
      for (const { w, s } of candidatos) {
        let r = null;
        if (consultas < MAX_IA) {
          consultas++;
          r = await preguntarIA(env, resumen(ig), resumen(w)).catch((e) => {
            console.log('IA unificar', e?.message);
            return null;
          });
        }
        const estado = r && r.misma && r.confianza === 'alta' && s >= 0.5 ? 'unida' : r && !r.misma ? 'rechazada' : 'pendiente';
        await db
          .prepare('INSERT OR IGNORE INTO crm_sugerencia (cliente, a, b, puntaje, razon, estado) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(cliente, w.pid, ig.id, s, r?.razon || (r ? null : 'Nombres parecidos (sin revisión de la IA).'), estado === 'unida' ? 'pendiente' : estado)
          .run();
        ya.add(w.pid + '-' + ig.id);
        // La persona de WhatsApp queda como principal; la de Instagram se une a ella.
        if (estado === 'unida') {
          await unir(db, w.pid, ig.id);
          break;
        }
      }
    }
  }
}
