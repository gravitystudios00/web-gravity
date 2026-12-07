/**
 * API de la página de administración (/admin/recurso). Pide el header
 * X-Admin-Key igual al secret ADMIN_KEY. Sin el secret cargado, no responde.
 *
 *   GET admin/resumen     gasto y cantidades (hoy, mes, total)
 *   GET admin/usuarios    lista (q= busca por nombre, teléfono, email o ciudad)
 *   GET admin/usuario     detalle de uno (id=): datos, textos generados y log
 *   GET admin/csv         la lista en CSV, para abrir en Excel
 */
import { empty, json } from '../util.js';

/** Comparación en tiempo constante, para no filtrar la clave por timing. */
export function mismaClave(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function sha256(texto) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Claves del panel. Devuelve { usuario, cliente } de la clave del header X-Admin-Key, o null:
 *   - ADMIN_KEY (Juan) y secrets ADMIN_KEY_<NOMBRE> (ej. ADMIN_KEY_TOMAS): equipo, cliente null;
 *   - usuarios de la tabla panel_usuarios (alta con invitación, /api/agencia/alta),
 *     con el formato "<nombre>.<secreto>". Si la fila tiene cliente, solo ve ese cliente.
 *     Para sacarle el acceso a alguien se borra su secret o su fila.
 */
export async function accesoPanel(request, env) {
  const dada = request.headers.get('X-Admin-Key') || '';
  if (!dada || dada.length > 200) return null;
  let quien = null;
  for (const [nombre, valor] of Object.entries(env)) {
    const m = /^ADMIN_KEY(?:_([A-Z0-9]+))?$/.exec(nombre);
    if (m && typeof valor === 'string' && valor.length >= 12 && mismaClave(dada, valor)) quien = (m[1] || 'juan').toLowerCase();
  }
  if (quien) return { usuario: quien, cliente: null };
  const m = /^([a-z0-9]{2,20})\.(.{14,})$/.exec(dada);
  if (!m || !env.DB) return null;
  const u = await env.DB.prepare('SELECT sal, hash, cliente FROM panel_usuarios WHERE nombre = ?').bind(m[1]).first().catch(() => null);
  if (!u || !mismaClave(await sha256(u.sal + m[2]), u.hash)) return null;
  return { usuario: m[1], cliente: u.cliente || null };
}

/** Solo el equipo de Gravity: los usuarios de un cliente no entran a la web, al recurso ni a la vista Agencia. */
export async function usuarioAdmin(request, env) {
  const a = await accesoPanel(request, env);
  return a && !a.cliente ? a.usuario : null;
}

/** Cliente de un usuario del panel (null = equipo). Para el conector de Claude. */
export async function clienteDeUsuario(env, usuario) {
  const r = await env.DB.prepare('SELECT cliente FROM panel_usuarios WHERE nombre = ?').bind(usuario).first().catch(() => null);
  return r?.cliente || null;
}

/**
 * Alta de un usuario con invitación (POST /api/agencia/alta, sin clave de admin).
 * Body: { invitacion, clave }. La invitación es de un solo uso y vence.
 * Devuelve el nombre: la clave a usar en X-Admin-Key es "<nombre>.<clave>".
 */
export async function altaUsuario(env, body) {
  const inv = String(body?.invitacion || '').trim();
  const clave = String(body?.clave || '');
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(inv)) return { status: 400, error: 'Invitación inválida.' };
  if (clave.length < 14 || clave.length > 120) return { status: 400, error: "La contraseña tiene que tener entre 14 y 120 caracteres." };
  const h = await sha256(inv);
  const fila = await env.DB.prepare(
    "UPDATE panel_invitaciones SET usada = datetime('now') WHERE hash = ? AND usada IS NULL AND vence > datetime('now') RETURNING nombre, cliente",
  ).bind(h).first();
  if (!fila) return { status: 403, error: 'La invitación no existe, ya se usó o venció.' };
  const sal = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO panel_usuarios (nombre, sal, hash, cliente) VALUES (?, ?, ?, ?) ON CONFLICT(nombre) DO UPDATE SET sal = excluded.sal, hash = excluded.hash, cliente = excluded.cliente',
  ).bind(fila.nombre, sal, await sha256(sal + clave), fila.cliente || null).run();
  return { status: 200, nombre: fila.nombre, cliente: fila.cliente || null };
}

const LISTA = `
SELECT u.id, u.creado, u.nombre, u.telefono, u.email, u.profesion, u.servicios, u.ciudades, u.pais,
       u.precio, u.utm, u.codigo,
       (SELECT COUNT(*) FROM generaciones g WHERE g.usuario_id = u.id AND g.estado = 'ok' AND g.tipo = 'oferta') AS ofertas,
       (SELECT COUNT(*) FROM generaciones g WHERE g.usuario_id = u.id AND g.estado = 'ok' AND g.tipo = 'avatar') AS avatares,
       (SELECT COUNT(*) FROM generaciones g WHERE g.usuario_id = u.id AND g.estado = 'ok' AND g.tipo = 'guion') AS guiones,
       (SELECT COALESCE(SUM(costo_usd), 0) FROM generaciones g WHERE g.usuario_id = u.id) AS costo,
       (SELECT COUNT(*) FROM eventos e WHERE e.usuario_id = u.id AND e.evento = 'whatsapp_click') AS whatsapp
FROM usuarios u`;

function fila(r) {
  const servicios = JSON.parse(r.servicios || '[]');
  return {
    ...r,
    estrella: servicios.filter((s) => s.estrella).map((s) => s.nombre).join(', '),
    servicios: servicios.map((s) => s.nombre).join(', '),
    ciudades: JSON.parse(r.ciudades || '[]').join(', '),
    fuente: JSON.parse(r.utm || '{}').source || '',
    costo: Math.round(r.costo * 1000) / 1000,
  };
}

export async function admin(request, env, url, ruta) {
  if (request.method !== 'GET') return empty(405);
  if (!(await usuarioAdmin(request, env))) return json({ error: 'Clave incorrecta.' }, 401);

  if (ruta === 'resumen') {
    const q = (where) =>
      env.DB.prepare(
        `SELECT COUNT(*) AS generaciones, COALESCE(SUM(costo_usd), 0) AS costo FROM generaciones WHERE estado = 'ok' ${where}`
      ).first();
    const usuarios = (where) => env.DB.prepare(`SELECT COUNT(*) AS n FROM usuarios ${where}`).first('n');
    return json({
      hoy: { ...(await q("AND creado >= date('now')")), usuarios: await usuarios("WHERE creado >= date('now')") },
      mes: {
        ...(await q("AND creado >= date('now', 'start of month')")),
        usuarios: await usuarios("WHERE creado >= date('now', 'start of month')"),
      },
      total: { ...(await q('')), usuarios: await usuarios('') },
    });
  }

  if (ruta === 'usuarios' || ruta === 'csv') {
    const busqueda = (url.searchParams.get('q') || '').trim().slice(0, 80);
    const stmt = busqueda
      ? env.DB.prepare(
          `${LISTA} WHERE u.nombre LIKE ?1 OR u.telefono LIKE ?1 OR u.email LIKE ?1 OR u.ciudades LIKE ?1 ORDER BY u.id DESC LIMIT 500`
        ).bind(`%${busqueda}%`)
      : env.DB.prepare(`${LISTA} ORDER BY u.id DESC LIMIT 500`);
    const filas = (await stmt.all()).results.map(fila);
    if (ruta === 'usuarios') return json(filas);

    const cols = [
      ['creado', 'Fecha (UTC)'],
      ['nombre', 'Nombre'],
      ['telefono', 'WhatsApp'],
      ['email', 'Email'],
      ['profesion', 'Profesión'],
      ['estrella', 'Servicio estrella'],
      ['servicios', 'Servicios'],
      ['ciudades', 'Ciudades'],
      ['pais', 'País'],
      ['precio', 'Precio'],
      ['fuente', 'Fuente'],
      ['ofertas', 'Ofertas'],
      ['avatares', 'Avatares'],
      ['guiones', 'Guiones'],
      ['whatsapp', 'Clics WhatsApp'],
      ['costo', 'Costo USD'],
    ];
    // Celdas que empiezan con = + - @ se escapan: Excel las tomaría como fórmulas.
    const celda = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const csv = [cols.map((c) => celda(c[1])).join(';')]
      .concat(filas.map((f) => cols.map((c) => celda(f[c[0]])).join(';')))
      .join('\r\n');
    return new Response('﻿' + csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="recurso-medicos.csv"',
        'Cache-Control': 'no-store',
      },
    });
  }

  if (ruta === 'usuario') {
    const id = Number(url.searchParams.get('id'));
    if (!Number.isInteger(id)) return empty(400);
    const u = await env.DB.prepare(`${LISTA} WHERE u.id = ?`).bind(id).first();
    if (!u) return empty(404);
    const gen = await env.DB.prepare(
      'SELECT id, tipo, formato, servicio, texto, estado, tokens_entrada, tokens_cache, tokens_salida, costo_usd, creado FROM generaciones WHERE usuario_id = ? ORDER BY id'
    )
      .bind(id)
      .all();
    const ev = await env.DB.prepare('SELECT evento, dato, creado FROM eventos WHERE usuario_id = ? ORDER BY id')
      .bind(id)
      .all();
    const extra = await env.DB.prepare('SELECT diferencial, servicios, fbc, pais_ip FROM usuarios WHERE id = ?')
      .bind(id)
      .first();
    return json({
      usuario: { ...fila(u), diferencial: extra.diferencial, serviciosDetalle: JSON.parse(extra.servicios || '[]'), pais_ip: extra.pais_ip },
      generaciones: gen.results,
      eventos: ev.results,
    });
  }

  return empty(404);
}
