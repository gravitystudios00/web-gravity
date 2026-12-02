/**
 * Super panel de la agencia (/admin/): Agencia · Gravity · Caro · Guille.
 * Lee /api/agencia/* (worker/agencia.js) con la clave ADMIN_KEY, que se pide
 * una vez y queda en este navegador (la misma del panel web y del recurso).
 * La vista actual queda en el hash (#c=caro&t=bot) para poder compartirla.
 */
import { anillo, activarTooltips, barrasH, barrasYLinea, embudo, esc, linea, num, sparkline } from './graficos';

const KEY = 'g_admin_key';
const root = document.querySelector<HTMLElement>('[data-agencia]')!;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
const vista = $('[data-vista]');
const hoja = $<HTMLDialogElement>('[data-hoja]');
const hojaCuerpo = $('[data-hoja-cuerpo]');
const login = $<HTMLFormElement>('[data-login]');

let key = '';
try {
  key = localStorage.getItem(KEY) || '';
} catch {}

type Cliente = { slug: string; nombre: string; tiene: string[]; config: any; zona: string };
const estado = {
  cliente: 'all',
  tab: 'resumen',
  dias: 7,
  semana: '' as string,
  crm: { q: '', estado: '', canal: '', temp: '' },
};
let clientes: Cliente[] = [];
let ESTADOS: Record<string, string> = {};

/* --- Utilidades ----------------------------------------------------------------- */

const utc = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19);
const fecha = (ts: string | null, opts: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'short' }) =>
  ts ? new Date(ts.replace(' ', 'T') + (ts.includes('Z') || ts.includes('+') ? '' : 'Z')).toLocaleString('es-AR', opts) : '—';
const diaCorto = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
const hace = (ts: string | null) => {
  if (!ts) return '—';
  const m = (Date.now() - new Date(ts.replace(' ', 'T') + 'Z').getTime()) / 6e4;
  if (m < 60) return `hace ${Math.max(1, Math.round(m))} min`;
  if (m < 1440) return `hace ${Math.round(m / 60)} h`;
  return `hace ${Math.round(m / 1440)} d`;
};
const plata = (v: number | null) => (v == null ? '—' : `US$ ${num(v, v < 100 ? 2 : 0)}`);
const pct = (v: number | null, dec = 1) => (v == null ? '—' : `${num(v * 100, dec)} %`);
const nombreCliente = (slug: string) => clientes.find((c) => c.slug === slug)?.nombre || slug;

function rango() {
  const desde = new Date();
  desde.setHours(0, 0, 0, 0);
  desde.setDate(desde.getDate() - (estado.dias - 1));
  return { desde: utc(desde), hasta: utc(new Date(Date.now() + 60000)) };
}

async function api(ruta: string, params: Record<string, string> = {}, body?: unknown) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`/api/agencia/${ruta}${qs ? '?' + qs : ''}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Admin-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    mostrarLogin();
    throw new Error('clave');
  }
  if (!res.ok) throw new Error(`Error ${res.status}`);
  return res.json();
}

/** Cambio contra el período anterior. `menosEsMejor` para costos. */
function delta(actual: number | null, anterior: number | null, menosEsMejor = false) {
  if (actual == null || !anterior) return '';
  const d = (actual - anterior) / anterior;
  if (!Number.isFinite(d) || Math.abs(d) < 0.005) return '<span class="delta">= igual</span>';
  const bueno = menosEsMejor ? d < 0 : d > 0;
  return `<span class="delta ${bueno ? 'delta--bien' : 'delta--mal'}">${d > 0 ? '↑' : '↓'} ${num(Math.abs(d) * 100)} %</span>`;
}

function tarjeta(titulo: string, valor: string, extra: string, serie?: number[], nota?: string) {
  return `<article class="kpi">
    <header><span>${esc(titulo)}</span>${extra}</header>
    <div class="kpi__cuerpo"><b>${valor}</b>${serie ? sparkline(serie) : ''}</div>
    ${nota ? `<small>${nota}</small>` : ''}
  </article>`;
}

const cargando = () => (vista.innerHTML = '<div class="cargando" aria-live="polite">Cargando…</div>');

/* --- Navegación ----------------------------------------------------------------- */

function leerHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  estado.cliente = h.get('c') || 'all';
  estado.tab = h.get('t') || 'resumen';
  estado.dias = Number(h.get('d')) || 7;
}
function escribirHash() {
  const h = new URLSearchParams({ c: estado.cliente, t: estado.tab, d: String(estado.dias) });
  history.replaceState(null, '', '#' + h.toString());
}

function pintarNav() {
  const seg = $('[data-clientes]');
  seg.innerHTML = [{ slug: 'all', nombre: 'Agencia' }, ...clientes]
    .map((c) => `<button type="button" data-cliente="${c.slug}" aria-pressed="${c.slug === estado.cliente}">${esc(c.nombre)}</button>`)
    .join('');
  const tabs = $('[data-tabs]');
  if (estado.cliente === 'all') {
    tabs.innerHTML = ['resumen', 'crm'].map((t) => `<button type="button" data-tab="${t}" aria-pressed="${t === estado.tab}">${t === 'crm' ? 'CRM' : 'Resumen'}</button>`).join('');
  } else {
    const c = clientes.find((x) => x.slug === estado.cliente);
    const lista: [string, string][] = [
      ['resumen', 'Resumen'],
      ['instagram', 'Instagram'],
      ['anuncios', 'Anuncios'],
      ['bot', 'Bot'],
      ...(c?.tiene.includes('web') ? ([['web', 'Web']] as [string, string][]) : []),
      ['crm', 'CRM'],
    ];
    tabs.innerHTML = lista.map(([t, n]) => `<button type="button" data-tab="${t}" aria-pressed="${t === estado.tab}">${n}</button>`).join('');
  }
  root.querySelectorAll<HTMLButtonElement>('[data-dias]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.dias) === estado.dias)));
  $('[data-rango]').hidden = estado.tab === 'anuncios' || estado.tab === 'crm' || estado.tab === 'web';
}

async function render() {
  if (estado.cliente === 'all' && !['resumen', 'crm'].includes(estado.tab)) estado.tab = 'resumen';
  const c = clientes.find((x) => x.slug === estado.cliente);
  if (estado.tab === 'web' && !c?.tiene.includes('web')) estado.tab = 'resumen';
  escribirHash();
  pintarNav();
  const titulo = $('[data-titulo]');
  const nombres: Record<string, string> = { resumen: 'Resumen', instagram: 'Instagram', anuncios: 'Anuncios por creativo', bot: 'Bot', web: 'Web', crm: 'CRM' };
  titulo.textContent = estado.cliente === 'all' ? (estado.tab === 'crm' ? 'CRM de la agencia' : 'Resumen de la agencia') : `${c?.nombre} · ${nombres[estado.tab]}`;
  $('[data-hoy]').textContent = new Date().toLocaleString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  cargando();
  try {
    if (estado.tab === 'resumen') await vistaResumen();
    else if (estado.tab === 'instagram') await vistaInstagram();
    else if (estado.tab === 'anuncios') await vistaAnuncios();
    else if (estado.tab === 'bot') await vistaBot();
    else if (estado.tab === 'web') vistaWeb();
    else if (estado.tab === 'crm') await vistaCrm();
  } catch (e: any) {
    if (e?.message !== 'clave') vista.innerHTML = `<p class="error">No se pudieron leer los datos (${esc(e?.message)}).</p>`;
  }
}

/* --- Resumen (agencia o cliente) ------------------------------------------------- */

function kpis(r: any, serie: any[]) {
  const a = r.actual;
  const b = r.anterior;
  return `<div class="kpis">
    ${tarjeta('Conversaciones nuevas', num(a.conversaciones), delta(a.conversaciones, b.conversaciones), serie.map((d: any) => d.conversaciones), `${num(a.calificados)} calificadas · ${num(a.instagram)} por Instagram`)}
    ${tarjeta('Agendados', num(a.agendados), delta(a.agendados, b.agendados), serie.map((d: any) => d.agendados), `${pct(a.conversaciones ? a.agendados / a.conversaciones : null, 0)} de las conversaciones · ${num(a.asistieron)} citas hechas`)}
    ${a.gasto != null
      ? tarjeta('Costo por agendado', plata(a.costo_agendado), delta(a.costo_agendado, b.costo_agendado, true), serie.map((d: any) => d.gasto || 0), `Gasto en anuncios: ${plata(a.gasto)}`)
      : tarjeta('Citas hechas', num(a.asistieron), delta(a.asistieron, b.asistieron), undefined, 'Sin gasto de Meta leído en esta cuenta')}
    ${tarjeta('Seguidores netos', a.seguidores == null ? '—' : (a.seguidores > 0 ? '+' : '') + num(a.seguidores), delta(a.seguidores, b.seguidores), serie.map((d: any) => d.seguidores || 0), a.vistas != null ? `${num(a.vistas)} vistas · ${num(a.alcance)} de alcance` : 'Instagram')}
  </div>`;
}

function atencionHtml(at: any, conCliente: boolean) {
  const items: string[] = [];
  for (const x of at.ingestas || [])
    items.push(`<li class="alerta alerta--mal"><b>${esc(x.nombre)}</b> no se actualiza ${x.ultima ? hace(x.ultima) : 'todavía (no llegó nunca)'}</li>`);
  for (const x of at.esperando || [])
    items.push(`<li data-persona="${x.id}"><b>${esc(x.nombre || 'Sin nombre')}</b>${conCliente ? ` · ${esc(nombreCliente(x.cliente))}` : ''} espera respuesta del equipo <span>${hace(x.ultimo_cliente_at)}</span></li>`);
  for (const x of at.sin_confirmar || [])
    items.push(`<li><b>Cita sin confirmar</b>${conCliente ? ` · ${esc(nombreCliente(x.cliente))}` : ''} ${fecha(x.inicio, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</li>`);
  for (const x of at.listos || [])
    items.push(`<li data-persona="${x.id}"><b>${esc(x.nombre || 'Sin nombre')}</b>${conCliente ? ` · ${esc(nombreCliente(x.cliente))}` : ''} está lista para agendar <span>${hace(x.ultima_actividad)}</span></li>`);
  return `<article class="card card--atencion">
    <header class="card__head"><h2>Requiere atención</h2><span class="pill">${items.length}</span></header>
    ${items.length ? `<ul class="atencion">${items.slice(0, 12).join('')}</ul>` : '<p class="vacio">Nada pendiente. Todo al día.</p>'}
  </article>`;
}

function creativoMini(c: any) {
  if (!c) return '<p class="vacio">Sin anuncios medidos la semana pasada.</p>';
  return `<div class="mini-creativo">
    <b>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.nombre)}</a>` : esc(c.nombre)}</b>
    <span>${c.gasto ? `${plata(c.gasto)} · ` : ''}${num(c.conversaciones)} conversaciones · ${num(c.agendados)} agendados${c.costo_agendado ? ` · ${plata(c.costo_agendado)} por agendado` : ''}</span>
  </div>`;
}

async function vistaResumen() {
  const r = await api('resumen', { cliente: estado.cliente, ...rango() });
  const dias = r.series.map((d: any) => ({ etiqueta: diaCorto(d.dia), barra: d.conversaciones, linea: d.agendados }));
  let html = kpis(r, r.series);
  html += `<div class="grid grid--principal">
    <article class="card">
      <header class="card__head"><div><h2>Conversaciones y agendados</h2><p>Por día, todos los canales del bot</p></div></header>
      ${barrasYLinea(dias, { barra: 'Conversaciones', linea: 'Agendados' })}
    </article>
    ${atencionHtml(r.atencion, estado.cliente === 'all')}
  </div>`;
  if (estado.cliente === 'all') {
    html += `<h2 class="seccion">Clientes</h2><div class="grid grid--clientes">${r.clientes
      .map((k: any) => {
        const a = k.actual;
        return `<article class="card card--cliente" data-ir="${k.slug}">
          <header class="card__head"><h2>${esc(k.nombre)}</h2><span class="ir">Ver →</span></header>
          ${embudo([
            { nombre: 'Conversaciones', n: a.conversaciones },
            { nombre: 'Calificadas', n: a.calificados },
            { nombre: 'Agendados', n: a.agendados },
          ])}
          <dl class="datos">
            <div><dt>Costo por agendado</dt><dd>${plata(a.costo_agendado)} ${delta(a.costo_agendado, k.anterior.costo_agendado, true)}</dd></div>
            <div><dt>Gasto en anuncios</dt><dd>${plata(a.gasto)}</dd></div>
            <div><dt>Citas hechas</dt><dd>${num(a.asistieron)} ${delta(a.asistieron, k.anterior.asistieron)}</dd></div>
            <div><dt>Seguidores netos</dt><dd>${a.seguidores == null ? '—' : num(a.seguidores)} ${delta(a.seguidores, k.anterior.seguidores)}</dd></div>
          </dl>
          <h3>Mejor creativo de la semana</h3>${creativoMini(k.mejor_creativo)}
        </article>`;
      })
      .join('')}</div>`;
  } else {
    const b = await api('bot', { cliente: estado.cliente, ...rango() });
    const c = clientes.find((x) => x.slug === estado.cliente)!;
    html += `<div class="grid grid--2">
      <article class="card"><header class="card__head"><div><h2>Embudo del bot</h2><p>Conversaciones nuevas del período, hasta qué fase llegaron</p></div></header>${embudoFases(b, c)}</article>
      <article class="card"><header class="card__head"><h2>Mejor creativo de la semana</h2></header>${creativoMini(r.mejor_creativo)}
        <h3>Canales</h3>${barrasH(b.canales.map((x: any) => ({ nombre: x.canal === 'ig' ? 'Instagram' : 'WhatsApp', n: x.n, extra: `${num(x.agendados)} agendados` })))}
      </article>
    </div>`;
  }
  vista.innerHTML = html;
}

function embudoFases(b: any, c: Cliente) {
  const fases: string[] = c.config.fases || [];
  const porFase = new Map<number, number>(b.fases.map((f: any) => [f.fase, f.n]));
  const total = [...porFase.values()].reduce((s, n) => s + n, 0);
  const pasos = fases.map((nombre, i) => {
    let n = 0;
    for (const [f, k] of porFase) if (f >= i) n += k;
    return { nombre, n, quedan: porFase.get(i) || 0 };
  });
  pasos[0] = { ...pasos[0], nombre: 'Escribieron', n: total };
  const agendados = b.fases.reduce((s: number, f: any) => s + (f.agendados || 0), 0);
  pasos.push({ nombre: 'Agendaron', n: agendados, quedan: undefined as any });
  return embudo(pasos);
}

/* --- Bot ------------------------------------------------------------------------ */

async function vistaBot() {
  const c = clientes.find((x) => x.slug === estado.cliente)!;
  const b = await api('bot', { cliente: estado.cliente, ...rango() });
  const fases: string[] = c.config.fases || [];
  const total = b.fases.reduce((s: number, f: any) => s + f.n, 0);
  const quedan = b.fases
    .filter((f: any) => f.n)
    .map((f: any) => ({ nombre: fases[f.fase] || `Fase ${f.fase}`, n: f.n - (f.agendados || 0), extra: `${pct(total ? f.n / total : null, 0)} del total` }));
  const ci = b.citas || {};
  const modos: Record<string, string> = { bot: 'Lo atiende el bot', humano: 'Lo atiende el equipo', listo: 'Terminó el flujo', cerrado: 'Cerrado', silencio: 'No es paciente nuevo' };
  vista.innerHTML = `
  <div class="kpis">
    ${tarjeta('Escribieron', num(total), '', undefined, `${num(b.canales.find((x: any) => x.canal === 'ig')?.n || 0)} por Instagram`)}
    ${tarjeta('Citas agendadas', num(ci.total), '', undefined, `${num(ci.confirmadas)} confirmadas · ${num(ci.canceladas)} canceladas`)}
    ${tarjeta('No vinieron', num(ci.no_vino), '', undefined, `${num(ci.realizadas)} citas hechas`)}
    ${tarjeta('Respuesta del equipo', b.respuesta ? minutos(b.respuesta.mediana) : '—', '', undefined, b.respuesta ? `Mediana de ${num(b.respuesta.casos)} pases a una persona` : 'Sin pases en el período')}
  </div>
  <div class="grid grid--2">
    <article class="card"><header class="card__head"><div><h2>Embudo por fase</h2><p>El % es la conversión desde la fase anterior</p></div></header>${embudoFases(b, c)}</article>
    <article class="card"><header class="card__head"><div><h2>Dónde se quedan</h2><p>Última fase de los que no agendaron</p></div></header>${barrasH(quedan)}</article>
    <article class="card"><header class="card__head"><h2>Estado de la charla</h2></header>${barrasH(b.modos.map((m: any) => ({ nombre: modos[m.modo] || m.modo || 'Sin dato', n: m.n })))}
      ${ci.total ? `<h3>Asistencia</h3>${anillo(ci.realizadas || 0, (ci.realizadas || 0) + (ci.no_vino || 0), 'vinieron a su cita')}` : ''}
      ${ci.pagadas || ci.pago_pendiente ? `<h3>Pagos por adelantado</h3>${barrasH([{ nombre: 'Pagadas', n: ci.pagadas || 0 }, { nombre: 'Pendientes', n: ci.pago_pendiente || 0 }])}` : ''}
    </article>
    <article class="card"><header class="card__head"><h2>Etiquetas más usadas</h2></header>${barrasH(b.etiquetas.map((e: any) => ({ nombre: e.etiqueta, n: e.n })))}</article>
    <article class="card"><header class="card__head"><h2>De dónde vienen</h2></header>${barrasH(b.origenes.map((o: any) => ({ nombre: o.origen, n: o.n })))}
      ${b.servicios.length ? `<h3>Qué consultan</h3>${barrasH(b.servicios.map((s: any) => ({ nombre: s.servicio, n: s.n, extra: `${num(s.agendados)} agendados` })))}` : ''}
    </article>
    <article class="card"><header class="card__head"><div><h2>Por anuncio</h2><p>Click to WhatsApp: quién llegó por cada anuncio</p></div></header>
      ${b.anuncios.length ? `<table><thead><tr><th>Anuncio</th><th class="n">Escribieron</th><th class="n">Calificados</th><th class="n">Agendados</th></tr></thead><tbody>${b.anuncios
        .map((a: any) => `<tr><td>${esc(a.nombre || a.anuncio_id)}</td><td class="n">${num(a.n)}</td><td class="n">${num(a.calificados)}</td><td class="n">${num(a.agendados)}</td></tr>`)
        .join('')}</tbody></table>` : '<p class="vacio">Nadie llegó desde un anuncio en el período.</p>'}
    </article>
  </div>`;
}

const minutos = (m: number) => (m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${num(m / 60, 1)} h` : `${num(m / 1440, 1)} d`);

/* --- Instagram -------------------------------------------------------------------- */

async function vistaInstagram() {
  const r = await api('instagram', { cliente: estado.cliente, ...rango() });
  const cuentas: string[] = [...new Set<string>(r.dias.map((d: any) => d.cuenta))];
  const suma = (k: string) => r.dias.reduce((s: number, d: any) => s + (d[k] || 0), 0);
  const seguidores = r.cuentas.reduce((s: number, c: any) => s + (c.seguidores || 0), 0);
  const ig = r.publicaciones.filter((p: any) => p.plataforma === 'instagram');
  const otras = r.publicaciones.filter((p: any) => p.plataforma !== 'instagram');
  const interacciones = suma('interacciones');
  const alcance = suma('alcance');

  const porCuenta = cuentas
    .map((cu) => {
      const pts = r.dias.filter((d: any) => d.cuenta === cu).map((d: any) => ({ etiqueta: diaCorto(d.fecha), valor: d.seguidores }));
      return `<article class="card"><header class="card__head"><div><h2>@${esc(cu)}</h2><p>Seguidores por día</p></div><b class="grande">${num(r.cuentas.find((c: any) => c.cuenta === cu)?.seguidores)}</b></header>${linea(pts, 'Seguidores')}</article>`;
    })
    .join('');

  // Trials agrupados por creativo.
  const grupos = new Map<string, any[]>();
  for (const t of r.trials) {
    const k = t.creativo || 'Sin creativo';
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k)!.push(t);
  }
  const trials = [...grupos.entries()]
    .map(([creativo, lista]) => {
      const max = Math.max(1, ...lista.map((t) => t.vistas || 0));
      const url = lista[0].creativo_url;
      return `<article class="card card--trial"><header class="card__head"><div><h2>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(creativo)}</a>` : esc(creativo)}</h2><p>${num(lista.length)} variantes${lista[0].formato ? ` · ${esc(lista[0].formato)}` : ''}</p></div></header>
        ${barrasH(
          lista
            .sort((a, b) => (b.vistas || 0) - (a.vistas || 0))
            .map((t) => ({
              nombre: (t.ganadora ? '★ ' : '') + (t.titulo || '').replace(/·.*$/, '').trim() + (t.patron ? ` · patrón ${String(t.patron).split(' ')[0]}` : ''),
              n: t.vistas || 0,
            })),
          max
        )}</article>`;
    })
    .join('');

  vista.innerHTML = `
  <div class="kpis">
    ${tarjeta('Seguidores', num(seguidores), '', undefined, `${suma('seguidores_nuevos') >= 0 ? '+' : ''}${num(suma('seguidores_nuevos'))} en el período`)}
    ${tarjeta('Alcance', num(alcance), '', r.dias.map((d: any) => d.alcance || 0), `${num(suma('vistas'))} vistas`)}
    ${tarjeta('Interacción', alcance ? pct(interacciones / alcance) : '—', '', undefined, `${num(interacciones)} interacciones sobre el alcance`)}
    ${tarjeta('Visitas al perfil', num(suma('visitas_perfil')), '', r.dias.map((d: any) => d.visitas_perfil || 0), `${num(suma('clics_web'))} clics al link`)}
  </div>
  <div class="grid grid--2">${porCuenta || '<article class="card"><p class="vacio">Todavía no llegaron métricas de Instagram.</p></article>'}</div>
  <article class="card">
    <header class="card__head"><div><h2>Publicaciones</h2><p>Últimos 30 días antes del período. "A 7 días" compara cada pieza a la misma edad.</p></div></header>
    ${ig.length ? tablaPublicaciones(ig) : '<p class="vacio">Sin publicaciones medidas.</p>'}
  </article>
  ${bloqueComentarios(r.comentarios)}
  ${trials ? `<h2 class="seccion">Trials por creativo</h2><div class="grid grid--3">${trials}</div>` : ''}
  ${otras.length ? `<article class="card"><header class="card__head"><div><h2>TikTok y YouTube</h2><p>Comparado con el mismo video en Instagram</p></div></header>${tablaOtras(otras, ig)}</article>` : ''}`;
}

/** Comentarios con palabra clave → DM del bot → agenda, por publicación y por palabra. */
function bloqueComentarios(c: any) {
  if (!c) return '';
  const tasa = (a: number, b: number) => (b ? pct(a / b, 0) : '—');
  const pubs = (c.publicaciones || [])
    .map(
      (p: any) => `<tr>
      <td>${p.fecha ? fecha(p.fecha, { day: 'numeric', month: 'short' }) : '—'}</td>
      <td class="texto">${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener">${esc((p.texto || '').slice(0, 70) || p.tipo || 'Publicación')}</a>` : `<span>Publicación ${esc(String(p.media_id || '').slice(-6))}</span>`}
        ${(p.palabras || '').split(',').filter(Boolean).slice(0, 3).map((w: string) => `<span class="tag">${esc(w)}</span>`).join('')}</td>
      <td class="n">${num(p.personas)}</td><td class="n">${num(p.respondieron)}</td><td class="n">${num(p.calificados)}</td>
      <td class="n"><b>${num(p.agendados)}</b></td><td class="n">${tasa(p.agendados, p.personas)}</td></tr>`
    )
    .join('');
  const palabras = (c.palabras || [])
    .map(
      (w: any) => `<tr><td class="texto"><b>${esc(w.palabra || '—')}</b></td><td>${esc(w.canal)}</td>
      <td class="n">${num(w.personas)}</td><td class="n">${w.canal === 'WhatsApp' ? '—' : num(w.respondieron)}</td><td class="n">${num(w.calificados)}</td>
      <td class="n"><b>${num(w.agendados)}</b></td><td class="n">${tasa(w.agendados, w.personas)}</td></tr>`
    )
    .join('');
  const cab = (primera: string, segunda: string) =>
    `<thead><tr><th>${primera}</th><th>${segunda}</th><th class="n">Personas</th><th class="n">Respondieron el DM</th><th class="n">Calificados</th><th class="n">Agendaron</th><th class="n">Tasa</th></tr></thead>`;
  return `<h2 class="seccion">Comentarios que agendan</h2>
  <div class="grid grid--2">
    <article class="card">
      <header class="card__head"><div><h2>Por palabra</h2><p>Comentó la palabra en IG o escribió con ella por WhatsApp, y terminó agendando (por IG o por WhatsApp)</p></div></header>
      ${palabras ? `<div class="tabla"><table>${cab('Palabra', 'Canal')}<tbody>${palabras}</tbody></table></div>` : '<p class="vacio">Sin comentarios ni palabras clave en el período.</p>'}
    </article>
    <article class="card">
      <header class="card__head"><div><h2>Por publicación</h2><p>${num(c.total?.personas)} personas comentaron · ${num(c.total?.respondieron)} respondieron el DM · ${num(c.total?.agendados)} agendaron</p></div></header>
      ${pubs ? `<div class="tabla"><table>${cab('Fecha', 'Publicación')}<tbody>${pubs}</tbody></table></div>` : '<p class="vacio">Sin comentarios respondidos por el bot en el período.</p>'}
    </article>
  </div>`;
}

function tablaPublicaciones(ps: any[]) {
  const MAS = 40;
  return `<div class="tabla" data-tabla-pubs><table><thead><tr>
    <th>Fecha</th><th>Publicación</th><th class="n">Vistas</th><th class="n">A 7 días</th><th class="n">Alcance</th>
    <th class="n">Guardados</th><th class="n">Compartidos</th><th class="n">Comentarios</th><th class="n">Retención</th></tr></thead><tbody>${ps
    .map(
      (p, i) => `<tr${i >= MAS ? ' class="extra"' : ''}>
      <td>${fecha(p.fecha, { day: 'numeric', month: 'short' })}</td>
      <td class="texto"><a href="${esc(p.link)}" target="_blank" rel="noopener">${esc((p.texto || '').slice(0, 70) || p.tipo)}</a>
        ${p.trial_titulo ? `<span class="tag">Trial</span>` : ''}${p.tipo === 'FEED' ? '<span class="tag">Carrusel/foto</span>' : ''}
        ${p.creativo_url ? `<a class="tag tag--link" href="${esc(p.creativo_url)}" target="_blank" rel="noopener">Notion</a>` : ''}</td>
      <td class="n">${num(p.vistas)}</td><td class="n">${num(p.vistas_7d)}</td><td class="n">${num(p.alcance)}</td>
      <td class="n">${num(p.guardados)}</td><td class="n">${num(p.compartidos)}</td><td class="n">${num(p.comentarios)}</td>
      <td class="n">${p.ret_ms ? `${num(p.ret_ms / 1000, 1)} s` : '—'}</td></tr>`
    )
    .join('')}</tbody></table></div>${ps.length > MAS ? `<button type="button" class="ver-todas" data-ver-todas>Ver las ${num(ps.length)} publicaciones</button>` : ''}`;
}

function tablaOtras(ps: any[], ig: any[]) {
  return `<div class="tabla"><table><thead><tr><th>Fecha</th><th>Red</th><th>Video</th><th class="n">Vistas</th><th class="n">En Instagram</th><th class="n">Completado</th></tr></thead><tbody>${ps
    .map((p) => {
      const original = ig.find((x) => x.id === p.ig_id);
      return `<tr><td>${fecha(p.fecha, { day: 'numeric', month: 'short' })}</td><td>${p.plataforma === 'tiktok' ? 'TikTok' : 'YouTube'}</td>
        <td class="texto"><a href="${esc(p.link)}" target="_blank" rel="noopener">${esc((p.texto || '').slice(0, 60) || 'Video')}</a></td>
        <td class="n">${num(p.vistas)}</td><td class="n">${original ? num(original.vistas) : '—'}</td><td class="n">${pct(p.completitud, 0)}</td></tr>`;
    })
    .join('')}</tbody></table></div>`;
}

/* --- Anuncios ----------------------------------------------------------------------- */

async function vistaAnuncios() {
  const r = await api('anuncios', { cliente: estado.cliente, ...(estado.semana ? { semana: estado.semana } : {}) });
  estado.semana = r.semana.lunes;
  const c = clientes.find((x) => x.slug === estado.cliente)!;
  const flecha = (a: number | null, b: number | null | undefined, menosEsMejor = false) => (b == null ? '' : delta(a, b, menosEsMejor));
  const sinMeta = !c.tiene.includes('ads_api');
  const filas = r.filas
    .map(
      (f: any, i: number) => `<tr class="fila-creativo" data-abrir="${i}">
      <td class="texto"><button type="button" class="expandir" aria-expanded="false" aria-label="Ver anuncios">›</button>
        ${f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.nombre)}</a>` : esc(f.nombre)}
        ${f.creativo_id ? '' : '<span class="tag tag--aviso">Sin creativo en Notion</span>'}${f.formato ? `<span class="tag">${esc(f.formato)}</span>` : ''}</td>
      ${sinMeta ? '' : `<td class="n">${plata(f.gasto)}</td><td class="n">${num(f.resultados)}</td><td class="n">${plata(f.cpr)} ${flecha(f.cpr, f.anterior?.cpr, true)}</td>
      <td class="n">${pct(f.hr)} ${flecha(f.hr, f.anterior?.hr)}</td><td class="n">${pct(f.rr)} ${flecha(f.rr, f.anterior?.rr)}</td><td class="n">${pct(f.ctr, 2)}</td>`}
      <td class="n">${num(f.conversaciones)}</td><td class="n">${num(f.calificados)}</td><td class="n"><b>${num(f.agendados)}</b></td>
      ${sinMeta ? '' : `<td class="n"><b>${plata(f.costo_agendado)}</b> ${flecha(f.costo_agendado, f.anterior?.costo_agendado, true)}</td>`}
    </tr>
    <tr class="fila-anuncios" data-anuncios="${i}" hidden><td colspan="${sinMeta ? 4 : 11}"><ul>${f.anuncios
      .map(
        (a: any) => `<li><span>${esc(a.nombre || a.ad_id)}${a.campana ? ` <small>${esc(a.campana)}</small>` : ''}</span>
          <span>${a.sin_meta ? 'Sin datos de Meta' : `${plata(a.gasto)} · ${num(a.resultados)} resultados`} · ${num(a.conversaciones)} conv. · ${num(a.agendados)} agend.</span></li>`
      )
      .join('')}</ul></td></tr>`
    )
    .join('');
  const sinCreativo = r.sin_creativo.length
    ? `<article class="card"><header class="card__head"><div><h2>Anuncios sin creativo</h2><p>El nombre del anuncio no coincide con ningún título del Planificador. Enlazalos una vez y quedan.</p></div></header>
      <ul class="enlazar">${r.sin_creativo
        .map(
          (s: any) => `<li><span>${esc(s.nombre)}</span><select data-enlazar="${esc(s.clave)}" data-enlazar-cliente="${esc(s.cliente)}">
          <option value="">Elegir creativo…</option>${r.creativos.filter((k: any) => k.cliente === s.cliente).map((k: any) => `<option value="${k.id}">${esc(k.titulo)}</option>`).join('')}</select></li>`
        )
        .join('')}</ul></article>`
    : '';
  vista.innerHTML = `
  <div class="semana">
    <button type="button" data-semana="-7" aria-label="Semana anterior">‹</button>
    <b>Semana del ${diaCorto(r.semana.lunes)} al ${diaCorto(r.semana.domingo)}</b>
    <button type="button" data-semana="7" aria-label="Semana siguiente">›</button>
    <span>Las flechas comparan con la semana anterior</span>
  </div>
  ${sinMeta ? '<p class="aviso">Meta no deja leer el gasto de esta cuenta: se muestra lo que trajo cada anuncio al bot.</p>' : ''}
  <article class="card">
    ${r.filas.length ? `<div class="tabla"><table class="tabla-anuncios"><thead><tr><th>Creativo</th>
      ${sinMeta ? '' : '<th class="n">Gasto</th><th class="n">Resultados</th><th class="n">CPR</th><th class="n">HR</th><th class="n">RR</th><th class="n">CTR</th>'}
      <th class="n">Conversaciones</th><th class="n">Calificados</th><th class="n">Agendados</th>${sinMeta ? '' : '<th class="n">Costo por agendado</th>'}
    </tr></thead><tbody>${filas}</tbody></table></div>` : '<p class="vacio">No hubo anuncios con actividad esta semana.</p>'}
  </article>
  ${sinCreativo}`;
}

/* --- Web (el panel de visitantes de siempre) ------------------------------------------ */

function vistaWeb() {
  vista.innerHTML = '<iframe class="web" src="/admin/panel/?embed=1" title="Panel de visitantes de la web"></iframe>';
}

/* --- CRM -------------------------------------------------------------------------- */

const canalesDe = (ids: string[]) => {
  const t = new Set<string>();
  for (const i of ids) {
    if (i.startsWith('bot:ig:')) t.add('ig');
    else if (i.startsWith('bot:')) t.add('wa');
    else if (i.startsWith('web:')) t.add('web');
    else if (i.startsWith('cita:')) t.add('cita');
  }
  const n: Record<string, string> = { wa: 'WhatsApp', ig: 'Instagram', web: 'Web', cita: 'Cita' };
  return [...t].map((x) => `<span class="canal canal--${x}">${n[x]}</span>`).join('');
};
const temp = (t: string | null) => (t ? `<span class="temp temp--${t}">${{ caliente: 'Caliente', tibio: 'Tibio', frio: 'Frío' }[t] || t}</span>` : '');

async function vistaCrm() {
  const f = estado.crm;
  const r = await api('crm', { cliente: estado.cliente, q: f.q, estado: f.estado, canal: f.canal, temp: f.temp });
  const conteo = new Map<string, number>(r.conteo.map((x: any) => [x.estado, x.n]));
  const totalTodos = [...conteo.values()].reduce((s, n) => s + n, 0);
  vista.innerHTML = `
  <div class="crm-barra">
    <div class="chips">${[['', 'Todos', totalTodos], ...Object.entries(ESTADOS).map(([k, v]) => [k, v, conteo.get(k) || 0])]
      .filter(([k, , n]) => !k || n)
      .map(([k, v, n]) => `<button type="button" data-crm-estado="${k}" aria-pressed="${f.estado === k}">${esc(v)} <span>${num(n)}</span></button>`)
      .join('')}</div>
    <div class="filtros">
      <select data-crm-canal aria-label="Canal"><option value="">Todos los canales</option><option value="wa">WhatsApp</option><option value="ig">Instagram</option><option value="web">Web</option></select>
      <select data-crm-temp aria-label="Temperatura"><option value="">Cualquier temperatura</option><option value="caliente">Calientes</option><option value="tibio">Tibios</option><option value="frio">Fríos</option></select>
      ${r.sugerencias ? `<button type="button" class="boton-aviso" data-sugerencias>${num(r.sugerencias)} posibles duplicados</button>` : ''}
    </div>
  </div>
  <article class="card">
    <header class="card__head"><div><h2>${num(r.total)} personas</h2><p>Una fila por persona, con todos sus canales unidos</p></div></header>
    ${r.personas.length ? `<div class="tabla"><table class="tabla-crm"><thead><tr><th>Persona</th>${estado.cliente === 'all' ? '<th>Cliente</th>' : ''}<th>Canales</th><th>Estado</th><th>Anuncio</th><th class="n">Última actividad</th></tr></thead><tbody>${r.personas
      .map(
        (p: any) => `<tr data-persona="${p.id}"><td><b>${esc(p.nombre || 'Sin nombre')}</b> ${temp(p.temperatura)}${p.nota ? '<span class="tag">Nota</span>' : ''}</td>
        ${estado.cliente === 'all' ? `<td>${esc(nombreCliente(p.cliente))}</td>` : ''}
        <td>${canalesDe(p.ids)}</td><td><span class="estado estado--${p.estado}">${esc(ESTADOS[p.estado] || p.estado)}</span>${p.manual ? ' <small>(a mano)</small>' : ''}</td>
        <td class="texto">${esc(p.anuncio || '—')}</td><td class="n">${hace(p.ultima_actividad)}</td></tr>`
      )
      .join('')}</tbody></table></div>` : '<p class="vacio">No hay personas con esos filtros.</p>'}
  </article>`;
  $<HTMLSelectElement>('[data-crm-canal]').value = f.canal;
  $<HTMLSelectElement>('[data-crm-temp]').value = f.temp;
}

/* --- Ficha de una persona (hoja) ------------------------------------------------------ */

const EVENTOS: Record<string, (d: any) => string> = {
  primer_mensaje: (d) => `Escribió por primera vez${d.anuncio ? ' desde un anuncio' : ''}${d.origen ? ` (${d.origen})` : ''}`,
  fase: (d) => `Pasó a la fase ${d.a}`,
  etiquetas: (d) => `Etiquetas: ${(d.agregadas || []).join(', ')}`,
  pase: (d) => `Pasó a una persona del equipo${d.aviso ? ` (${d.aviso})` : ''}`,
  humano: () => 'Le escribió alguien del equipo',
  agenda: (d) => `Agenda: ${d.operacion || ''}${d.turno ? ` · ${fecha(d.turno)}` : ''}`,
  cita_reservada: (d) => `Reservó cita para el ${fecha(d.inicio)}${d.estado ? ` (${d.estado})` : ''}`,
  page_view: (d) => `Entró a ${d.pagina}`,
  click: (d) => `Clic: "${d.texto || ''}"`,
  vsl_play: () => 'Le dio play al video',
  vsl_50: () => 'Vio la mitad del video',
  vsl_90: () => 'Vio el video casi completo',
  vsl_100: () => 'Vio el video completo',
  calendly_time: () => 'Eligió un horario en Calendly',
  calendly_booked: () => 'Agendó en Calendly',
  whatsapp_click: () => 'Tocó WhatsApp',
  quiz_start: () => 'Empezó el quiz',
  quiz_lead: () => 'Dejó sus datos en el quiz',
  recurso_registro: () => 'Se registró en el recurso',
  recurso_generar: (d) => `Generó en el recurso${d.tipo ? ` (${d.tipo})` : ''}`,
};

async function abrirPersona(id: number) {
  hojaCuerpo.innerHTML = '<div class="cargando">Cargando…</div>';
  if (!hoja.open) hoja.showModal();
  const r = await api('persona', { id: String(id) });
  if (r.error) {
    hojaCuerpo.innerHTML = `<p class="error">${esc(r.error)}</p>`;
    return;
  }
  const p = r.persona;
  const cfg = clientes.find((c) => c.slug === p.cliente)?.config || {};
  const ids = r.identidades
    .map((i: any) => {
      if (i.tipo === 'bot' && i.valor.startsWith('ig:')) {
        const u = r.bot.find((b: any) => b.contacto === i.valor)?.usuario_ig;
        return `<span class="canal canal--ig">Instagram ${u ? `<a href="https://instagram.com/${esc(u)}" target="_blank" rel="noopener">@${esc(u)}</a>` : ''}</span>`;
      }
      if (i.tipo === 'bot') return `<span class="canal canal--wa">WhatsApp <a href="https://wa.me/${esc(i.valor.replace(/\D/g, ''))}" target="_blank" rel="noopener">${esc(i.valor)}</a></span>`;
      if (i.tipo === 'email') return `<span class="canal">${esc(i.valor)}</span>`;
      if (i.tipo === 'web') return '<span class="canal canal--web">Web</span>';
      if (i.tipo === 'igu' && !r.bot.some((b: any) => b.usuario_ig === i.valor)) return `<span class="canal canal--ig">@${esc(i.valor)}</span>`;
      return '';
    })
    .join('');
  const chatwoot = r.bot
    .filter((b: any) => b.conversacion_id && cfg.chatwoot)
    .map((b: any) => `<a class="boton" href="https://chat.gravity-studios.com/app/accounts/${cfg.chatwoot}/conversations/${b.conversacion_id}" target="_blank" rel="noopener">Abrir en Chatwoot (${b.canal === 'ig' ? 'IG' : 'WA'})</a>`)
    .join('');
  const clarity = r.visitantes.length ? `<a class="boton" href="https://clarity.microsoft.com/projects/view/yzain7fn0c/impressions" target="_blank" rel="noopener">Grabaciones en Clarity</a>` : '';
  const bots = r.bot
    .map((b: any) => {
      const datos = Object.entries(b.datos || {}).filter(([, v]) => v && String(v).length);
      return `<div class="bloque"><h4>${b.canal === 'ig' ? 'Instagram' : 'WhatsApp'} · fase ${esc(r.fases[b.fase] || b.fase_txt || b.fase)}</h4>
        <p>${b.etiquetas.map((e: string) => `<span class="tag">${esc(e)}</span>`).join('') || '<span class="sutil">Sin etiquetas</span>'}</p>
        ${b.anuncio_texto ? `<p class="sutil">Llegó por un anuncio: "${esc(String(b.anuncio_texto).slice(0, 80))}"</p>` : ''}
        ${datos.length ? `<dl class="respuestas">${datos.map(([k, v]) => `<div><dt>${esc(k.replace(/_/g, ' '))}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
      </div>`;
    })
    .join('');
  const web = r.web
    .map((w: any) => {
      const q = w.datos?.quiz;
      return `<div class="bloque"><h4>Web · ${esc(w.origen)}</h4>
        ${w.datos?.temperatura ? `<p>Quiz: ${temp(w.datos.temperatura === 'caliente' ? 'caliente' : w.datos.temperatura === 'tibio' ? 'tibio' : 'frio')}</p>` : ''}
        ${q ? `<dl class="respuestas">${Object.entries(q).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join(', ') : v)}</dd></div>`).join('')}</dl>` : ''}
        ${r.visitantes.map((v: any) => `<p class="sutil">${num(v.visitas)} visitas · llegó por ${esc(v.first_source || 'directo')}${v.first_campaign ? ` / ${esc(v.first_campaign)}` : ''}${v.first_content ? ` / ${esc(v.first_content)}` : ''} · ${esc(v.dispositivo || '')} ${esc(v.ciudad || '')}</p>`).join('')}
      </div>`;
    })
    .join('');
  const citas = r.citas.length
    ? `<div class="bloque"><h4>Citas</h4><ul class="citas">${r.citas
        .map((c: any) => `<li><b>${fecha(c.inicio, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b> · ${esc(c.estado)}${c.no_show ? ' · no vino' : ''}${c.sede ? ` · ${esc(c.sede)}` : ''}${c.origen === 'calendly' ? ' · Calendly' : ''}</li>`)
        .join('')}</ul></div>`
    : '';
  const linea = r.linea
    .map((e: any) => {
      const t =
        e.tipo === 'fase' && r.fases[e.dato?.a]
          ? `Pasó a la fase "${r.fases[e.dato.a]}"`
          : EVENTOS[e.tipo]?.(e.dato) || e.tipo.replace(/_/g, ' ');
      return `<li><time>${fecha(e.at)}</time><span class="fuente fuente--${e.fuente}">${esc(e.fuente)}</span><span>${esc(t)}</span></li>`;
    })
    .join('');
  const sug = r.sugerencias
    .map((s: any) => `<li>¿Es la misma persona que <b>${esc(s.otra_nombre || 'sin nombre')}</b>? <small>${esc(s.razon || '')}</small>
      <button type="button" data-unir="${s.a},${s.b}">Unir</button><button type="button" data-rechazar="${s.id}">No es</button></li>`)
    .join('');
  const unidas = r.unidas
    .map((u: any) => `<li>Se unió el perfil "${esc(u.nombre || 'sin nombre')}" <button type="button" data-separar="${u.id}">Separar</button></li>`)
    .join('');

  hojaCuerpo.innerHTML = `
    <header class="ficha__head">
      <div><p class="sutil">${esc(nombreCliente(p.cliente))}</p><h2>${esc(p.nombre || 'Sin nombre')}</h2><div class="ids">${ids}</div></div>
      <div class="ficha__estado">
        <label>Estado <select data-estado="${p.id}">
          <option value="">Automático (${esc(ESTADOS[p.estado] || p.estado)})</option>
          ${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}" ${p.estado_manual === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select></label>${temp(p.temperatura)}
      </div>
    </header>
    <div class="acciones">${chatwoot}${clarity}</div>
    ${sug ? `<ul class="sugerencias">${sug}</ul>` : ''}
    <div class="ficha">
      <div>${bots}${citas}${web}
        <div class="bloque"><h4>Nota del equipo</h4><textarea data-nota="${p.id}" rows="3" placeholder="Lo que haga falta recordar de esta persona">${esc(p.nota || '')}</textarea>
          <button type="button" data-guardar-nota="${p.id}">Guardar nota</button></div>
        ${unidas ? `<div class="bloque"><h4>Perfiles unidos</h4><ul class="unidas">${unidas}</ul></div>` : ''}
      </div>
      <div class="bloque"><h4>Qué hizo</h4>${linea ? `<ol class="linea">${linea}</ol>` : '<p class="vacio">Sin actividad registrada.</p>'}</div>
    </div>`;
}

async function abrirSugerencias() {
  hojaCuerpo.innerHTML = '<div class="cargando">Cargando…</div>';
  if (!hoja.open) hoja.showModal();
  const r = await api('sugerencias', { cliente: estado.cliente });
  hojaCuerpo.innerHTML = `<header class="ficha__head"><div><h2>Posibles duplicados</h2><p class="sutil">Perfiles de Instagram y WhatsApp con nombres parecidos. Unirlos junta todo en una sola persona; se puede deshacer.</p></div></header>
    ${r.sugerencias.length ? `<ul class="sugerencias sugerencias--lista">${r.sugerencias
      .map(
        (s: any) => `<li><div><b>${esc(s.a_nombre || 'Sin nombre')}</b> <small>${canalesDe(s.a_ids)}</small> ↔ <b>${esc(s.b_nombre || 'Sin nombre')}</b>${s.b_usuario ? ` <small>@${esc(s.b_usuario)}</small>` : ''}
          <p class="sutil">${esc(s.razon || '')} · parecido ${num(s.puntaje * 100)} %${estado.cliente === 'all' ? ` · ${esc(nombreCliente(s.cliente))}` : ''}</p></div>
          <span><button type="button" data-unir="${s.a},${s.b}">Unir</button><button type="button" data-rechazar="${s.id}">No es</button></span></li>`
      )
      .join('')}</ul>` : '<p class="vacio">No hay duplicados pendientes.</p>'}`;
}

/* --- Eventos -------------------------------------------------------------------------- */

root.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  const filaCreativo = t.closest<HTMLElement>('tr.fila-creativo');
  if (filaCreativo && !t.closest('a')) {
    const fila = vista.querySelector<HTMLElement>(`[data-anuncios="${filaCreativo.dataset.abrir}"]`);
    if (fila) {
      fila.hidden = !fila.hidden;
      filaCreativo.querySelector('.expandir')?.setAttribute('aria-expanded', String(!fila.hidden));
    }
    return;
  }
  const b = t.closest<HTMLElement>('button, [data-persona], [data-ir]');
  if (!b) return;
  if (b.dataset.cliente) {
    estado.cliente = b.dataset.cliente;
    estado.semana = '';
    return render();
  }
  if (b.dataset.tab) {
    estado.tab = b.dataset.tab;
    return render();
  }
  if (b.dataset.dias) {
    estado.dias = Number(b.dataset.dias);
    return render();
  }
  if (b.dataset.ir) {
    estado.cliente = b.dataset.ir;
    estado.tab = 'resumen';
    return render();
  }
  if (b.dataset.semana) {
    const d = new Date(estado.semana + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + Number(b.dataset.semana));
    estado.semana = d.toISOString().slice(0, 10);
    return render();
  }
  if (b.dataset.crmEstado !== undefined) {
    estado.crm.estado = b.dataset.crmEstado;
    return render();
  }
  if (b.matches('[data-sugerencias]')) return abrirSugerencias();
  if (b.matches('[data-ver-todas]')) {
    vista.querySelector('[data-tabla-pubs]')?.classList.add('tabla--todas');
    b.remove();
    return;
  }
  if (b.matches('[data-salir]')) {
    try {
      localStorage.removeItem(KEY);
    } catch {}
    key = '';
    return mostrarLogin();
  }
  if (b.matches('[data-cerrar]')) return hoja.close();
  if (b.dataset.unir) {
    const [a, c] = b.dataset.unir.split(',').map(Number);
    await api('unir', {}, { a, b: c });
    return hojaCuerpo.querySelector('.sugerencias--lista') ? abrirSugerencias() : abrirPersona(a);
  }
  if (b.dataset.rechazar) {
    await api('rechazar', {}, { id: Number(b.dataset.rechazar) });
    b.closest('li')?.remove();
    return;
  }
  if (b.dataset.separar) {
    const r = await api('separar', {}, { id: Number(b.dataset.separar) });
    return abrirPersona(r.principal || Number(b.dataset.separar));
  }
  if (b.dataset.guardarNota) {
    const id = Number(b.dataset.guardarNota);
    const nota = hojaCuerpo.querySelector<HTMLTextAreaElement>(`[data-nota="${id}"]`)!.value;
    await api('estado', {}, { id, nota });
    b.textContent = 'Guardada';
    setTimeout(() => (b.textContent = 'Guardar nota'), 1500);
    return;
  }
  if (b.dataset.persona && !t.closest('a')) return abrirPersona(Number(b.dataset.persona));
});

root.addEventListener('change', async (e) => {
  const t = e.target as HTMLSelectElement;
  if (t.matches('[data-crm-canal]')) {
    estado.crm.canal = t.value;
    return render();
  }
  if (t.matches('[data-crm-temp]')) {
    estado.crm.temp = t.value;
    return render();
  }
  if (t.dataset.estado) {
    await api('estado', {}, { id: Number(t.dataset.estado), estado: t.value || null });
    return abrirPersona(Number(t.dataset.estado));
  }
  if (t.dataset.enlazar) {
    await api('creativo', {}, { cliente: t.dataset.enlazarCliente, clave: t.dataset.enlazar, creativo_id: t.value || null });
    return render();
  }
});

// Buscador de personas: busca en el CRM del cliente actual (o de toda la agencia).
let espera: ReturnType<typeof setTimeout>;
$<HTMLInputElement>('[data-buscar]').addEventListener('input', (e) => {
  clearTimeout(espera);
  espera = setTimeout(() => {
    estado.crm.q = (e.target as HTMLInputElement).value.trim();
    estado.tab = 'crm';
    render();
  }, 300);
});

// Al cerrar la hoja se refresca la vista (pudo cambiar un estado o una unión).
hoja.addEventListener('close', () => {
  if (estado.tab === 'crm') render();
});
hoja.addEventListener('click', (e) => {
  if (e.target === hoja) hoja.close();
});

/* --- Arranque ------------------------------------------------------------------------- */

function mostrarLogin() {
  login.hidden = false;
  $('[data-app]').hidden = true;
}

login.addEventListener('submit', async (e) => {
  e.preventDefault();
  key = String(new FormData(login).get('key') || '');
  try {
    localStorage.setItem(KEY, key);
  } catch {}
  await iniciar();
});

async function iniciar() {
  if (!key) return mostrarLogin();
  try {
    const r = await api('clientes');
    clientes = r.clientes;
    ESTADOS = r.estados;
  } catch {
    login.querySelector('[data-login-error]')!.textContent = key ? 'Clave incorrecta.' : '';
    return;
  }
  login.hidden = true;
  $('[data-app]').hidden = false;
  leerHash();
  render();
}

activarTooltips(root);
iniciar();
