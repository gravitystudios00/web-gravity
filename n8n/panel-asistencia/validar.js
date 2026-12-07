// Panel → asistencia: valida lo que manda el Worker del panel (worker/agencia.js, acción
// "asistencia") y arma la lectura del contacto y de su cita en la base del bot.
// Llega: { cliente, contacto, cita_id, inicio, valor: 'asistio' | 'no_vino' | null, usuario }.
const b = $input.first().json.body || {};
const q = (v) => (v == null ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'");
const NADA = 'SELECT NULL AS telefono WHERE false';
const error = (e) => [{ json: { error: e, sql: NADA } }];

if (!['caro', 'guille'].includes(b.cliente)) return error('Cliente sin bot.');
const contacto = String(b.contacto || '').trim();
if (!contacto || contacto.length > 80) return error('Falta el contacto.');
const valor = ['asistio', 'no_vino'].includes(b.valor) ? b.valor : null;
const id = /^\d{1,18}$/.test(String(b.cita_id ?? '')) ? String(b.cita_id) : null;
// El panel guarda las fechas en UTC sin zona ("2026-12-01 15:00:00").
const t = b.inicio ? new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(b.inicio) ? b.inicio : String(b.inicio).replace(' ', 'T') + 'Z') : null;
const inicio = t && !isNaN(t) ? t.toISOString() : null;
if (!id && !inicio) return error('Falta la cita.');

// La cita: por id si es del bot; si no (cita que solo estaba en la ficha), la más cercana a ese
// horario (12 h de margen).
const cerca = `abs(extract(epoch FROM x.inicio - ${q(inicio)}::timestamptz))`;
const sql = `SELECT k.telefono, k.nombre, k.conversacion_id, k.etiquetas, k.ultimo_cliente_at,
  c.id AS cita_id, c.titulo, c.tipo, c.sede, c.estado, c.inicio, c.post_at, c.no_show_at
FROM bot_contactos k
LEFT JOIN LATERAL (
  SELECT x.* FROM bot_citas x
  WHERE x.cliente = k.cliente AND x.telefono = k.telefono AND ${id ? `x.id = ${id}` : `${cerca} < 43200`}
  ORDER BY ${id ? 'x.id' : cerca} LIMIT 1
) c ON true
WHERE k.cliente = ${q(b.cliente)} AND k.telefono = ${q(contacto)}`;

return [{ json: { cliente: b.cliente, contacto, valor, cita_id: id, inicio, usuario: String(b.usuario || 'El equipo').slice(0, 40), sql } }];
