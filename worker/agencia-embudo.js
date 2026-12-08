/**
 * Embudo semanal con cuello de botella: GET /api/agencia/embudo?cliente=&semana=AAAA-MM-DD (lunes).
 *
 * Cohortes por semana (lunes a domingo, hora de Argentina): la gente que ENTRÓ esa semana
 * (llegó a la página o escribió al bot) y hasta dónde llegó, aunque haya sido después.
 * Por cada paso: n, tasa contra el paso anterior, base (tasa de las 4 semanas anteriores,
 * ponderada) y desvío. El cuello de la semana es el paso que más gente perdió de más contra
 * su base (con al menos MIN_MUESTRA personas en el paso anterior). El cuello estructural es
 * el paso con la tasa más baja de la cadena.
 *
 * Cortes: total, frío, retargeting (por el nombre del conjunto o la campaña: "RT") y orgánico.
 *
 * Cada semana de cada cliente se calcula una vez y se guarda en embudo_semana: se recalcula
 * a los 30 minutos si es reciente y a las 12 horas si ya pasaron 3 semanas (lo de abajo del
 * embudo, vinieron y cerraron, sigue cambiando un tiempo).
 */
import { normAd, traficoDe } from './crm.js';

const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
const CORTES = ['total', 'frio', 'retargeting', 'organico'];
const MIN_MUESTRA = 8;
const SEMANAS = 5;
/** Días que tarda en "madurar" lo de abajo del embudo (vinieron, cerraron): antes no se compara. */
const MADURA_DIAS = 14;
const VERSION = 6; // subir cuando cambie la forma de los datos guardados

const todas = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const diaMas = (dia, n) => new Date(Date.parse(dia + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const utc = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const LANDING = "(pagina = '/' OR pagina LIKE '/hl%')";

const CALIF = new Set(['calificado', 'listo', 'agendado', 'cita_realizada', 'no_vino', 'cancelo', 'cliente', 'no_cerro']);
const AGEND = new Set(['agendado', 'cita_realizada', 'no_vino', 'cancelo', 'cliente', 'no_cerro']);
const VINIERON = new Set(['cita_realizada', 'cliente', 'no_cerro']);

/** Lunes de la semana pedida o, sin semana, de la última semana completa (como Anuncios). */
export function semanaEmbudo(lunes) {
  if (DIA_RE.test(lunes || '')) {
    const d = new Date(lunes + 'T00:00:00Z');
    const l = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    return { lunes: l, domingo: diaMas(l, 6) };
  }
  const hoy = new Date(Date.now() - 3 * 36e5);
  const dow = (hoy.getUTCDay() + 6) % 7;
  const l = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() - dow - 7)).toISOString().slice(0, 10);
  return { lunes: l, domingo: diaMas(l, 6) };
}

/* --- Definición de los embudos ------------------------------------------------------- */

/**
 * Pasos: [id, nombre, fuente, opciones]. fuente: meta (Meta Ads, por semana), web (registro de
 * visitas), bot (WhatsApp/Instagram), crm (estado de la persona), conteo (eventos sueltos).
 * desde: primer día en que se mide (las semanas que empiezan antes no lo tienen).
 * tarde: tarda en pasar (vinieron, cerraron): las semanas recientes no se comparan.
 */
const PASOS_QUIZ = [
  ['impresiones', 'Impresiones', 'meta'],
  ['clics', 'Clics al link', 'meta'],
  ['llegaron', 'Llegaron a /plan', 'web'],
  ...[1, 2, 3, 4, 5, 6].map((k) => [`p${k}`, k === 1 ? 'Empezaron (pregunta 1)' : `Pregunta ${k}`, 'web']),
  ['form', 'Vieron el formulario', 'web', { desde: '2026-12-09' }],
  ['datos', 'Dejaron sus datos', 'web'],
  ['wa', 'Tocaron WhatsApp', 'web'],
  ['escribieron', 'Escribieron a Cleo', 'bot'],
  ['calificaron', 'Calificaron', 'crm'],
  ['agendaron', 'Agendaron la llamada', 'crm'],
  ['vinieron', 'Vinieron', 'crm', { tarde: true }],
  ['cerraron', 'Cerraron', 'crm', { tarde: true }],
];
const PASOS_LANDING = [
  ['impresiones', 'Impresiones', 'meta'],
  ['clics', 'Clics al link', 'meta'],
  ['llegaron', 'Llegaron a la landing', 'web'],
  ['casos', 'Vieron los casos', 'web'],
  ['play', 'Le dieron play al video', 'web'],
  ['v50', 'Vieron la mitad', 'web'],
  ['v90', 'Vieron el 90 %', 'web'],
  ['agenda', 'Llegaron a la agenda', 'web'],
  ['contacto', 'Eligieron horario o tocaron WhatsApp', 'web'],
  ['reservaron', 'Reservaron o escribieron', 'bot'],
  ['vinieron', 'Vinieron', 'crm', { tarde: true }],
  ['cerraron', 'Cerraron', 'crm', { tarde: true }],
];
const PASOS_RECURSO = [
  ['links', 'Cleo mandó el link', 'conteo'],
  ['abrieron', 'Abrieron /recurso', 'web'],
  ['registro', 'Se registraron', 'web'],
  ['encuesta', 'Completaron la encuesta', 'web'],
  ['h1', 'Generaron 1 herramienta', 'web'],
  ['h2', 'Generaron 2 o más', 'web'],
  ['popup', 'Vieron un cartel o contacto', 'web', { desde: '2026-12-09' }],
  ['wa', 'Tocaron WhatsApp', 'web'],
  ['escribieron', 'Escribieron después', 'bot'],
  ['agendaron', 'Agendaron la llamada', 'crm'],
  ['cerraron', 'Cerraron', 'crm', { tarde: true }],
];
function pasosBot(cfg, conMeta) {
  const nombres = cfg.fases || [];
  const fases = cfg.embudo_fases || nombres.map((_, i) => i).filter((i) => i >= 1);
  return [
    ...(conMeta
      ? [
          ['impresiones', 'Impresiones', 'meta'],
          ['conv_meta', 'Conversaciones iniciadas (Meta)', 'meta'],
        ]
      : []),
    ['escribieron', conMeta ? 'Escribieron al bot' : 'Escribieron', 'bot'],
    ...fases.map((f) => [`f${f}`, `Fase: ${nombres[f] || f}`, 'bot']),
    ['agendaron', 'Agendaron', 'crm'],
    ['confirmaron', 'Confirmaron', 'bot', { tarde: true }],
    ['vinieron', 'Vinieron', 'crm', { tarde: true }],
    ['cerraron', 'Cerraron', 'crm', { tarde: true }],
  ];
}

function embudosDe(cliente, cfg) {
  if (cliente === 'gravity')
    return [
      { id: 'quiz', nombre: 'A · Quiz (/plan)', pasos: PASOS_QUIZ },
      { id: 'landing', nombre: 'B · Landing (/)', pasos: PASOS_LANDING },
      { id: 'recurso', nombre: 'C · Recurso (link de Cleo)', pasos: PASOS_RECURSO },
      { id: 'bot', nombre: 'D · Cleo (todas las charlas)', pasos: pasosBot(cfg, false) },
    ];
  return [{ id: 'bot', nombre: 'Anuncios → WhatsApp', pasos: pasosBot(cfg, true) }];
}

/* --- Cálculo de una semana ----------------------------------------------------------- */

const cero = () => ({ total: 0, frio: 0, retargeting: 0, organico: 0 });
const sumar = (o, trafico, x = 1) => {
  o.total += x;
  o[trafico] = (o[trafico] || 0) + x;
};
const RANGO_TRAFICO = { organico: 0, frio: 1, retargeting: 2 };
const peor = (a, b) => ((RANGO_TRAFICO[b] || 0) > (RANGO_TRAFICO[a] || 0) ? b : a);

/** Una visita es paga si vino con utm_medium=paid o con ad_id. */
const sesionPaga = (s) => s.utm_medium === 'paid' || !!s.ad_id || (s.utm_source === 'meta' && !s.utm_medium);

/**
 * Cuenta cada paso de la cadena (cada persona solo cuenta en un paso si pasó por todos los
 * anteriores medidos). miembros: [{trafico, pasos: Set de ids}].
 */
function contarCadena(pasos, miembros, medido) {
  const out = {};
  const cadena = pasos.filter(([id, , fuente]) => fuente !== 'meta' && fuente !== 'conteo' && medido(id));
  for (const [id] of cadena) out[id] = cero();
  for (const m of miembros) {
    for (const [id] of cadena) {
      if (!m.pasos.has(id)) break;
      sumar(out[id], m.trafico);
    }
  }
  return out;
}

/** Lunes (hora de Argentina) de un momento en UTC. */
const SEM = (col) => `date(${col}, '-3 hours', '-6 days', 'weekday 1')`;

/**
 * Calcula varias semanas con una sola tanda de consultas (D1 cuenta consultas por pedido:
 * 50 en el plan gratis), agrupadas por semana. Devuelve Map lunes → datos.
 */
async function calcularSemanas(db, cliente, cfg, lista) {
  const desde = `${lista[0]} 03:00:00`;
  const hasta = `${diaMas(lista[lista.length - 1], 7)} 03:00:00`;
  const lunes = lista[0];
  const domingo = diaMas(lista[lista.length - 1], 6);
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const consultas = [
    // 0. Meta por anuncio (las acciones vienen en JSON por día).
    q(
      `SELECT date(fecha, '-6 days', 'weekday 1') AS sem, ad_id, GROUP_CONCAT(DISTINCT fecha) AS dias, MAX(nombre) AS nombre, MAX(campana) AS campana, MAX(conjunto) AS conjunto,
         SUM(gasto) AS gasto, SUM(impresiones) AS impresiones, SUM(clics) AS clics,
         SUM(json_extract(acciones, '$.link_click')) AS link_click,
         SUM(json_extract(acciones, '$.landing_page_view')) AS lpv,
         SUM(json_extract(acciones, '$."onsite_conversion.messaging_conversation_started_7d"')) AS conv,
         SUM(json_extract(acciones, '$."onsite_conversion.messaging_first_reply"')) AS primera_resp
       FROM ads_dia WHERE cliente = ? AND fecha >= ? AND fecha <= ? GROUP BY 1, ad_id`,
      cliente, lunes, domingo
    ),
    // 1. Cohorte del bot: los que escribieron por primera vez esta semana.
    q(
      `SELECT ${SEM('b.creado')} AS sem, date(b.creado, '-3 hours') AS dia, b.contacto, b.fase, b.agendada_at, b.cita_estado, b.ultimo_cliente_at, b.anuncio_id,
         cp.id AS pid, COALESCE(cp.estado_manual, cp.estado) AS estado, cp.anuncio_trafico AS trafico,
         (SELECT MAX(c.estado IN ('confirmada', 'recordada')) FROM bot_cita c WHERE c.cliente = b.cliente AND c.contacto = b.contacto) AS conf,
         (SELECT MIN(c.inicio) FROM bot_cita c WHERE c.cliente = b.cliente AND c.contacto = b.contacto
            AND (c.asistencia = 'no_vino' OR (c.asistencia IS NULL AND c.no_show = 1))) AS no_vino_at,
         (SELECT MAX(c.creado) FROM bot_cita c WHERE c.cliente = b.cliente AND c.contacto = b.contacto AND c.estado <> 'cancelada') AS ultima_cita,
         (SELECT MIN(e.at) FROM bot_evento e WHERE e.cliente = b.cliente AND e.contacto = b.contacto AND e.tipo = 'seguimiento') AS seg_at,
         (SELECT SUM(z.monto) FROM crm_cierre z JOIN crm_persona zp ON zp.id = z.persona_id
            WHERE COALESCE(zp.unida_a, zp.id) = cp.id AND z.resultado = 'cerro') AS ingresos
       FROM bot_contacto b
       LEFT JOIN crm_identidad i ON i.cliente = b.cliente AND i.tipo = 'bot' AND i.valor = b.contacto
       LEFT JOIN crm_persona p0 ON p0.id = i.persona_id
       LEFT JOIN crm_persona cp ON cp.id = COALESCE(p0.unida_a, p0.id)
       WHERE b.cliente = ? AND b.creado >= ? AND b.creado < ? AND b.etiquetas NOT LIKE '%"contacto_previo"%'`,
      cliente, desde, hasta
    ),
    // 2. Tiempo de respuesta del equipo (pases de la semana).
    q(
      `SELECT ${SEM('p.at')} AS sem, (julianday(MIN(h.at)) - julianday(p.at)) * 1440 AS minutos
       FROM bot_evento p JOIN bot_evento h ON h.cliente = p.cliente AND h.contacto = p.contacto AND h.tipo = 'humano' AND h.at >= p.at
       WHERE p.cliente = ? AND p.tipo = 'pase' AND p.at >= ? AND p.at < ?
       GROUP BY p.contacto, p.id`,
      cliente, desde, hasta
    ),
  ];
  if (cliente === 'gravity')
    consultas.push(
      // 3. Lo que hizo cada navegador esta semana en la web.
      q(
        `SELECT ${SEM('ts')} AS sem, vid,
           MAX(evento = 'page_view' AND pagina LIKE '/plan%') AS plan,
           MAX(CASE WHEN evento = 'quiz_step' THEN CAST(json_extract(dato, '$.step') AS INTEGER) END) AS q_step,
           MAX(evento = 'quiz_form_view') AS q_form, MAX(evento = 'quiz_lead') AS q_lead,
           MAX(evento = 'whatsapp_click' AND pagina LIKE '/plan%') AS q_wa,
           MAX(evento = 'page_view' AND ${LANDING}) AS l_in,
           MAX(evento = 'section_view' AND json_extract(dato, '$.id') = 'casos-de-exito' AND ${LANDING}) AS l_casos,
           MAX(evento = 'vsl_play' AND ${LANDING}) AS l_play, MAX(evento = 'vsl_50' AND ${LANDING}) AS l_50,
           MAX(evento = 'vsl_90' AND ${LANDING}) AS l_90,
           MAX(((evento = 'section_view' AND json_extract(dato, '$.id') = 'agenda') OR evento = 'calendar_click') AND ${LANDING}) AS l_agenda,
           MAX(evento = 'calendly_time') AS l_hora, MAX(evento = 'calendly_booked') AS l_reservo,
           MAX(evento = 'whatsapp_click' AND ${LANDING}) AS l_wa,
           MAX(evento = 'page_view' AND pagina LIKE '/recurso%') AS r_in,
           MAX(evento = 'recurso_registro') AS r_reg, MAX(evento = 'recurso_encuesta') AS r_enc,
           COUNT(DISTINCT CASE WHEN evento IN ('recurso_oferta_ok', 'recurso_avatar_ok', 'recurso_guion_ok') THEN evento END) AS r_ok,
           MAX(evento IN ('recurso_cartel_visto', 'recurso_contacto_visto')) AS r_popup,
           MIN(CASE WHEN evento = 'whatsapp_click' AND pagina LIKE '/recurso%' THEN ts END) AS r_wa_at
         FROM eventos_web WHERE ts >= ? AND ts < ? GROUP BY 1, vid`,
        desde, hasta
      ),
      // 4. Visitas de la semana (para frío / retargeting / orgánico y la pérdida clic → visita).
      q(
        `SELECT ${SEM('inicio')} AS sem, date(inicio, '-3 hours') AS dia, vid, pagina_entrada, utm_source, utm_medium, utm_campaign, utm_term, utm_content, ad_id
         FROM sesiones WHERE inicio >= ? AND inicio < ?`,
        desde, hasta
      ),
      // 5. Carteles y contactos del recurso.
      q(
        `SELECT ${SEM('ts')} AS sem, evento, json_extract(dato, '$.m') AS m, json_extract(dato, '$.como') AS como, COUNT(DISTINCT vid) AS n
         FROM eventos_web WHERE ts >= ? AND ts < ? AND evento IN ('recurso_cartel_visto', 'recurso_cartel_cerrado', 'recurso_contacto_visto')
         GROUP BY 1, 2, 3, 4`,
        desde, hasta
      ),
      // 6. Clics a WhatsApp del recurso, por origen (el primero de cada navegador).
      q(
        `SELECT ${SEM('ts')} AS sem, vid, json_extract(dato, '$.source') AS source, MIN(ts) AS ts
         FROM eventos_web WHERE ts >= ? AND ts < ? AND evento = 'whatsapp_click' AND pagina LIKE '/recurso%' GROUP BY 1, 2, 3`,
        desde, hasta
      ),
      // 7. Links que mandó Cleo (eventos link_web del bot, desde la fase 3).
      q(
        `SELECT ${SEM('at')} AS sem, json_extract(detalle, '$.destino') AS destino, COUNT(*) AS n FROM bot_evento
         WHERE cliente = 'gravity' AND tipo = 'link_web' AND at >= ? AND at < ? GROUP BY 1, 2`,
        desde, hasta
      )
    );
  const r = (await db.batch(consultas)).map((x) => x.results || []);
  // Persona y CRM de cada navegador (Gravity), una vez para todas las semanas.
  const personas = new Map();
  if (cliente === 'gravity') {
    const vids = [...new Set(r[3].map((w) => w.vid))];
    for (let k = 0; k < vids.length; k += 400) {
      const filas = await todas(
        db,
        `SELECT v.vid, cp.id AS pid, COALESCE(cp.estado_manual, cp.estado) AS estado,
           (SELECT MAX(b.ultimo_cliente_at) FROM crm_identidad i2 JOIN bot_contacto b ON b.cliente = i2.cliente AND b.contacto = i2.valor
              WHERE i2.persona_id = cp.id AND i2.tipo = 'bot') AS ult_msg
         FROM visitantes v
         JOIN crm_identidad i ON i.cliente = 'gravity' AND i.tipo = 'web' AND i.valor = CAST(v.persona_id AS TEXT)
         JOIN crm_persona p0 ON p0.id = i.persona_id
         JOIN crm_persona cp ON cp.id = COALESCE(p0.unida_a, p0.id)
         WHERE v.persona_id IS NOT NULL AND v.vid IN (SELECT value FROM json_each(?))`,
        JSON.stringify(vids.slice(k, k + 400))
      );
      for (const f of filas) personas.set(f.vid, f);
    }
  }
  const out = new Map();
  for (const l of lista) out.set(l, armarSemana(cliente, cfg, l, r.map((filas) => filas.filter((x) => x.sem === l)), personas));
  return out;
}

/** Los números de una semana a partir de sus filas (r: resultados de las consultas, solo de esa semana). */
function armarSemana(cliente, cfg, lunes, r, personas) {
  const medidoDesde = (op) => !op?.desde || op.desde <= lunes;
  const embudos = embudosDe(cliente, cfg);
  const opciones = new Map(embudos.flatMap((e) => e.pasos.map(([id, , , op]) => [`${e.id}.${id}`, op])));
  const medido = (eid) => (id) => medidoDesde(opciones.get(`${eid}.${id}`));
  const [ads, bots, resp] = r;

  /* Meta por anuncio, con su tráfico y (en Gravity) a qué embudo va. */
  const sesiones = r[4] || [];
  const destinoCampana = new Map();
  for (const s of sesiones) {
    if (!sesionPaga(s) || !s.utm_campaign) continue;
    const pag = String(s.pagina_entrada || '');
    const e = pag.startsWith('/plan') ? 'quiz' : pag === '/' || pag.startsWith('/hl') ? 'landing' : null;
    if (!e) continue;
    const k = normAd(s.utm_campaign);
    const c = destinoCampana.get(k) || { quiz: 0, landing: 0 };
    c[e]++;
    destinoCampana.set(k, c);
  }
  const embudoDeAnuncio = (a) => {
    const c = destinoCampana.get(normAd(a.campana));
    if (c) return c.landing > c.quiz ? 'landing' : 'quiz';
    return /landing|\bweb\b|\blp\b|home/i.test(`${a.campana} ${a.conjunto}`) ? 'landing' : 'quiz';
  };
  const meta = {}; // embudo → paso → cortes
  const sumarMeta = (eid, id, trafico, x) => {
    meta[eid] ??= {};
    meta[eid][id] ??= cero();
    if (x) sumar(meta[eid][id], trafico, x);
  };
  for (const a of ads) {
    a.trafico = traficoDe(a.campana, a.conjunto);
    const eid = cliente === 'gravity' ? embudoDeAnuncio(a) : 'bot';
    a.embudo = eid;
    sumarMeta(eid, 'impresiones', a.trafico, a.impresiones || 0);
    sumarMeta(eid, 'clics', a.trafico, a.link_click ?? a.clics ?? 0);
    // Conversaciones iniciadas: solo si Meta las mandó (las filas viejas no traen acciones).
    if (a.conv != null || meta[eid]?.conv_meta) sumarMeta(eid, 'conv_meta', a.trafico, a.conv || 0);
  }

  const pasos = {};
  const extra = {};

  /* Bot: cohorte de los que escribieron esta semana (una persona = una fila). */
  const porPersona = new Map();
  for (const b of bots) {
    const k = b.pid ? `p${b.pid}` : `c${b.contacto}`;
    const prev = porPersona.get(k);
    if (!prev || (b.fase || 0) > (prev.fase || 0)) porPersona.set(k, b);
  }
  const embBot = embudos.find((e) => e.id === 'bot');
  const miembrosBot = [...porPersona.values()].map((b) => {
    const trafico = b.trafico && b.trafico !== '' ? b.trafico : b.anuncio_id ? 'frio' : 'organico';
    const s = new Set(['escribieron']);
    for (const [id] of embBot.pasos) if (id[0] === 'f' && /^f\d+$/.test(id) && (b.fase || 0) >= Number(id.slice(1))) s.add(id);
    const agendo = !!b.agendada_at || AGEND.has(b.estado);
    if (agendo) s.add('agendaron');
    if (b.conf || b.cita_estado === 'confirmada' || VINIERON.has(b.estado)) s.add('confirmaron');
    if (VINIERON.has(b.estado)) s.add('vinieron');
    if (b.estado === 'cliente' || b.ingresos) s.add('cerraron');
    // Las fases se saltan (en Gravity el camino del quiz va de la 2 a la 5): quien llegó a una fase
    // pasó por las anteriores de la lista.
    let max = -1;
    embBot.pasos.forEach(([id], i) => s.has(id) && (max = i));
    embBot.pasos.forEach(([id, , fuente], i) => i <= max && fuente !== 'meta' && s.add(id));
    return { trafico, pasos: s, b };
  });
  pasos.bot = { ...(meta.bot || {}), ...contarCadena(embBot.pasos, miembrosBot, medido('bot')) };
  if (cliente !== 'gravity') {
    // Ya escribió: "escribieron" en total contra Meta solo cuenta a los que vinieron de anuncios.
    const ingresos = cero();
    const seg = { recibieron: 0, respondieron: 0 };
    const nv = { no_vinieron: 0, reprogramaron: 0 };
    for (const m of miembrosBot) {
      if (m.b.ingresos) sumar(ingresos, m.trafico, m.b.ingresos);
      if (m.b.seg_at) {
        seg.recibieron++;
        if (m.b.ultimo_cliente_at && m.b.ultimo_cliente_at > m.b.seg_at) seg.respondieron++;
      }
      if (m.b.no_vino_at) {
        nv.no_vinieron++;
        if (m.b.ultima_cita && m.b.ultima_cita > m.b.no_vino_at) nv.reprogramaron++;
      }
    }
    extra.ingresos = ingresos;
    extra.seguimiento = seg;
    extra.no_vino = nv;
  }
  const mins = resp.map((x) => x.minutos).filter((x) => x != null).sort((a, b) => a - b);
  extra.respuesta = mins.length ? { mediana: mins[Math.floor(mins.length / 2)], casos: mins.length } : null;

  /* Pérdida clic → llegada por anuncio. Solo se comparan los días que Meta ya mandó (manda una vez
     por día: la semana en curso tiene menos días de Meta que de visitas). En Gravity los anuncios con
     el mismo nombre (el mismo anuncio en varios conjuntos) van juntos: sin ad_id en la URL el cruce
     es por nombre y no se puede saber de cuál de ellos vino la visita. */
  const diasMeta = new Set(ads.flatMap((a) => String(a.dias || '').split(',').filter(Boolean)));
  const metaHasta = [...diasMeta].sort().pop() || null;
  const claveAd = (a) => (cliente === 'gravity' ? `${normAd(a.nombre)}|${a.trafico}` : a.ad_id);
  const grupos = new Map();
  for (const a of ads) {
    if (!(a.gasto > 0 || a.link_click || a.conv)) continue;
    const k = claveAd(a);
    const g = grupos.get(k);
    if (!g) {
      grupos.set(k, { ad_id: a.ad_id, nombre: a.nombre, embudo: a.embudo, trafico: a.trafico, gasto: a.gasto || 0,
        clics: a.link_click ?? a.clics ?? 0, lpv: a.lpv || null, conv: a.conv || null, llegaron: 0, anuncios: 1, _g: a.gasto || 0 });
      continue;
    }
    g.gasto += a.gasto || 0;
    g.clics += a.link_click ?? a.clics ?? 0;
    if (a.lpv) g.lpv = (g.lpv || 0) + a.lpv;
    if (a.conv) g.conv = (g.conv || 0) + a.conv;
    g.anuncios++;
    if ((a.gasto || 0) > g._g) Object.assign(g, { ad_id: a.ad_id, _g: a.gasto || 0 });
  }
  if (cliente === 'gravity') {
    const vistos = new Set();
    for (const s of sesiones) {
      if (!sesionPaga(s) || !diasMeta.has(s.dia)) continue;
      const a = s.ad_id
        ? ads.find((x) => x.ad_id === s.ad_id)
        : s.utm_content
          ? ads.find((x) => normAd(x.nombre).startsWith(normAd(s.utm_content).slice(0, 95)))
          : null;
      const g = a && grupos.get(claveAd(a));
      if (!g || vistos.has(`${claveAd(a)}|${s.vid}`)) continue;
      vistos.add(`${claveAd(a)}|${s.vid}`);
      g.llegaron++;
    }
  } else {
    for (const b of bots) {
      const g = b.anuncio_id && diasMeta.has(b.dia) && grupos.get(b.anuncio_id);
      if (g) g.llegaron++;
    }
  }
  const tablas = {
    perdida: [...grupos.values()].map(({ _g, ...g }) => g).sort((a, b) => b.gasto - a.gasto),
    meta_hasta: metaHasta,
  };

  if (cliente === 'gravity') {
    const [, , , web, , carteles, clicsRec, links] = r;
    // Tráfico de cada navegador esta semana: el de su visita paga (si tuvo), si no orgánico.
    const traficoVid = new Map();
    for (const s of sesiones) {
      const t = sesionPaga(s) ? traficoDe(s.utm_campaign, s.utm_term) : 'organico';
      traficoVid.set(s.vid, peor(traficoVid.get(s.vid) || 'organico', t));
    }
    // Una persona con varios navegadores cuenta una vez (se juntan sus pasos).
    const juntar = (filtro, pasosDe) => {
      const m = new Map();
      for (const w of web) {
        if (!filtro(w)) continue;
        const p = personas.get(w.vid);
        const k = p?.pid ? `p${p.pid}` : `v${w.vid}`;
        const prev = m.get(k) || { trafico: 'organico', pasos: new Set() };
        prev.trafico = peor(prev.trafico, traficoVid.get(w.vid) || 'organico');
        for (const id of pasosDe(w, p || {})) prev.pasos.add(id);
        m.set(k, prev);
      }
      return [...m.values()];
    };
    const crm = (p, s) => {
      if (CALIF.has(p.estado)) s.push('calificaron');
      if (AGEND.has(p.estado)) s.push('agendaron');
      if (VINIERON.has(p.estado)) s.push('vinieron');
      if (p.estado === 'cliente') s.push('cerraron');
      return s;
    };
    const quiz = juntar(
      (w) => w.plan,
      (w, p) => {
        const s = ['llegaron'];
        for (let k = 1; k <= 6; k++) if ((w.q_step || 0) >= k) s.push(`p${k}`);
        // El formulario aparece después de la pregunta 6: si dejó datos, lo vio.
        if (w.q_form || w.q_lead) s.push('form');
        if (w.q_lead) s.push('datos');
        if (w.q_wa) s.push('wa');
        if (p.ult_msg) s.push('escribieron');
        return crm(p, s);
      }
    );
    const landing = juntar(
      (w) => w.l_in,
      (w, p) => {
        const s = ['llegaron'];
        if (w.l_casos) s.push('casos');
        if (w.l_play) s.push('play');
        if (w.l_50) s.push('v50');
        if (w.l_90) s.push('v90');
        if (w.l_agenda) s.push('agenda');
        if (w.l_hora || w.l_wa) s.push('contacto');
        if (w.l_reservo || (w.l_wa && p.ult_msg)) s.push('reservaron');
        return crm(p, s);
      }
    );
    const recurso = juntar(
      (w) => w.r_in,
      (w, p) => {
        const s = ['abrieron'];
        if (w.r_reg) s.push('registro');
        if (w.r_enc) s.push('encuesta');
        if (w.r_ok >= 1) s.push('h1');
        if (w.r_ok >= 2) s.push('h2');
        if (w.r_popup) s.push('popup');
        if (w.r_wa_at) s.push('wa');
        if (w.r_wa_at && p.ult_msg && p.ult_msg > w.r_wa_at) s.push('escribieron');
        const c = crm(p, []);
        return s.concat(c.filter((x) => x !== 'calificaron' && x !== 'vinieron'));
      }
    );
    // En la landing el video y los casos no son obligatorios: la cadena es "llegó → … → reservó".
    // Para no cortar a quien agenda sin ver el video, se marcan como pasados los pasos anteriores
    // al último que hizo.
    const completar = (lista, def) =>
      lista.forEach((m) => {
        let max = -1;
        def.forEach(([id], i) => m.pasos.has(id) && (max = i));
        def.forEach(([id, , fuente], i) => i <= max && fuente !== 'meta' && fuente !== 'conteo' && m.pasos.add(id));
      });
    completar(landing, PASOS_LANDING);
    pasos.quiz = { ...(meta.quiz || {}), ...contarCadena(PASOS_QUIZ, quiz, medido('quiz')) };
    pasos.landing = { ...(meta.landing || {}), ...contarCadena(PASOS_LANDING, landing, medido('landing')) };
    pasos.recurso = contarCadena(PASOS_RECURSO, recurso, medido('recurso'));
    const nLinks = links.filter((l) => /recurso/.test(String(l.destino || ''))).reduce((s, l) => s + l.n, 0);
    if (nLinks) pasos.recurso.links = { total: nLinks, frio: 0, retargeting: 0, organico: 0 };

    // Tabla de carteles y contactos del recurso: visto, cerrado (y cómo), clic, escribieron.
    const ORIGEN = { oferta: 'cartel', completo: 'exclusivo', limite: 'limite_cartel', aviso_avatar: 'avatar', aviso_copiar: 'copiar' };
    const pop = new Map();
    const fila = (m) => {
      if (!pop.has(m)) pop.set(m, { m, tipo: '', vistos: 0, cerrados: 0, como: {}, clics: 0, escribieron: 0 });
      return pop.get(m);
    };
    for (const c of carteles) {
      const f = fila(c.m);
      if (c.evento === 'recurso_contacto_visto') {
        f.tipo = 'fijo';
        f.vistos += c.n;
      } else if (c.evento === 'recurso_cartel_visto') {
        f.tipo ||= String(c.m).startsWith('aviso_') ? 'aviso' : 'cartel';
        f.vistos += c.n;
      } else {
        f.cerrados += c.n;
        f.como[c.como || 'boton'] = (f.como[c.como || 'boton'] || 0) + c.n;
      }
    }
    for (const c of clicsRec) {
      const origen = String(c.source || '').replace(/^recurso_/, '');
      const m = Object.keys(ORIGEN).find((k) => ORIGEN[k] === origen) || origen;
      const f = fila(m);
      f.clics++;
      const p = personas.get(c.vid);
      if (p?.ult_msg && p.ult_msg > c.ts) f.escribieron++;
    }
    tablas.carteles = [...pop.values()].sort((a, b) => b.vistos - a.vistos || b.clics - a.clics);
  }

  return { v: VERSION, lunes, pasos, extra, tablas };
}

/* --- Semanas guardadas ----------------------------------------------------------------- */

function vencida(lunes, calculado) {
  const fin = Date.parse(`${diaMas(lunes, 7)}T03:00:00Z`);
  const edad = Date.now() - Date.parse(String(calculado).replace(' ', 'T') + 'Z');
  const pasaron = Date.now() - fin;
  const ttl = pasaron < 21 * 864e5 ? 30 * 6e4 : 12 * 36e5;
  return edad > ttl;
}

async function semanas(db, cliente, cfg, lunesLista) {
  const guardadas = await todas(
    db,
    'SELECT semana, datos, calculado FROM embudo_semana WHERE cliente = ? AND semana IN (SELECT value FROM json_each(?))',
    cliente,
    JSON.stringify(lunesLista)
  );
  const out = new Map();
  for (const g of guardadas) {
    try {
      const d = JSON.parse(g.datos);
      if (d.v === VERSION && !vencida(g.semana, g.calculado)) out.set(g.semana, d);
    } catch {}
  }
  // Las que faltan (o vencieron), de una: desde la primera que falta hasta la última.
  const faltan = lunesLista.filter((l) => !out.has(l) && Date.parse(`${l}T03:00:00Z`) <= Date.now());
  const nuevas = [];
  if (faltan.length) {
    const tramo = lunesLista.filter((l) => l >= faltan[0] && l <= faltan[faltan.length - 1]);
    const calc = await calcularSemanas(db, cliente, cfg, tramo);
    for (const [l, d] of calc) {
      out.set(l, d);
      nuevas.push(d);
    }
  }
  if (nuevas.length)
    await db.batch(
      nuevas.map((d) =>
        db
          .prepare(
            `INSERT INTO embudo_semana (cliente, semana, datos, calculado) VALUES (?, ?, ?, datetime('now'))
             ON CONFLICT (cliente, semana) DO UPDATE SET datos = excluded.datos, calculado = excluded.calculado`
          )
          .bind(cliente, d.lunes, JSON.stringify(d))
      )
    );
  return out;
}

/* --- Tasas, base y cuello de botella ------------------------------------------------------ */

function analizar(def, datosSemanas, lunesLista, corte) {
  const pasos = def.pasos;
  const actual = lunesLista[lunesLista.length - 1];
  const madura = (l) => Date.now() - Date.parse(`${diaMas(l, 7)}T03:00:00Z`) > MADURA_DIAS * 864e5;
  const valor = (l, id) => {
    const n = datosSemanas.get(l)?.pasos?.[def.id]?.[id];
    if (!n) return null;
    return n[corte] ?? 0;
  };
  // Primer paso propio (web/bot) después de Meta: contra Meta en "total" solo cuenta lo pago.
  const primeroPropio = pasos.findIndex(([, , f]) => f !== 'meta' && f !== 'conteo');
  const numerador = (l, i) => {
    const id = pasos[i][0];
    const n = datosSemanas.get(l)?.pasos?.[def.id]?.[id];
    if (!n) return null;
    if (i === primeroPropio && corte === 'total' && pasos[i - 1]?.[2] === 'meta') return (n.frio || 0) + (n.retargeting || 0);
    return n[corte] ?? 0;
  };
  const filas = pasos.map(([id, nombre, fuente, op], i) => {
    const serieN = lunesLista.map((l) => valor(l, id));
    // Paso anterior esa semana. Solo se saltean los pasos que todavía no se medían (con "desde");
    // si el anterior no tiene dato por otra razón (Meta sin acciones), no hay tasa.
    const previo = (l) => {
      for (let j = i - 1; j >= 0; j--) {
        const v = valor(l, pasos[j][0]);
        if (v != null) return { j, v };
        if (!pasos[j][3]?.desde) return null;
      }
      return null;
    };
    const tasaDe = (l) => {
      const num = i ? numerador(l, i) : null;
      const p = previo(l);
      if (num == null || !p || !p.v) return null;
      // Más gente propia que la que contó Meta: Meta todavía no mandó todos los días (o cuenta otra cosa).
      if (pasos[p.j][2] === 'meta' && num > p.v) return { tasa: null, num, den: p.v, meta_parcial: true };
      return { tasa: num / p.v, num, den: p.v };
    };
    const serieTasa = lunesLista.map((l) => tasaDe(l)?.tasa ?? null);
    const t0 = tasaDe(actual);
    const t = t0?.tasa == null ? null : t0;
    // Base: las semanas anteriores con dato (ponderada: suma de llegadas / suma de salidas).
    let bn = 0;
    let bd = 0;
    for (const l of lunesLista.slice(0, -1)) {
      const x = tasaDe(l);
      if (!x || x.tasa == null || (op?.tarde && !madura(l))) continue;
      bn += x.num;
      bd += x.den;
    }
    // Con menos de MIN_MUESTRA personas en las semanas anteriores la base no es confiable.
    const base = bd >= MIN_MUESTRA ? bn / bd : null;
    const comparable = !!t && base != null && t.den >= MIN_MUESTRA && !(op?.tarde && !madura(actual));
    return {
      id,
      nombre,
      fuente,
      desde: op?.desde || null,
      tarde: !!op?.tarde,
      n: serieN[serieN.length - 1],
      serie: serieN,
      tasa: t?.tasa ?? null,
      serie_tasa: serieTasa,
      base,
      // Los pasos que tardan (vinieron, cerraron) no se comparan hasta que la semana madura.
      desvio: t && base != null && !(op?.tarde && !madura(actual)) ? t.tasa - base : null,
      // Gente perdida de más esta semana contra lo normal en este paso.
      perdidos_de_mas: comparable ? Math.round((base - t.tasa) * t.den) : null,
      comparable,
      pocos: !!t && t.den < MIN_MUESTRA,
      meta_parcial: !!t0?.meta_parcial,
    };
  });
  // Los pasos de Meta (impresiones → clics) se cuentan en impresiones, no en personas: se muestran, pero no compiten.
  const candidatos = filas.filter((f) => f.comparable && f.fuente !== 'meta' && f.perdidos_de_mas > 0 && f.desvio < 0);
  const cuello = candidatos.sort((a, b) => b.perdidos_de_mas - a.perdidos_de_mas)[0] || null;
  // Estructural: la tasa más baja de la cadena (sin Meta, que siempre es baja, y con muestra).
  const estructural =
    filas
      .filter((f, i) => i && f.tasa != null && f.fuente !== 'meta' && pasos[i - 1][2] !== 'meta' && !f.pocos && !(f.tarde && !madura(actual)))
      .sort((a, b) => a.tasa - b.tasa)[0] || null;
  const desdeDe = (f) => {
    const i = filas.indexOf(f);
    for (let j = i - 1; j >= 0; j--) if (filas[j].n != null) return filas[j].nombre;
    return null;
  };
  return {
    pasos: filas,
    cuello: cuello && { id: cuello.id, desde: desdeDe(cuello), hasta: cuello.nombre, tasa: cuello.tasa, base: cuello.base, perdidos_de_mas: cuello.perdidos_de_mas, n: filas[filas.indexOf(cuello) - 1]?.n },
    estructural: estructural && { id: estructural.id, desde: desdeDe(estructural), hasta: estructural.nombre, tasa: estructural.tasa },
    pocos_datos: !filas.some((f) => f.comparable),
  };
}

/** GET /api/agencia/embudo: cliente (o all: una línea por cliente) y semana (lunes). */
export async function embudoSemanal(db, cliente, lunes) {
  const semana = semanaEmbudo(lunes);
  const lunesLista = Array.from({ length: SEMANAS }, (_, i) => diaMas(semana.lunes, -7 * (SEMANAS - 1 - i)));
  const clientes = await todas(
    db,
    `SELECT slug, nombre, config FROM clientes WHERE 1 = 1${cliente !== 'all' ? ' AND slug = ?' : ''} ORDER BY slug`,
    ...(cliente !== 'all' ? [cliente] : [])
  );
  const res = [];
  for (const c of clientes) {
    const cfg = JSON.parse(c.config || '{}');
    const datos = await semanas(db, c.slug, cfg, lunesLista);
    const embudos = embudosDe(c.slug, cfg).map((def) => {
      const cortes = {};
      for (const corte of CORTES) cortes[corte] = analizar(def, datos, lunesLista, corte);
      return { id: def.id, nombre: def.nombre, cortes };
    });
    const sel = datos.get(semana.lunes) || {};
    // El cuello del cliente: el del embudo con más gente perdida de más (corte total).
    const cuellos = embudos.map((e) => e.cortes.total.cuello && { embudo: e.nombre, ...e.cortes.total.cuello }).filter(Boolean);
    const cuello = cuellos.sort((a, b) => b.perdidos_de_mas - a.perdidos_de_mas)[0] || null;
    if (cliente === 'all') res.push({ cliente: c.slug, nombre: c.nombre, cuello });
    else
      res.push({
        cliente: c.slug,
        nombre: c.nombre,
        cuello,
        embudos,
        extra: sel.extra || {},
        tablas: sel.tablas || {},
        extra_semanas: lunesLista.map((l) => datos.get(l)?.extra || null),
      });
  }
  return { semana, semanas: lunesLista, minimo: MIN_MUESTRA, clientes: res };
}
