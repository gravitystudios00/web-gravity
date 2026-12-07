// Panel → asistencia: decide qué hacer con la marca del panel (Vino / No vino / Sin marcar).
// Sale una lista de tareas: "sql" (base del bot), "chatwoot" (etiquetas, nota o mensaje) y una
// "respuesta" para el panel, con un texto que el panel le muestra a quien marcó.
//
// No vino, según cuándo fue la cita (en la hora del cliente):
//   hoy o ayer, valoración: se le pone la etiqueta no_asistio y el bot de citas hace lo de siempre
//     ("dia_siguiente"): al día siguiente a las 10 le ofrece reprogramar con su mensaje
//     ("ayer no alcanzamos a verte…") o con la plantilla de Meta si pasaron 24 h. Si ese paso ya
//     corrió sin la etiqueta, se vuelve a habilitar (post_at = NULL) y el bot escribe en minutos.
//   hace 2 o 3 días, valoración: si escribió en las últimas 23 h, se le manda acá el mismo mensaje
//     con el día correcto y vuelve al bot en el paso de los horarios. Si no, no se le escribe (la
//     plantilla dice "ayer") y queda una nota para el equipo.
//   más viejo, cancelada o que no es una valoración: etiqueta cita_no_asistio y nota.
// Vino: etiqueta cita_asistio (y se saca no_asistio, si el bot todavía no escribió).
// Sin marcar: se sacan las dos etiquetas de la marca.
const v = $('Validar').first().json;
const f = $input.first()?.json || {};
const fin = (r) => [...tareas, { destino: 'respuesta', ...r }].map((json) => ({ json }));
const tareas = [];
if (v.error) return fin({ ok: false, error: v.error });
if (!f.telefono) return fin({ ok: false, error: 'El contacto no está en la base del bot.' });

const C = {
  caro: {
    cuenta: 3, tz: -5, que: 'cita', con: 'la Dra. Carolina Alonso', vos: false,
    pregunta: '¿Quieres que te busquemos otro horario?', otro: 'otro horario', botones: ['Sí, otro horario', 'No, gracias'],
    // Lo mismo que hace el bot de citas para que vuelva al paso de los horarios.
    fase: (s) => {
      const MOD = { bogota: 'presencial_bogota', cajica: 'presencial_cajica', virtual: 'virtual' };
      const nombreCita = String(s.titulo || '').replace(/^(✅\s*|⚠️ SIN CONFIRMAR · )/, '').replace(/^virtual\s*-\s*/i, '').trim();
      return `modalidad = COALESCE(NULLIF(modalidad, 'sin respuesta'), ${q(MOD[s.sede] || null)}),
  nombre_completo = COALESCE(NULLIF(nombre_completo, 'sin respuesta'), ${q(nombreCita || null)})`;
    },
  },
  guille: {
    cuenta: 4, tz: -3, que: 'consulta', con: 'el Dr. Cienfuegos', vos: true,
    pregunta: '¿Querés que te busquemos otro turno?', otro: 'otro turno', botones: ['Sí, otro turno', 'No, gracias'],
    fase: (s) => {
      const nombreCita = String(s.titulo || '').replace(/^(✅\s*|⚠️ SIN CONFIRMAR · )/, '').replace(/^videollamada\s*-\s*/i, '').trim();
      return `modalidad = COALESCE(NULLIF(modalidad, 'sin respuesta'), ${q(s.sede === 'online' ? 'online' : 'presencial')}),
  ciudad = COALESCE(NULLIF(ciudad, 'sin respuesta'), ${q(s.sede === 'online' ? null : 'Río Cuarto')}),
  cobertura = COALESCE(NULLIF(cobertura, 'sin respuesta'), 'particular'),
  nombre_completo = COALESCE(NULLIF(nombre_completo, 'sin respuesta'), ${q(nombreCita || null)})`;
    },
  },
}[v.cliente];
const ETQ = { vino: 'cita_asistio', marca: 'no_asistio', hecho: 'cita_no_asistio', confirmar: 'cita_por_confirmar', reactivar: 'reactivar_bot' };

function q(x) {
  return x == null ? 'NULL' : "'" + String(x).replace(/'/g, "''") + "'";
}
const arr = (a) => `ARRAY[${a.map(q).join(', ')}]::text[]`;
const CW = `http://chatwoot-rails:3000/api/v1/accounts/${C.cuenta}/conversations/`;
const H = 3600 * 1000;
const local = (t) => new Date(new Date(t).getTime() + C.tz * H);
const dia = (t) => Math.floor(local(t).getTime() / (24 * H));
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const inicio = f.inicio ? new Date(f.inicio).toISOString() : v.inicio;
const delDia = inicio ? ` del ${DIAS[local(inicio).getUTCDay()]} ${local(inicio).getUTCDate()} de ${MESES[local(inicio).getUTCMonth()]}` : '';
const nombre = f.nombre || '';
const quien = v.usuario;

const sql = (texto) => tareas.push({ destino: 'sql', sql: texto });
const chatwoot = (url, body) => tareas.push({ destino: 'chatwoot', cliente: v.cliente, url, body });
const cita = (cambios) => f.cita_id && sql(`UPDATE bot_citas SET ${cambios}, actualizado_at = now() WHERE id = ${Number(f.cita_id) | 0}`);
const contacto = (cambios) => sql(`UPDATE bot_contactos SET ${cambios}, actualizado_at = now()
WHERE cliente = ${q(v.cliente)} AND telefono = ${q(f.telefono)}`);
const evento = (tipo, detalle) => sql(`INSERT INTO bot_eventos (cliente, telefono, tipo, detalle)
VALUES (${q(v.cliente)}, ${q(f.telefono)}, ${q(tipo)}, ${q(JSON.stringify({ inicio, por: quien, origen: 'panel', ...detalle }))}::jsonb)`);
// Igual que el bot: la base manda, y Chatwoot queda con las mismas etiquetas (más las "soloCharla").
const etiquetas = (agregar, sacar, soloCharla = []) => {
  const antes = (f.etiquetas || []).slice().sort();
  const nuevas = [...new Set([...antes, ...agregar])].filter((e) => !sacar.includes(e)).sort();
  if (nuevas.join() === antes.join() && !soloCharla.length) return;
  contacto(`etiquetas = ${arr(nuevas)}`);
  if (f.conversacion_id) chatwoot(`${CW}${f.conversacion_id}/labels`, { labels: [...new Set([...nuevas, ...soloCharla])].sort() });
};
const nota = (texto) => f.conversacion_id && chatwoot(`${CW}${f.conversacion_id}/messages`, { content: texto, message_type: 'outgoing', private: true });

if (v.valor === 'asistio') {
  etiquetas([ETQ.vino], [ETQ.marca, ETQ.hecho]);
  if (f.no_show_at) cita('no_show_at = NULL');
  nota(`✅ ${quien} marcó en el panel que vino a su ${C.que}${delDia}.`);
  evento('panel_asistio', {});
  return fin({ ok: true, accion: 'vino', texto: 'Marcado: vino. Quedó la etiqueta en Chatwoot.' });
}

if (!v.valor) {
  etiquetas([], [ETQ.vino, ETQ.marca]);
  evento('panel_asistencia_borrada', {});
  return fin({ ok: true, accion: 'sin_marcar', texto: 'Asistencia sin marcar.' });
}

// No vino.
if (f.no_show_at) {
  etiquetas([], [ETQ.vino]);
  return fin({ ok: true, accion: 'ya_avisado', texto: 'Marcado: no vino. El bot ya le había escrito para reprogramar.' });
}
const ahora = Date.now();
const d = inicio ? dia(ahora) - dia(inicio) : null;
const valoracion = f.cita_id && f.tipo === 'valoracion' && f.estado !== 'cancelada';

if (valoracion && d != null && d <= 1) {
  etiquetas([ETQ.marca], [ETQ.vino]);
  if (f.post_at) cita('post_at = NULL');
  const cuando = d < 0 ? 'el día siguiente a la cita, a las 10' : d === 0 ? 'mañana a las 10' : local(ahora).getUTCHours() < 10 ? 'hoy a las 10' : 'en unos minutos';
  nota(`📋 ${quien} marcó en el panel que no vino a su ${C.que}${delDia}. Le escribo ${cuando} para ofrecerle ${C.otro}.`);
  evento('panel_no_vino', { escribe: cuando });
  return fin({ ok: true, accion: 'bot', texto: `Marcado: no vino. El bot le escribe ${cuando} para reprogramar.` });
}

const ventana = f.ultimo_cliente_at && ahora - new Date(f.ultimo_cliente_at).getTime() < 23 * H;
if (valoracion && d <= 3 && ventana && f.conversacion_id) {
  const cuandoFue = d === 2 ? 'anteayer' : `el ${DIAS[local(inicio).getUTCDay()]}`;
  const texto = `Hola${nombre ? ` ${nombre}` : ''}, ${cuandoFue} no alcanzamos a verte en tu ${C.que} con ${C.con}. ${C.pregunta}`;
  chatwoot(`${CW}${f.conversacion_id}/messages`, {
    content: texto, message_type: 'outgoing', private: false,
    content_type: 'input_select', content_attributes: { items: C.botones.map((x) => ({ title: x, value: x })) },
  });
  cita('no_show_at = now(), post_at = COALESCE(post_at, now())');
  // Vuelve al bot en el paso de los horarios: si dice que sí, le ofrece horarios libres.
  contacto(`modo = 'bot', fase = 5, acepta_valoracion = 'si', desvios = 0, seguimientos = 0,
  horarios_ofrecidos = NULL, agenda_pref = NULL, ultimo_bot_at = now(),
  ${C.fase(f)}`);
  etiquetas([ETQ.hecho], [ETQ.marca, ETQ.confirmar, ETQ.vino], [ETQ.reactivar]);
  nota(`🤖 ${quien} marcó en el panel que no vino a su ${C.que}${delDia}: le escribí para ofrecerle ${C.otro}.`);
  evento('cita_no_asistio', { plantilla: null });
  return fin({ ok: true, accion: 'mensaje', texto: 'Marcado: no vino. El bot le escribió para reprogramar.' });
}

// No se le escribe: queda la marca y una nota para el equipo.
const motivo = !f.cita_id
  ? 'la cita no está en la agenda del bot'
  : f.estado === 'cancelada'
    ? 'la cita figuraba cancelada'
    : f.tipo !== 'valoracion'
      ? `no era una ${C.que} de valoración`
      : d > 3
        ? 'la cita fue hace más de 3 días'
        : 'pasaron más de 24 h desde su último mensaje y la plantilla de WhatsApp dice "ayer"';
cita('no_show_at = now(), post_at = COALESCE(post_at, now())');
etiquetas([ETQ.hecho], [ETQ.marca, ETQ.vino]);
nota(`📋 ${quien} marcó en el panel que no vino a su ${C.que}${delDia}. No le escribí: ${motivo}. Si ${C.vos ? 'querés' : 'quieres'} reprogramar, ${C.vos ? 'escribile vos' : 'escríbele tú'}.`);
evento('panel_no_vino', { motivo });
return fin({ ok: true, accion: 'nota', texto: `Marcado: no vino. El bot no le escribió porque ${motivo}; quedó una nota en Chatwoot.` });
