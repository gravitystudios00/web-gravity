/**
 * Super panel de la agencia (/admin/): Agencia · Gravity · Caro · Guille.
 * Lee /api/agencia/* (worker/agencia.js) con la clave del panel, que se pide una vez y queda en
 * este navegador (la misma del panel web y del recurso). Un usuario de un cliente solo ve su cliente.
 *
 * Rápido: lo ya leído se muestra al instante desde la caché y se actualiza por detrás; los pedidos
 * de una vista van en paralelo y uno nuevo cancela al anterior; mientras carga, la vista anterior
 * queda atenuada. La vista, la semana y los filtros del CRM quedan en el hash (#c=caro&t=crm&r=cerro).
 */
import { anillo, activarTooltips, barrasH, barrasYLinea, curvaRetencion, embudo, embudoSemanal, esc, linea, lineas, num, sparkline } from './graficos';
import { local, tabla, type Col, type Pedido } from './tabla';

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

type Cliente = { slug: string; nombre: string; tiene: string[]; config: any; zona: string; moneda: string };
const CRM_VACIO = { q: '', estado: '', canal: '', temp: '', resultado: '', asistencia: '', orden: '', offset: 0 };
const estado = {
  cliente: 'all',
  tab: 'resumen',
  dias: 7,
  semana: '' as string,
  corte: 'total' as 'total' | 'frio' | 'retargeting' | 'organico',
  pubs: '90' as 'periodo' | '90' | 'todas',
  crm: { ...CRM_VACIO },
};
let clientes: Cliente[] = [];
let ESTADOS: Record<string, string> = {};
let acceso: { usuario: string; cliente: string | null } = { usuario: '', cliente: null };

/* --- Utilidades ----------------------------------------------------------------- */

const utc = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19);
const fecha = (ts: string | null, opts: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'short' }) =>
  ts ? new Date(ts.replace(' ', 'T') + (ts.includes('Z') || ts.includes('+') || ts.length <= 10 ? (ts.length <= 10 ? 'T12:00:00' : '') : 'Z')).toLocaleString('es-AR', opts) : '—';
const diaCorto = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
const hace = (ts: string | null) => {
  if (!ts) return '—';
  const m = (Date.now() - new Date(ts.replace(' ', 'T') + 'Z').getTime()) / 6e4;
  if (m < 0) return `en ${Math.round(-m / 1440) || 1} d`;
  if (m < 60) return `hace ${Math.max(1, Math.round(m))} min`;
  if (m < 1440) return `hace ${Math.round(m / 60)} h`;
  return `hace ${Math.round(m / 1440)} d`;
};
const SIMBOLO: Record<string, string> = { USD: 'US$', ARS: '$', COP: 'COP $', EUR: '€', MXN: 'MX$' };
const plata = (v: number | null | undefined, moneda = 'USD') =>
  v == null ? '—' : `${SIMBOLO[moneda] || moneda + ' '} ${num(v, Math.abs(v) < 100 ? 2 : 0)}`;
const pct = (v: number | null | undefined, dec = 1) => (v == null ? '—' : `${num(v * 100, dec)} %`);
const pct100 = (v: number | null | undefined, dec = 1) => (v == null ? '—' : `${num(v, dec)} %`);
const nombreCliente = (slug: string) => clientes.find((c) => c.slug === slug)?.nombre || slug;
const clienteActual = () => clientes.find((x) => x.slug === estado.cliente);
/** Moneda de la cuenta de anuncios y de las ventas del cliente. */
const monedaAds = (slug?: string) => clientes.find((c) => c.slug === (slug || estado.cliente))?.moneda || 'USD';
/** "1 USD = 3.912 COP (cotización del 07/12)" o "(manual)": cómo se pasó el gasto a la moneda de ventas. */
const textoCambio = (c: any) =>
  c ? `1 ${c.de} = ${num(c.tasa, c.tasa < 10 ? 2 : 0)} ${c.a} (${c.manual ? 'manual' : c.fecha ? `cotización del ${c.fecha.slice(8, 10)}/${c.fecha.slice(5, 7)}` : 'cotización del día'})` : '';
const monedaVentas = (slug?: string) => clientes.find((c) => c.slug === (slug || estado.cliente))?.config?.moneda_ventas || monedaAds(slug);
const segundos = (s: number | null | undefined) => (s == null ? '—' : `${num(s, s < 10 ? 1 : 0)} s`);

function rango() {
  const desde = new Date();
  desde.setHours(0, 0, 0, 0);
  desde.setDate(desde.getDate() - (estado.dias - 1));
  return { desde: utc(desde), hasta: utc(new Date(Date.now() + 60000)) };
}

/* --- API: caché, cancelación y errores ---------------------------------------------- */

const cache = new Map<string, { t: number; d: any }>();
const refrescando = new Set<string>();
let control = new AbortController();
let gen = 0;

async function api(ruta: string, params: Record<string, string> = {}, body?: unknown, senal?: AbortSignal) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();
  const res = await fetch(`/api/agencia/${ruta}${qs ? '?' + qs : ''}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Admin-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: senal,
  });
  if (res.status === 401) {
    mostrarLogin();
    throw new Error('clave');
  }
  const d = await res.json().catch(() => null);
  if (!res.ok) throw new Error(d?.error || `Error ${res.status}`);
  return d;
}

/**
 * Lectura con caché: si ya se leyó, devuelve eso al instante; si tiene más de 20 s, lo vuelve a pedir
 * por detrás y, si cambió, repinta la vista (solo si sigue siendo la misma).
 */
async function leer(ruta: string, params: Record<string, string> = {}) {
  const k = ruta + '?' + new URLSearchParams(params).toString();
  const c = cache.get(k);
  const g = gen;
  if (c && Date.now() - c.t < 10 * 60e3) {
    if (Date.now() - c.t > 20e3 && !refrescando.has(k)) {
      refrescando.add(k);
      api(ruta, params)
        .then((d) => {
          const cambio = JSON.stringify(d) !== JSON.stringify(c.d);
          cache.set(k, { t: Date.now(), d });
          if (cambio && g === gen) render(true);
        })
        .catch(() => {})
        .finally(() => refrescando.delete(k));
    }
    return c.d;
  }
  const d = await api(ruta, params, undefined, control.signal);
  cache.set(k, { t: Date.now(), d });
  return d;
}
/** Después de un cambio (asistencia, cierre, estado…) se descarta lo leído. */
const olvidar = () => cache.clear();

/** Aviso flotante abajo (errores de acciones y confirmaciones). */
function aviso(texto: string, tipo: 'bien' | 'mal' = 'bien') {
  let el = document.querySelector<HTMLElement>('.ag-aviso');
  if (!el) {
    el = document.createElement('div');
    el.className = 'ag-aviso';
    el.setAttribute('role', 'status');
  }
  // Con la hoja abierta (modal) el aviso va adentro, si no queda tapado.
  const dueño = hoja.open ? hoja : document.body;
  if (el.parentElement !== dueño) dueño.append(el);
  el.textContent = texto;
  el.dataset.tipo = tipo;
  el.hidden = false;
  clearTimeout((el as any)._t);
  (el as any)._t = setTimeout(() => (el!.hidden = true), tipo === 'mal' ? 6000 : 2500);
}

/** Corre una acción del panel: si falla, avisa y no deja nada a medias. */
async function accion<T>(fn: () => Promise<T>, boton?: HTMLElement | null): Promise<T | undefined> {
  const b = boton as HTMLButtonElement | null;
  if (b) b.disabled = true;
  try {
    return await fn();
  } catch (e: any) {
    if (e?.message !== 'clave') aviso(`No se pudo guardar: ${e?.message || 'error'}. Probá de nuevo.`, 'mal');
    return undefined;
  } finally {
    if (b) b.disabled = false;
  }
}

/** Cambio contra el período anterior. `menosEsMejor` para costos. */
function delta(actual: number | null, anterior: number | null, menosEsMejor = false) {
  if (actual == null || !anterior) return '';
  const d = (actual - anterior) / anterior;
  if (!Number.isFinite(d) || Math.abs(d) < 0.005) return '<span class="delta">= igual</span>';
  const bueno = menosEsMejor ? d < 0 : d > 0;
  return `<span class="delta ${bueno ? 'delta--bien' : 'delta--mal'}">${d > 0 ? '↑' : '↓'} ${num(Math.abs(d) * 100)} %</span>`;
}

/** Comparación contra la mediana: "2,3× la mediana" en verde o rojo. */
function vsMediana(v: number | null | undefined, m: number | null | undefined, menosEsMejor = false) {
  if (v == null || !m) return '';
  const r = v / m;
  const bueno = menosEsMejor ? r < 1 : r > 1;
  if (Math.abs(r - 1) < 0.05) return '<span class="delta">= mediana</span>';
  return `<span class="delta ${bueno ? 'delta--bien' : 'delta--mal'}" data-tip="Mediana de la cuenta: ${num(m, 1)}">${num(r, r < 10 ? 1 : 0)}× mediana</span>`;
}

function tarjeta(titulo: string, valor: string, extra: string, serie?: number[], nota?: string) {
  return `<article class="kpi">
    <header><span>${esc(titulo)}</span>${extra}</header>
    <div class="kpi__cuerpo"><b>${valor}</b>${serie ? sparkline(serie) : ''}</div>
    ${nota ? `<small>${nota}</small>` : ''}
  </article>`;
}

/** Escribe la vista solo si sigue siendo la pedida (una respuesta vieja no pisa a la nueva). */
function pintar(g: number, html: string) {
  if (g !== gen) return false;
  vista.innerHTML = html;
  return true;
}

/* --- Navegación ----------------------------------------------------------------- */

function leerHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  estado.cliente = acceso.cliente || h.get('c') || 'all';
  estado.tab = h.get('t') || 'resumen';
  estado.dias = Number(h.get('d')) || 7;
  estado.semana = /^\d{4}-\d{2}-\d{2}$/.test(h.get('s') || '') ? h.get('s')! : '';
  estado.corte = (['frio', 'retargeting', 'organico'].includes(h.get('k') || '') ? h.get('k') : 'total') as any;
  estado.pubs = (['periodo', '90', 'todas'].includes(h.get('p') || '') ? h.get('p') : '90') as any;
  estado.crm = {
    ...CRM_VACIO,
    q: h.get('q') || '',
    estado: h.get('e') || '',
    canal: h.get('ca') || '',
    temp: h.get('te') || '',
    resultado: h.get('r') || '',
    asistencia: h.get('a') || '',
    orden: h.get('o') || '',
  };
  const f = h.get('f');
  if (f) {
    const [tipo, ...id] = f.split(':');
    setTimeout(() => abrirFicha(tipo, id.join(':')), 0);
  }
}
function escribirHash(extra: Record<string, string> = {}) {
  const h = new URLSearchParams({ c: estado.cliente, t: estado.tab, d: String(estado.dias) });
  if (estado.semana && (estado.tab === 'anuncios' || estado.tab === 'embudo')) h.set('s', estado.semana);
  if (estado.tab === 'embudo' && estado.corte !== 'total') h.set('k', estado.corte);
  if (estado.tab === 'instagram' && estado.pubs !== '90') h.set('p', estado.pubs);
  if (estado.tab === 'crm') {
    const c = estado.crm;
    for (const [k, v] of [['q', c.q], ['e', c.estado], ['ca', c.canal], ['te', c.temp], ['r', c.resultado], ['a', c.asistencia], ['o', c.orden]])
      if (v) h.set(k, v);
  }
  for (const [k, v] of Object.entries(extra)) if (v) h.set(k, v);
  history.replaceState(null, '', '#' + h.toString());
}

function pintarNav() {
  const seg = $('[data-clientes]');
  const lista = acceso.cliente ? clientes : [{ slug: 'all', nombre: 'Agencia' }, ...clientes];
  seg.innerHTML = lista
    .map((c) => `<button type="button" data-cliente="${c.slug}" aria-pressed="${c.slug === estado.cliente}">${esc(c.nombre)}</button>`)
    .join('');
  const tabs = $('[data-tabs]');
  if (estado.cliente === 'all') {
    tabs.innerHTML = ['resumen', 'crm'].map((t) => `<button type="button" data-tab="${t}" aria-pressed="${t === estado.tab}">${t === 'crm' ? 'CRM' : 'Resumen'}</button>`).join('');
  } else {
    const c = clienteActual();
    const lista: [string, string][] = [
      ['resumen', 'Resumen'],
      ['embudo', 'Embudo'],
      ['instagram', 'Instagram'],
      ['anuncios', 'Anuncios'],
      ['bot', 'Bot'],
      ...(c?.tiene.includes('web') && !acceso.cliente ? ([['web', 'Web']] as [string, string][]) : []),
      ['crm', 'CRM'],
    ];
    tabs.innerHTML = lista.map(([t, n]) => `<button type="button" data-tab="${t}" aria-pressed="${t === estado.tab}">${n}</button>`).join('');
  }
  root.querySelectorAll<HTMLButtonElement>('[data-dias]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.dias) === estado.dias)));
  $('[data-rango]').hidden = ['anuncios', 'embudo', 'crm', 'web'].includes(estado.tab);
}

async function render(silencioso = false) {
  if (acceso.cliente) estado.cliente = acceso.cliente;
  if (estado.cliente === 'all' && !['resumen', 'crm'].includes(estado.tab)) estado.tab = 'resumen';
  const c = clienteActual();
  if (estado.tab === 'web' && (!c?.tiene.includes('web') || acceso.cliente)) estado.tab = 'resumen';
  const g = ++gen;
  if (!silencioso) {
    control.abort();
    control = new AbortController();
  }
  escribirHash(hoja.open && hoja.dataset.abierta ? { f: hoja.dataset.abierta } : {});
  pintarNav();
  const nombres: Record<string, string> = { resumen: 'Resumen', embudo: 'Embudo', instagram: 'Instagram', anuncios: 'Anuncios', bot: 'Bot', web: 'Web', crm: 'CRM' };
  $('[data-titulo]').textContent =
    estado.cliente === 'all' ? (estado.tab === 'crm' ? 'CRM de la agencia' : 'Resumen de la agencia') : `${c?.nombre} · ${nombres[estado.tab]}`;
  $('[data-hoy]').textContent = new Date().toLocaleString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (!silencioso) {
    if (vista.childElementCount && !vista.querySelector('.error')) vista.classList.add('vista--cargando');
    else vista.innerHTML = '<div class="cargando" aria-live="polite">Cargando…</div>';
  }
  try {
    if (estado.tab === 'resumen') await vistaResumen(g);
    else if (estado.tab === 'instagram') await vistaInstagram(g);
    else if (estado.tab === 'anuncios') await vistaAnuncios(g);
    else if (estado.tab === 'embudo') await vistaEmbudo(g);
    else if (estado.tab === 'bot') await vistaBot(g);
    else if (estado.tab === 'web') pintar(g, '<iframe class="web" src="/admin/panel/?embed=1" title="Panel de visitantes de la web"></iframe>');
    else if (estado.tab === 'crm') await vistaCrm(g);
  } catch (e: any) {
    if (e?.name === 'AbortError' || e?.message === 'clave' || g !== gen) return;
    pintar(g, `<div class="error-vista"><p class="error">No se pudieron leer los datos (${esc(e?.message)}).</p><button type="button" data-reintentar>Reintentar</button></div>`);
  } finally {
    if (g === gen) vista.classList.remove('vista--cargando');
  }
}

/* --- Resumen (agencia o cliente) ------------------------------------------------- */

function kpis(r: any, serie: any[], slug: string) {
  const a = r.actual;
  const b = r.anterior;
  const mA = monedaAds(slug);
  const mV = a.moneda || monedaVentas(slug);
  let html = `<div class="kpis">
    ${tarjeta('Conversaciones nuevas', num(a.conversaciones), delta(a.conversaciones, b.conversaciones), serie.map((d: any) => d.conversaciones), `${num(a.calificados)} calificadas · ${num(a.instagram)} por Instagram`)}
    ${tarjeta('Agendados', num(a.agendados), delta(a.agendados, b.agendados), serie.map((d: any) => d.agendados), `${pct(a.conversaciones ? a.agendados / a.conversaciones : null, 0)} de las conversaciones`)}
    ${a.gasto != null
      ? tarjeta('Costo por agendado', plata(a.costo_agendado, mA), delta(a.costo_agendado, b.costo_agendado, true), serie.map((d: any) => d.gasto || 0), `Gasto en anuncios: ${plata(a.gasto, mA)}`)
      : tarjeta('Citas hechas', num(a.asistieron), delta(a.asistieron, b.asistieron), undefined, 'Sin gasto de Meta leído en esta cuenta')}
    ${tarjeta('Seguidores netos', a.seguidores == null ? '—' : (a.seguidores > 0 ? '+' : '') + num(a.seguidores), delta(a.seguidores, b.seguidores), serie.map((d: any) => d.seguidores || 0), a.vistas != null ? `${num(a.vistas)} vistas · ${num(a.alcance)} de alcance` : 'Instagram')}
  </div>`;
  // Lo que se carga en el CRM: asistencia, cierres e ingresos.
  const conPlata = slug !== 'all';
  html += `<div class="kpis">
    ${tarjeta('Vinieron', num(a.asistieron), delta(a.asistieron, b.asistieron), undefined, `${num(a.no_vinieron)} no vinieron${a.asistieron + a.no_vinieron ? ` · ${pct(a.asistieron / (a.asistieron + a.no_vinieron), 0)} de asistencia` : ''}`)}
    ${tarjeta('Cierres', num(a.cierres), delta(a.cierres, b.cierres), undefined, a.tasa_cierre != null ? `${pct(a.tasa_cierre, 0)} de los que tienen resultado · ${num(a.no_cerraron)} no cerraron` : 'Se cargan en el CRM, en la ficha de cada persona')}
    ${conPlata ? tarjeta('Ingresos', plata(a.ingresos, mV), delta(a.ingresos, b.ingresos), undefined, a.ticket ? `Ticket medio ${plata(a.ticket, mV)}` : 'Monto de los tratamientos cerrados') : tarjeta('Citas hechas', num(a.asistieron), '', undefined, 'Todas las cuentas')}
    ${conPlata
      ? a.roas != null
        ? tarjeta('Retorno (ROAS)', `${num(a.roas, 1)}×`, delta(a.roas, b.roas), undefined, `Costo por cierre ${plata(a.costo_cierre, mA)}${a.cambio ? ` · ${textoCambio(a.cambio)}` : ''}`)
        : tarjeta('Costo por cierre', plata(a.costo_cierre, mA), '', undefined, a.moneda_ads && a.moneda && a.moneda_ads !== a.moneda && !a.cambio ? `Falta el tipo de cambio ${a.moneda_ads} → ${a.moneda} para el ROAS` : 'Gasto ÷ cierres del período')
      : ''}
  </div>`;
  return html;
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

function creativoMini(c: any, slug: string) {
  if (!c) return '<p class="vacio">Sin anuncios medidos la semana pasada.</p>';
  const abrir = c.creativo_id ? `data-ficha="creativo:${esc(c.creativo_id)}"` : '';
  return `<div class="mini-creativo" ${abrir}>
    <b>${esc(c.nombre)}</b>
    <span>${c.gasto ? `${plata(c.gasto, c.moneda || monedaAds(slug))} · ` : ''}${num(c.conversaciones)} conversaciones · ${num(c.agendados)} agendados${c.costo_agendado ? ` · ${plata(c.costo_agendado, c.moneda || monedaAds(slug))} por agendado` : ''}${c.cierres ? ` · ${num(c.cierres)} cierres` : ''}</span>
  </div>`;
}

async function vistaResumen(g: number) {
  const params = { cliente: estado.cliente, ...rango() };
  const [r, b, emb] = await Promise.all([
    leer('resumen', params),
    estado.cliente === 'all' ? null : leer('bot', params),
    // El cuello de la semana de cada cliente (si falla, el resumen sale igual).
    estado.cliente === 'all' && !acceso.cliente ? leer('embudo', { cliente: 'all' }).catch(() => null) : null,
  ]);
  const dias = r.series.map((d: any) => ({ etiqueta: diaCorto(d.dia), barra: d.conversaciones, linea: d.agendados }));
  let html = kpis(r, r.series, estado.cliente);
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
        const mA = monedaAds(k.slug);
        return `<article class="card card--cliente" data-ir="${k.slug}">
          <header class="card__head"><h2>${esc(k.nombre)}</h2><span class="ir">Ver →</span></header>
          ${embudo([
            { nombre: 'Conversaciones', n: a.conversaciones },
            { nombre: 'Calificadas', n: a.calificados },
            { nombre: 'Agendados', n: a.agendados },
            { nombre: 'Vinieron', n: a.asistieron },
            { nombre: 'Cerraron', n: a.cierres },
          ])}
          <dl class="datos">
            <div><dt>Costo por agendado</dt><dd>${plata(a.costo_agendado, mA)} ${delta(a.costo_agendado, k.anterior.costo_agendado, true)}</dd></div>
            <div><dt>Gasto en anuncios</dt><dd>${plata(a.gasto, mA)}</dd></div>
            <div><dt>Ingresos</dt><dd>${plata(a.ingresos, a.moneda || monedaVentas(k.slug))}</dd></div>
            <div><dt>Seguidores netos</dt><dd>${a.seguidores == null ? '—' : num(a.seguidores)} ${delta(a.seguidores, k.anterior.seguidores)}</dd></div>
          </dl>
          ${cuelloMini(emb?.clientes?.find((x: any) => x.cliente === k.slug)?.cuello)}
          <h3>Mejor creativo de la semana</h3>${creativoMini(k.mejor_creativo, k.slug)}
        </article>`;
      })
      .join('')}</div>`;
  } else {
    const c = clienteActual()!;
    html += `<div class="grid grid--2">
      <article class="card"><header class="card__head"><div><h2>Embudo del bot</h2><p>Conversaciones nuevas del período, hasta qué fase llegaron</p></div></header>${embudoFases(b, c)}</article>
      <article class="card"><header class="card__head"><h2>Mejor creativo de la semana</h2></header>${creativoMini(r.mejor_creativo, estado.cliente)}
        <h3>Canales</h3>${barrasH(b.canales.map((x: any) => ({ nombre: x.canal === 'ig' ? 'Instagram' : 'WhatsApp', n: x.n, extra: `${num(x.agendados)} agendados` })))}
      </article>
    </div>`;
  }
  pintar(g, html);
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
  if (pasos[0]) pasos[0] = { ...pasos[0], nombre: 'Escribieron', n: total };
  const agendados = b.fases.reduce((s: number, f: any) => s + (f.agendados || 0), 0);
  pasos.push({ nombre: 'Agendaron', n: agendados, quedan: undefined as any });
  return embudo(pasos);
}

/* --- Bot ------------------------------------------------------------------------ */

async function vistaBot(g: number) {
  const c = clienteActual()!;
  const b = await leer('bot', { cliente: estado.cliente, ...rango() });
  const fases: string[] = c.config.fases || [];
  const total = b.fases.reduce((s: number, f: any) => s + f.n, 0);
  const quedan = b.fases
    .filter((f: any) => f.n)
    .map((f: any) => ({ nombre: fases[f.fase] || `Fase ${f.fase}`, n: f.n - (f.agendados || 0), extra: `${pct(total ? f.n / total : null, 0)} del total` }));
  const ci = b.citas || {};
  const modos: Record<string, string> = { bot: 'Lo atiende el bot', humano: 'Lo atiende el equipo', listo: 'Terminó el flujo', cerrado: 'Cerrado', silencio: 'No es paciente nuevo' };
  pintar(
    g,
    `
  <div class="kpis">
    ${tarjeta('Escribieron', num(total), '', undefined, `${num(b.canales.find((x: any) => x.canal === 'ig')?.n || 0)} por Instagram`)}
    ${tarjeta('Citas agendadas', num(ci.total), '', undefined, `${num(ci.confirmadas)} confirmadas · ${num(ci.canceladas)} canceladas`)}
    ${tarjeta('No vinieron', num(ci.no_vino), '', undefined, `${num(ci.realizadas)} vinieron${ci.sin_marcar ? ` · <a href="#" data-ir-crm="sin_marcar">${num(ci.sin_marcar)} sin marcar</a>` : ''}`)}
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
      ${b.anuncios.length ? `<div class="tabla"><table><thead><tr><th>Anuncio</th><th class="n">Escribieron</th><th class="n">Calificados</th><th class="n">Agendados</th></tr></thead><tbody>${b.anuncios
        .map((a: any) => `<tr data-ficha="anuncio:${esc(a.anuncio_id)}"><td>${esc(a.nombre || a.anuncio_id)}</td><td class="n">${num(a.n)}</td><td class="n">${num(a.calificados)}</td><td class="n">${num(a.agendados)}</td></tr>`)
        .join('')}</tbody></table></div>` : '<p class="vacio">Nadie llegó desde un anuncio en el período.</p>'}
    </article>
  </div>`
  );
}

const minutos = (m: number) => (m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${num(m / 60, 1)} h` : `${num(m / 1440, 1)} d`);

/* --- Instagram -------------------------------------------------------------------- */

const TIPO_PUB: Record<string, string> = { REELS: 'Reel', FEED: 'Feed', VIDEO: 'Video', STORY: 'Historia' };
const tipoPub = (p: any) =>
  p.media_type === 'CAROUSEL_ALBUM' ? `Carrusel${p.hijos ? ` (${p.hijos})` : ''}` : p.media_type === 'IMAGE' ? 'Foto' : TIPO_PUB[p.tipo] || p.tipo || '—';

const COLS_PUBS: Col[] = [
  { k: 'fecha', t: 'Fecha', fmt: (v) => fecha(v, { day: 'numeric', month: 'short', year: '2-digit' }), csv: (f) => f.fecha },
  {
    k: 'texto',
    t: 'Publicación',
    fija: true,
    fmt: (v, f) => `<a href="${esc(f.link)}" target="_blank" rel="noopener">${esc((v || '').slice(0, 70) || tipoPub(f))}</a>
      <span class="tag">${esc(tipoPub(f))}</span>${f.trial_titulo ? '<span class="tag">Trial</span>' : ''}${f.anuncios ? `<span class="tag tag--ad">Anuncio${f.anuncios > 1 ? ` ×${f.anuncios}` : ''}</span>` : ''}`,
    csv: (f) => f.texto,
  },
  { k: 'cuenta', t: 'Cuenta', oculta: true, fija: true },
  { k: 'vistas', t: 'Vistas', n: true },
  { k: 'vistas_1d', t: 'A 1 día', n: true, oculta: true, tip: 'Vistas a las 24 h de publicada' },
  { k: 'vistas_3d', t: 'A 3 días', n: true, oculta: true },
  { k: 'vistas_7d', t: 'A 7 días', n: true, tip: 'Vistas a los 7 días: compara piezas a la misma edad' },
  { k: 'vistas_30d', t: 'A 30 días', n: true, oculta: true },
  { k: 'alcance', t: 'Alcance', n: true },
  { k: 'skip_rate', t: 'Se van en 3 s', n: true, dec: 1, sufijo: ' %', tip: '% de las vistas que se van en los primeros 3 segundos (reels)' },
  { k: 'ret_s', t: 'Tiempo medio', n: true, dec: 1, sufijo: ' s' },
  { k: 'ret_pct', t: '% visto', n: true, dec: 0, sufijo: ' %', tip: 'Tiempo medio ÷ duración del video' },
  { k: 'duracion_s', t: 'Duración', n: true, dec: 0, sufijo: ' s', oculta: true },
  { k: 'likes', t: 'Likes', n: true, oculta: true },
  { k: 'comentarios', t: 'Comentarios', n: true },
  { k: 'comentarios_bot', t: 'Coment. al bot', n: true, oculta: true, tip: 'Comentarios con palabra clave que respondió el bot' },
  { k: 'compartidos', t: 'Compartidos', n: true },
  { k: 'guardados', t: 'Guardados', n: true },
  { k: 'follows', t: 'Seguidores', n: true, oculta: true, tip: 'Cuentas que empezaron a seguir desde esta publicación' },
  { k: 'visitas_perfil', t: 'Visitas al perfil', n: true, oculta: true },
  { k: 'interacciones', t: 'Interacciones', n: true, oculta: true },
  { k: 'tasa_interaccion', t: 'Interacción', n: true, dec: 1, sufijo: ' %', oculta: true, tip: 'Interacciones ÷ alcance' },
  { k: 'tasa_guardado', t: '% guardado', n: true, dec: 2, sufijo: ' %', oculta: true },
  { k: 'tasa_compartido', t: '% compartido', n: true, dec: 2, sufijo: ' %', oculta: true },
  { k: 'edad_d', t: 'Días', n: true, oculta: true },
];

const COLS_HIST: Col[] = [
  { k: 'fecha', t: 'Fecha', fmt: (v) => fecha(v, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) },
  { k: 'cuenta', t: 'Cuenta', fija: true, oculta: true },
  { k: 'vistas', t: 'Vistas', n: true },
  { k: 'alcance', t: 'Alcance', n: true },
  { k: 'tasa_adelante', t: 'Pasan rápido', n: true, dec: 0, sufijo: ' %', tip: 'Tocaron para pasar a la siguiente historia' },
  { k: 'tasa_atras', t: 'Vuelven', n: true, dec: 1, sufijo: ' %', oculta: true },
  { k: 'tasa_salida', t: 'Se van', n: true, dec: 1, sufijo: ' %', tip: 'Salieron de las historias' },
  { k: 'respuestas', t: 'Respuestas', n: true },
  { k: 'compartidos', t: 'Compartidos', n: true, oculta: true },
  { k: 'follows', t: 'Seguidores', n: true },
  { k: 'visitas_perfil', t: 'Visitas al perfil', n: true },
  { k: 'siguiente', t: 'A la cuenta siguiente', n: true, oculta: true },
  { k: 'link', t: 'Link', fija: true, fmt: (v) => (v ? `<a href="${esc(v)}" target="_blank" rel="noopener">Ver</a>` : '—') },
];

function desdePubs() {
  if (estado.pubs === 'todas') return {};
  if (estado.pubs === 'periodo') return rango();
  return { desde: utc(new Date(Date.now() - 90 * 864e5)) };
}

async function vistaInstagram(g: number) {
  const params = { cliente: estado.cliente, ...rango() };
  const [r, au] = await Promise.all([leer('instagram', params), leer('audiencia', params)]);
  const cuentas: string[] = [...new Set<string>(r.dias.map((d: any) => d.cuenta))];
  const suma = (k: string, lista = r.dias) => lista.reduce((s: number, d: any) => s + (d[k] || 0), 0);
  const seguidores = r.cuentas.reduce((s: number, c: any) => s + (c.seguidores || 0), 0);
  const ig = r.publicaciones.filter((p: any) => p.plataforma === 'instagram');
  const otras = r.publicaciones.filter((p: any) => p.plataforma !== 'instagram');
  const interacciones = suma('interacciones');
  const alcance = suma('alcance');
  const noSeg = suma('alcance_no_seguidores', au.dias);
  const siSeg = suma('alcance_seguidores', au.dias);

  const porCuenta = cuentas
    .map((cu) => {
      const pts = r.dias.filter((d: any) => d.cuenta === cu).map((d: any) => ({ etiqueta: diaCorto(d.fecha), valor: d.seguidores }));
      return `<article class="card"><header class="card__head"><div><h2>@${esc(cu)}</h2><p>Seguidores por día</p></div><b class="grande">${num(r.cuentas.find((c: any) => c.cuenta === cu)?.seguidores)}</b></header>${linea(pts, 'Seguidores')}</article>`;
    })
    .join('');

  // Alcance de seguidores y no seguidores por día (todas las cuentas del cliente).
  const porDia = new Map<string, { s: number; n: number }>();
  for (const d of au.dias) {
    const x = porDia.get(d.fecha) || { s: 0, n: 0 };
    x.s += d.alcance_seguidores || 0;
    x.n += d.alcance_no_seguidores || 0;
    porDia.set(d.fecha, x);
  }
  const diasAud = [...porDia.entries()].sort(([a], [b]) => a.localeCompare(b));
  const audiencia = siSeg + noSeg
    ? `<article class="card"><header class="card__head"><div><h2>Alcance: quién te ve</h2><p>No seguidores (gente nueva) y seguidores, por día</p></div><b class="grande">${pct(noSeg / (siSeg + noSeg), 0)}</b></header>
        ${barrasYLinea(diasAud.map(([d, x]) => ({ etiqueta: diaCorto(d), barra: x.s, linea: x.n })), { barra: 'Seguidores', linea: 'No seguidores' })}</article>`
    : '';

  // Demografía de seguidores (la última foto de cada cuenta).
  const demo = new Map<string, any[]>();
  for (const d of au.demografia) {
    const k = `${d.cuenta}|${d.dimension}`;
    if (!demo.has(k)) demo.set(k, []);
    demo.get(k)!.push(d);
  }
  const GENERO: Record<string, string> = { F: 'Mujeres', M: 'Hombres', U: 'Sin dato' };
  const demografia = cuentas
    .filter((cu) => demo.has(`${cu}|age`) || demo.has(`${cu}|city`))
    .map((cu) => {
      const edad = (demo.get(`${cu}|age`) || []).sort((a, b) => String(a.valor).localeCompare(String(b.valor)));
      const gen = demo.get(`${cu}|gender`) || [];
      const totalGen = gen.reduce((s, x) => s + x.cantidad, 0);
      const ciudades = (demo.get(`${cu}|city`) || []).slice(0, 8);
      return `<article class="card"><header class="card__head"><div><h2>Seguidores de @${esc(cu)}</h2><p>Edad, género y ciudad · ${esc(fecha(edad[0]?.fecha || ciudades[0]?.fecha, { day: 'numeric', month: 'short' }))}</p></div></header>
        ${gen.length ? `<p class="generos">${gen.map((x) => `<span><b>${pct(totalGen ? x.cantidad / totalGen : null, 0)}</b> ${esc(GENERO[x.valor] || x.valor)}</span>`).join('')}</p>` : ''}
        <div class="grid grid--2 grid--interno"><div><h3>Edad</h3>${barrasH(edad.map((x) => ({ nombre: x.valor, n: x.cantidad })))}</div>
        <div><h3>Ciudades</h3>${barrasH(ciudades.map((x) => ({ nombre: String(x.valor).split(',')[0], n: x.cantidad })))}</div></div></article>`;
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
      const id = lista[0].creativo_id;
      return `<article class="card card--trial"><header class="card__head"><div><h2>${id ? `<a href="#" data-ficha="creativo:${esc(id)}">${esc(creativo)}</a>` : esc(creativo)}</h2><p>${num(lista.length)} variantes${lista[0].formato ? ` · ${esc(lista[0].formato)}` : ''}</p></div>
        ${lista[0].creativo_url ? `<a class="tag tag--link" href="${esc(lista[0].creativo_url)}" target="_blank" rel="noopener">Notion</a>` : ''}</header>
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

  const ok = pintar(
    g,
    `
  <div class="kpis">
    ${tarjeta('Seguidores', num(seguidores), '', undefined, `${suma('seguidores_nuevos') >= 0 ? '+' : ''}${num(suma('seguidores_nuevos'))} en el período`)}
    ${tarjeta('Alcance', num(alcance), '', r.dias.map((d: any) => d.alcance || 0), siSeg + noSeg ? `${pct(noSeg / (siSeg + noSeg), 0)} no te sigue · ${num(suma('vistas'))} vistas` : `${num(suma('vistas'))} vistas`)}
    ${tarjeta('Interacción', alcance ? pct(interacciones / alcance) : '—', '', undefined, `${num(interacciones)} interacciones sobre el alcance`)}
    ${tarjeta('Visitas al perfil', num(suma('visitas_perfil')), '', r.dias.map((d: any) => d.visitas_perfil || 0), `${num(suma('clics_web'))} clics al link`)}
  </div>
  <article class="card">
    <header class="card__head"><div><h2>Publicaciones</h2><p>Tocá una para ver su ficha: crecimiento de vistas, retención, anuncios que la usan y a quién trajo. Filtrá por cualquier métrica.</p></div></header>
    <div data-tabla-pubs></div>
  </article>
  <div class="grid grid--2">${audiencia}${porCuenta || '<article class="card"><p class="vacio">Todavía no llegaron métricas de Instagram.</p></article>'}</div>
  ${demografia ? `<div class="grid grid--2">${demografia}</div>` : ''}
  <article class="card">
    <header class="card__head"><div><h2>Historias</h2><p>Se miden cada 4 horas mientras están publicadas. "Pasan rápido" y "Se van" muestran dónde pierden a la gente.</p></div></header>
    <div data-tabla-hist></div>
  </article>
  ${bloqueComentarios(r.comentarios)}
  ${trials ? `<h2 class="seccion">Trials por creativo</h2><div class="grid grid--3">${trials}</div>` : ''}
  ${otras.length ? `<article class="card"><header class="card__head"><div><h2>TikTok y YouTube</h2><p>Comparado con el mismo video en Instagram</p></div></header>${tablaOtras(otras, ig)}</article>` : ''}`
  );
  if (!ok) return;
  const cli = estado.cliente;
  tabla(vista.querySelector('[data-tabla-pubs]')!, {
    id: 'pubs',
    columnas: COLS_PUBS,
    orden: 'fecha:desc',
    buscar: 'Buscar en el texto',
    nombreCsv: `publicaciones-${cli}`,
    barra: `<select data-pubs-desde aria-label="Publicadas">
      <option value="90" ${estado.pubs === '90' ? 'selected' : ''}>Últimos 90 días</option>
      <option value="periodo" ${estado.pubs === 'periodo' ? 'selected' : ''}>En el período elegido</option>
      <option value="todas" ${estado.pubs === 'todas' ? 'selected' : ''}>Todas</option></select>
      <select data-pubs-tipo aria-label="Tipo"><option value="">Todos los tipos</option><option value="reel">Reels</option><option value="carrusel">Carruseles</option><option value="foto">Fotos</option></select>`,
    cargar: (p) => cargarServidor('publicaciones', p, { cliente: cli, plataforma: 'instagram', tipo: tipoPubs, ...desdePubs() }, (r) =>
      r.total ? `${num(r.resumen.vistas)} vistas · ${pct100(r.resumen.skip_rate, 0)} se van en 3 s · ${pct100(r.resumen.ret_pct, 0)} visto en promedio · ${num(r.resumen.comentarios)} comentarios` : ''
    ),
    abrir: (f) => abrirFicha('publicacion', f.id),
  });
  tabla(vista.querySelector('[data-tabla-hist]')!, {
    id: 'hist',
    columnas: COLS_HIST,
    orden: 'fecha:desc',
    buscar: false,
    limite: 20,
    nombreCsv: `historias-${cli}`,
    vacio: 'Todavía no hay historias medidas (llegan cada 4 horas).',
    cargar: (p) => cargarServidor('historias', p, { cliente: cli, ...rango() }, (r) =>
      r.total ? `${num(r.resumen.vistas)} vistas · ${num(r.resumen.respuestas)} respuestas · ${pct100(r.resumen.tasa_salida, 1)} se van en promedio` : ''
    ),
  });
}
let tipoPubs = '';

/** Pedido de una tabla del servidor (orden, filtros, búsqueda y paginado van en la URL). */
async function cargarServidor(ruta: string, p: Pedido, fijos: Record<string, string>, resumen?: (r: any) => string) {
  const params: Record<string, string> = { ...fijos, limite: String(p.limite), offset: String(p.offset) };
  if (p.orden) params.orden = p.orden;
  if (p.q) params.q = p.q;
  Object.assign(params, p.filtros);
  const r = await leer(ruta, params);
  return { filas: r.filas, total: r.total, resumen: resumen?.(r) };
}

/** Comentarios con palabra clave → DM del bot → agenda, por publicación y por palabra. */
function bloqueComentarios(c: any) {
  if (!c) return '';
  const tasa = (a: number, b: number) => (b ? pct(a / b, 0) : '—');
  const pubs = (c.publicaciones || [])
    .map(
      (p: any) => `<tr data-ficha="publicacion:${esc(p.media_id)}">
      <td>${p.fecha ? fecha(p.fecha, { day: 'numeric', month: 'short' }) : '—'}</td>
      <td class="texto">${esc((p.texto || '').slice(0, 70) || p.tipo || 'Publicación ' + String(p.media_id || '').slice(-6))}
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

function colsAnuncios(mA: string, mV: string, flechas: boolean): Col[] {
  const fl = (k: string, menos = false) => (v: any, f: any) => {
    const base = k === 'cpr' || k === 'costo_agendado' || k === 'cpm' ? plata(v, f.moneda || mA) : k === 'roas' ? (v == null ? '—' : `${num(v, 1)}×`) : pct(v, k === 'ctr' ? 2 : 1);
    return flechas && f.anterior ? `${base} ${delta(v, f.anterior[k], menos)}` : base;
  };
  return [
    {
      k: 'nombre',
      t: 'Creativo',
      fmt: (v, f) => `<b>${esc(v)}</b>${f.creativo_id ? '' : '<span class="tag tag--aviso">Sin creativo en Notion</span>'}${f.formato ? `<span class="tag">${esc(f.formato)}</span>` : ''}${
        f.tiene_curva ? '<span class="tag">Curva</span>' : ''
      }${f.anuncios?.length > 1 ? `<small class="sutil"> ${f.anuncios.length} anuncios</small>` : ''}`,
    },
    { k: 'gasto', t: 'Gasto', n: true, fmt: (v, f) => plata(v, f.moneda || mA) },
    { k: 'resultados', t: 'Resultados', n: true },
    { k: 'cpr', t: 'CPR', n: true, fmt: fl('cpr', true), tip: 'Costo por resultado' },
    { k: 'cpm', t: 'CPM', n: true, fmt: fl('cpm', true), oculta: true },
    { k: 'hr', t: 'Hook', n: true, escala: 100, dec: 1, sufijo: ' %', fmt: fl('hr'), tip: 'Reproducciones de 3 s ÷ impresiones' },
    { k: 'hold', t: 'Hold', n: true, escala: 100, dec: 1, sufijo: ' %', fmt: fl('hold'), tip: 'ThruPlays (15 s o completo) ÷ reproducciones de 3 s' },
    { k: 'rr', t: 'Al 100 %', n: true, escala: 100, dec: 1, sufijo: ' %', fmt: fl('rr'), tip: 'Reproducciones al 100 % ÷ de 3 s', oculta: true },
    { k: 'p50_pct', t: 'Al 50 %', n: true, escala: 100, dec: 0, sufijo: ' %', oculta: true },
    { k: 'tiempo_medio_s', t: 'Tiempo medio', n: true, dec: 1, sufijo: ' s', oculta: true },
    { k: 'ctr', t: 'CTR', n: true, escala: 100, dec: 2, sufijo: ' %', fmt: fl('ctr') },
    { k: 'conversaciones', t: 'Conversaciones', n: true },
    { k: 'calificados', t: 'Calificados', n: true, oculta: true },
    { k: 'agendados', t: 'Agendados', n: true, fmt: (v) => `<b>${num(v)}</b>` },
    { k: 'asistieron', t: 'Vinieron', n: true },
    { k: 'cierres', t: 'Cierres', n: true },
    { k: 'ingresos', t: 'Ingresos', n: true, fmt: (v) => (v ? plata(v, mV) : '—'), oculta: true },
    { k: 'costo_agendado', t: 'Costo por agendado', n: true, fmt: fl('costo_agendado', true) },
    { k: 'roas', t: 'ROAS', n: true, dec: 1, sufijo: '×', fmt: fl('roas'), tip: 'Ingresos de los que llegaron por el anuncio ÷ gasto (misma moneda)' },
  ];
}

/* --- Embudo semanal y cuello de botella --------------------------------------------- */

const CORTES: [string, string][] = [
  ['total', 'Total'],
  ['frio', 'Frío'],
  ['retargeting', 'Retargeting'],
  ['organico', 'Orgánico'],
];

/** "Paso → paso: 23 % contra 41 %". */
const fraseCuello = (c: any) =>
  `<b>${esc(c.desde)} → ${esc(c.hasta)}</b>: pasó el ${pct(c.tasa, 0)} contra ${pct(c.base, 0)} de las 4 semanas anteriores`;

/** Línea del cuello para la tarjeta de cada cliente en la vista Agencia. */
function cuelloMini(c: any) {
  if (!c) return '';
  return `<p class="cuello-mini">Cuello de la semana · ${esc(c.embudo)}<br>${fraseCuello(c)} (${num(c.perdidos_de_mas)} personas de más)</p>`;
}

const NOMBRE_CARTEL: Record<string, string> = {
  oferta: 'Cartel: terminó la oferta',
  completo: 'Cartel: completó todo',
  limite: 'Cartel o link: límite de guiones',
  aviso_avatar: 'Aviso: terminó el avatar',
  aviso_copiar: 'Aviso: copió un guion',
  espera: 'Tarjeta mientras genera',
  regreso: 'Banner de regreso',
  fin_oferta: 'Link al final de la oferta',
  fin_avatar: 'Link al final del avatar',
  fin_guion: 'Link al final del guion',
  flotante: 'Botón flotante',
  cartel: 'Cartel: terminó la oferta',
  exclusivo: 'Cartel: completó todo',
  limite_cartel: 'Cartel: límite de guiones',
};

async function vistaEmbudo(g: number) {
  const r = await leer('embudo', { cliente: estado.cliente, ...(estado.semana ? { semana: estado.semana } : {}) });
  if (!estado.semana) {
    estado.semana = r.semana.lunes;
    escribirHash();
  }
  const c = r.clientes[0];
  if (!c) return pintar(g, '<p class="vacio">Sin datos.</p>');
  const corte = estado.corte;
  const embs = c.embudos.map((e: any) => ({ ...e, a: e.cortes[corte] }));
  const cuellos = embs.filter((e: any) => e.a.cuello).map((e: any) => ({ embudo: e.nombre, ...e.a.cuello }));
  cuellos.sort((a: any, b: any) => b.perdidos_de_mas - a.perdidos_de_mas);
  const cuello = cuellos[0];
  const debiles = embs.filter((e: any) => e.a.estructural);
  const mV = monedaVentas();
  const x = c.extra || {};
  const fmtMin = (m: number | null) => (m == null ? '—' : m < 60 ? `${num(m, 0)} min` : `${num(m / 60, 1)} h`);

  const tarjetaCuello = `<article class="card cuello-card">
    <header class="card__head"><div><h2>Cuello de botella de la semana</h2>
      <p>El paso que más gente perdió de más contra su promedio de las 4 semanas anteriores (con al menos ${r.minimo} personas en el paso anterior).</p></div></header>
    ${
      cuello
        ? `<p class="cuello-frase">${fraseCuello(cuello)}. Se perdieron <b>${num(cuello.perdidos_de_mas)} personas de más</b> (de ${num(cuello.n)}).</p>
           <p class="sutil">${esc(cuello.embudo)}</p>
           ${cuellos.length > 1 ? `<ul class="cuello-lista">${cuellos.slice(1).map((k: any) => `<li>${esc(k.embudo)}: ${fraseCuello(k)} (${num(k.perdidos_de_mas)} de más)</li>`).join('')}</ul>` : ''}`
        : `<p class="cuello-frase">Ningún paso cayó contra su promedio con datos suficientes.</p>`
    }
    ${
      debiles.length
        ? `<h3>El paso más débil de cada embudo</h3><ul class="cuello-lista">${debiles
            .map((e: any) => `<li>${esc(e.nombre)}: <b>${esc(e.a.estructural.desde)} → ${esc(e.a.estructural.hasta)}</b>, pasa el ${pct(e.a.estructural.tasa, 0)}</li>`)
            .join('')}</ul>`
        : ''
    }
  </article>`;

  const extras =
    c.cliente !== 'gravity'
      ? `<article class="card"><header class="card__head"><div><h2>Después de escribir</h2><p>De la gente que escribió esa semana</p></div></header>
          <dl class="datos">
            <div><dt>Respuesta del equipo (mediana)</dt><dd>${fmtMin(x.respuesta?.mediana ?? null)}</dd><small class="sutil">${num(x.respuesta?.casos || 0)} pases</small></div>
            <div><dt>Seguimiento automático</dt><dd>${num(x.seguimiento?.respondieron || 0)} de ${num(x.seguimiento?.recibieron || 0)} respondieron</dd></div>
            <div><dt>No vinieron</dt><dd>${num(x.no_vino?.no_vinieron || 0)} · ${num(x.no_vino?.reprogramaron || 0)} reprogramaron</dd></div>
            <div><dt>Ingresos (cerraron)</dt><dd>${plata(x.ingresos?.[corte] || 0, mV)}</dd></div>
          </dl></article>`
      : '';

  const perdida = (c.tablas?.perdida || []).filter((a: any) => corte === 'total' || a.trafico === corte);
  const esBot = c.cliente !== 'gravity';
  const tablaPerdida = perdida.length
    ? `<article class="card"><header class="card__head"><div><h2>${esBot ? 'Conversaciones de Meta contra las que llegaron al bot' : 'Clics de Meta contra visitas reales'}</h2>
        <p>${esBot ? 'Meta cuenta conversaciones iniciadas; el bot, la gente que escribió por cada anuncio.' : 'Meta cuenta clics; la web, los navegadores que llegaron con ese anuncio. La diferencia es gente que se fue antes de que cargue la página. Los anuncios con el mismo nombre van juntos.'}${
          c.tablas?.meta_hasta ? ` Meta mandó datos hasta el ${esc(c.tablas.meta_hasta.slice(8, 10))}/${esc(c.tablas.meta_hasta.slice(5, 7))}: se comparan solo esos días.` : ''
        }</p></div></header>
        <div class="tabla"><table><thead><tr><th>Anuncio</th><th>Tráfico</th><th class="n">Gasto</th><th class="n">${esBot ? 'Conversaciones (Meta)' : 'Clics (Meta)'}</th>${esBot ? '' : '<th class="n">Vistas de la página (Meta)</th>'}<th class="n">${esBot ? 'Escribieron' : 'Llegaron'}</th><th class="n">Se perdió</th></tr></thead>
        <tbody>${perdida
          .map((a: any) => {
            const ref = esBot ? a.conv : a.clics;
            const se = ref ? 1 - a.llegaron / ref : null;
            return `<tr data-ficha="anuncio:${esc(a.ad_id)}"><td>${esc(a.nombre || a.ad_id)}${c.cliente === 'gravity' ? ` <small class="sutil">${a.embudo === 'landing' ? 'landing' : 'quiz'}</small>` : ''}</td>
              <td>${a.trafico === 'retargeting' ? 'Retargeting' : 'Frío'}</td><td class="n">${plata(a.gasto, monedaAds())}</td>
              <td class="n">${num(ref)}</td>${esBot ? '' : `<td class="n">${num(a.lpv)}</td>`}<td class="n">${num(a.llegaron)}</td>
              <td class="n">${se == null ? '—' : se < 0 ? '<span class="sutil" title="Llegaron más navegadores que los clics que contó Meta">0 %</span>' : pct(se, 0)}</td></tr>`;
          })
          .join('')}</tbody></table></div></article>`
    : '';

  const carteles = c.tablas?.carteles || [];
  const tablaCarteles =
    c.cliente === 'gravity'
      ? `<article class="card"><header class="card__head"><div><h2>Carteles y contactos del recurso</h2>
          <p>Navegadores que vieron cada punto de contacto, cómo lo cerraron, cuántos tocaron WhatsApp y cuántos escribieron después. Se mide desde el 08/12.</p></div></header>
          ${
            carteles.length
              ? `<div class="tabla"><table><thead><tr><th>Punto de contacto</th><th class="n">Vieron</th><th class="n">Cerraron</th><th>Cómo</th><th class="n">Tocaron WhatsApp</th><th class="n">% clic</th><th class="n">Escribieron</th></tr></thead>
              <tbody>${carteles
                .map(
                  (k: any) => `<tr><td>${esc(NOMBRE_CARTEL[k.m] || k.m)}</td><td class="n">${num(k.vistos)}</td><td class="n">${num(k.cerrados)}</td>
                  <td>${Object.entries(k.como || {}).map(([como, n]) => `${({ boton: 'botón', esc: 'Esc / volver', afuera: 'tocando afuera', tiempo: 'se fue solo' } as any)[como] || como} ${num(n)}`).join(' · ') || '—'}</td>
                  <td class="n">${num(k.clics)}</td><td class="n">${k.vistos ? pct(k.clics / k.vistos, 0) : '—'}</td><td class="n">${num(k.escribieron)}</td></tr>`
                )
                .join('')}</tbody></table></div>`
              : '<p class="vacio">Todavía sin datos esa semana.</p>'
          }</article>`
      : '';

  pintar(
    g,
    `<div class="semana">
      <button type="button" data-semana="-7" aria-label="Semana anterior">‹</button>
      <b>Semana del ${diaCorto(r.semana.lunes)} al ${diaCorto(r.semana.domingo)}</b>
      <button type="button" data-semana="7" aria-label="Semana siguiente">›</button>
      <span>La gente que entró esa semana y hasta dónde llegó (aunque haya sido después), contra el promedio de las 4 semanas anteriores</span>
    </div>
    <div class="seg seg--cortes" role="group" aria-label="Tráfico">${CORTES.map(([k, n]) => `<button type="button" data-corte="${k}" aria-pressed="${k === corte}">${n}</button>`).join('')}</div>
    ${corte === 'retargeting' && !embs.some((e: any) => e.a.pasos.some((p: any) => p.n)) ? '<p class="aviso">Sin retargeting esa semana. Se reconoce por el nombre: el conjunto o la campaña tienen que decir "RT".</p>' : ''}
    ${tarjetaCuello}
    ${embs
      .map(
        (e: any) => `<article class="card">
          <header class="card__head"><div><h2>${esc(e.nombre)}</h2><p>${e.a.pocos_datos ? 'Pocos datos para comparar esta semana. ' : ''}Pasó = % del paso anterior · Promedio = de las 4 semanas anteriores</p></div></header>
          ${embudoSemanal(e.a.pasos, { cuello: e.a.cuello?.id, estructural: e.a.estructural?.id })}
        </article>`
      )
      .join('')}
    ${extras}
    ${tablaCarteles}
    ${tablaPerdida}`
  );
}

async function vistaAnuncios(g: number) {
  const r = await leer('anuncios', { cliente: estado.cliente, ...(estado.semana ? { semana: estado.semana } : {}) });
  if (!estado.semana) {
    estado.semana = r.semana.lunes;
    escribirHash();
  }
  const c = clienteActual()!;
  const mA = monedaAds();
  const mV = monedaVentas();
  const sinMeta = !c.tiene.includes('ads_api');
  const sinCreativo = r.sin_creativo.length && !acceso.cliente
    ? `<article class="card"><header class="card__head"><div><h2>Anuncios sin creativo</h2><p>El nombre del anuncio no coincide con ningún título del Planificador. Enlazalos una vez y quedan.</p></div></header>
      <ul class="enlazar">${r.sin_creativo
        .map(
          (s: any) => `<li><span>${esc(s.nombre)}</span><select data-enlazar="${esc(s.clave)}" data-enlazar-cliente="${esc(s.cliente)}">
          <option value="">Elegir creativo…</option>${r.creativos.filter((k: any) => k.cliente === s.cliente).map((k: any) => `<option value="${k.id}">${esc(k.titulo)}</option>`).join('')}</select></li>`
        )
        .join('')}</ul></article>`
    : '';
  const gasto = r.filas.reduce((s: number, f: any) => s + (f.gasto || 0), 0);
  const agendados = r.filas.reduce((s: number, f: any) => s + (f.agendados || 0), 0);
  const cierres = r.filas.reduce((s: number, f: any) => s + (f.cierres || 0), 0);
  const ok = pintar(
    g,
    `
  <div class="semana">
    <button type="button" data-semana="-7" aria-label="Semana anterior">‹</button>
    <b>Semana del ${diaCorto(r.semana.lunes)} al ${diaCorto(r.semana.domingo)}</b>
    <button type="button" data-semana="7" aria-label="Semana siguiente">›</button>
    <span>${plata(gasto, mA)} · ${num(agendados)} agendados · ${num(cierres)} cierres · las flechas comparan con la semana anterior</span>
  </div>
  ${sinMeta ? '<p class="aviso">Meta no deja leer el gasto de esta cuenta: se muestra lo que trajo cada anuncio al bot.</p>' : ''}
  <article class="card">
    <header class="card__head"><div><h2>Por creativo</h2><p>Tocá un creativo para ver su curva de retención, sus anuncios, el crecimiento orgánico y a quién trajo. Vinieron y cierres cuentan a la gente que escribió esa semana.</p></div></header>
    <div data-tabla-creativos></div>
  </article>
  <article class="card">
    <header class="card__head"><div><h2>Por anuncio</h2><p>Cada anuncio por separado (varios anuncios pueden usar el mismo creativo)</p></div></header>
    <div data-tabla-ads></div>
  </article>
  ${sinCreativo}`
  );
  if (!ok) return;
  const cols = colsAnuncios(mA, mV, true).filter((x) => !sinMeta || ['nombre', 'conversaciones', 'calificados', 'agendados', 'asistieron', 'cierres', 'ingresos'].includes(x.k));
  tabla(vista.querySelector('[data-tabla-creativos]')!, {
    id: 'creativos',
    columnas: cols,
    orden: sinMeta ? 'conversaciones:desc' : 'gasto:desc',
    buscar: 'Buscar creativo',
    nombreCsv: `creativos-${estado.cliente}-${r.semana.lunes}`,
    vacio: 'No hubo anuncios con actividad esta semana.',
    cargar: local(r.filas, cols),
    abrir: (f) => (f.creativo_id ? abrirFicha('creativo', f.creativo_id) : f.anuncios?.[0]?.ad_id && abrirFicha('anuncio', f.anuncios[0].ad_id)),
  });
  const ads = r.filas.flatMap((f: any) => (f.anuncios || []).map((a: any) => ({ ...a, nombre: a.nombre || a.ad_id, creativo: f.nombre })));
  const colsAds: Col[] = [
    { k: 'nombre', t: 'Anuncio', fmt: (v, f) => `${esc(v)}${f.campana ? ` <small class="sutil">${esc(f.campana)}</small>` : ''}${f.sin_meta ? '<span class="tag">Sin datos de Meta</span>' : ''}` },
    { k: 'creativo', t: 'Creativo', oculta: true },
    ...colsAnuncios(mA, mV, false).filter((x) => x.k !== 'nombre' && (!sinMeta || ['conversaciones', 'calificados', 'agendados', 'asistieron', 'cierres'].includes(x.k))),
    { k: 'rank_calidad', t: 'Calidad', fija: true, oculta: true, fmt: (v) => rank(v) },
  ];
  tabla(vista.querySelector('[data-tabla-ads]')!, {
    id: 'ads',
    columnas: colsAds,
    orden: sinMeta ? 'conversaciones:desc' : 'gasto:desc',
    buscar: 'Buscar anuncio',
    limite: 25,
    nombreCsv: `anuncios-${estado.cliente}-${r.semana.lunes}`,
    cargar: local(ads, colsAds, ['nombre', 'creativo', 'campana']),
    abrir: (f) => abrirFicha('anuncio', f.ad_id),
  });
}

const RANK: Record<string, [string, string]> = {
  ABOVE_AVERAGE: ['Arriba del promedio', 'bien'],
  AVERAGE: ['Promedio', ''],
  BELOW_AVERAGE_35: ['Abajo (35 % peor)', 'mal'],
  BELOW_AVERAGE_20: ['Abajo (20 % peor)', 'mal'],
  BELOW_AVERAGE_10: ['Abajo (10 % peor)', 'mal'],
};
const rank = (v: string | null) => {
  if (!v || v === 'UNKNOWN') return '—';
  const [t, c] = RANK[v] || [v, ''];
  return `<span class="delta ${c ? `delta--${c}` : ''}">${esc(t)}</span>`;
};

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
const ASIS: Record<string, string> = { asistio: 'Vino', no_vino: 'No vino' };
function citaCelda(c: any) {
  if (!c?.inicio) return '—';
  const pasada = c.inicio < utc(new Date());
  const marca = c.asistencia
    ? `<span class="asis asis--${c.asistencia}">${ASIS[c.asistencia]}</span>`
    : pasada && c.estado !== 'cancelada'
      ? '<span class="asis asis--falta">Sin marcar</span>'
      : c.estado === 'cancelada'
        ? '<span class="asis">Cancelada</span>'
        : '';
  return `${fecha(c.inicio, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} ${marca}`;
}
const RESULTADO: Record<string, string> = { cerro: 'Cerró', no_cerro: 'No cerró', en_proceso: 'En proceso' };

async function vistaCrm(g: number) {
  const f = estado.crm;
  const r = await leer('crm', {
    cliente: estado.cliente, q: f.q, estado: f.estado, canal: f.canal, temp: f.temp, resultado: f.resultado, asistencia: f.asistencia, orden: f.orden, offset: String(f.offset || 0),
  });
  const conteo = new Map<string, number>(r.conteo.map((x: any) => [x.estado, x.n]));
  const totalTodos = [...conteo.values()].reduce((s, n) => s + n, 0);
  const sel = (attr: string, valor: string, opciones: [string, string][], etiqueta: string) =>
    `<select ${attr} aria-label="${etiqueta}">${opciones.map(([v, t]) => `<option value="${v}" ${valor === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const mV = (slug: string) => monedaVentas(slug);
  const ok = pintar(
    g,
    `
  <div class="crm-barra">
    <div class="chips">${[['', 'Todos', totalTodos], ...Object.entries(ESTADOS).map(([k, v]) => [k, v, conteo.get(k) || 0])]
      .filter(([k, , n]) => !k || n)
      .map(([k, v, n]) => `<button type="button" data-crm-estado="${k}" aria-pressed="${f.estado === k}">${esc(v)} <span>${num(n)}</span></button>`)
      .join('')}</div>
    <div class="filtros">
      ${sel('data-crm="canal"', f.canal, [['', 'Todos los canales'], ['wa', 'WhatsApp'], ['ig', 'Instagram'], ['web', 'Web']], 'Canal')}
      ${sel('data-crm="temp"', f.temp, [['', 'Cualquier temperatura'], ['caliente', 'Calientes'], ['tibio', 'Tibios'], ['frio', 'Fríos']], 'Temperatura')}
      ${sel('data-crm="asistencia"', f.asistencia, [['', 'Cualquier asistencia'], ['vino', 'Vinieron'], ['no_vino', 'No vinieron'], ['sin_marcar', 'Citas sin marcar']], 'Asistencia')}
      ${sel('data-crm="resultado"', f.resultado, [['', 'Cualquier resultado'], ['cerro', 'Cerraron'], ['no_cerro', 'No cerraron'], ['en_proceso', 'En proceso'], ['sin', 'Sin resultado']], 'Resultado')}
      ${sel('data-crm="orden"', f.orden, [['', 'Última actividad'], ['cita', 'Fecha de la cita'], ['monto', 'Monto cerrado'], ['creado', 'Más nuevos']], 'Orden')}
      ${estado.cliente !== 'all' ? '<button type="button" class="boton" data-tratamientos>Tratamientos y moneda</button>' : ''}
      ${r.sugerencias ? `<button type="button" class="boton-aviso" data-sugerencias>${num(r.sugerencias)} posibles duplicados</button>` : ''}
    </div>
  </div>
  <article class="card">
    <header class="card__head"><div><h2>${num(r.total)} personas</h2><p>Tocá una persona para marcar si vino a la cita y cargar qué tratamiento cerró</p></div>
      ${r.total > 100 ? `<span class="tt__pager"><button type="button" data-crm-pag="-1" ${f.offset ? '' : 'disabled'}>‹</button> ${num(f.offset + 1)}–${num(Math.min(r.total, f.offset + 100))} <button type="button" data-crm-pag="1" ${f.offset + 100 >= r.total ? 'disabled' : ''}>›</button></span>` : ''}</header>
    ${r.personas.length ? `<div class="tabla"><table class="tabla-crm"><thead><tr><th>Persona</th>${estado.cliente === 'all' ? '<th>Cliente</th>' : ''}<th>Canales</th><th>Estado</th><th>Cita</th><th>Resultado</th><th>Anuncio</th><th class="n">Última actividad</th></tr></thead><tbody>${r.personas
      .map(
        (p: any) => `<tr data-persona="${p.id}"><td><b>${esc(p.nombre || 'Sin nombre')}</b> ${temp(p.temperatura)}${p.nota ? '<span class="tag">Nota</span>' : ''}</td>
        ${estado.cliente === 'all' ? `<td>${esc(nombreCliente(p.cliente))}</td>` : ''}
        <td>${canalesDe(p.ids)}</td><td><span class="estado estado--${p.estado}">${esc(ESTADOS[p.estado] || p.estado)}</span>${p.manual ? ' <small>(a mano)</small>' : ''}</td>
        <td>${citaCelda(p.cita)}</td>
        <td class="texto">${p.cierres ? `<b>${esc(p.tratamientos || '')}</b>${p.monto ? ` · ${plata(p.monto, mV(p.cliente))}` : ''}` : p.resultado ? `<span class="sutil">${esc(RESULTADO[p.resultado])}</span>` : '—'}</td>
        <td class="texto">${esc(p.anuncio || '—')}${p.anuncio_origen === 'web' ? ' <small class="sutil">web</small>' : ''}</td><td class="n">${hace(p.ultima_actividad)}</td></tr>`
      )
      .join('')}</tbody></table></div>` : '<p class="vacio">No hay personas con esos filtros.</p>'}
  </article>`
  );
  if (ok) $<HTMLInputElement>('[data-buscar]').value = f.q;
}

/* --- Panel lateral: persona ------------------------------------------------------------ */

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
const MOTIVOS: Record<string, string> = {
  precio: 'Precio',
  lo_piensa: 'Lo está pensando',
  miedo: 'Miedo o dudas',
  otro_lugar: 'Se fue a otro lugar',
  no_califica: 'No es candidato/a',
  otro: 'Otro',
};

function abrirHoja(ficha = '') {
  hoja.dataset.abierta = ficha;
  hojaCuerpo.innerHTML = '<div class="cargando">Cargando…</div>';
  if (!hoja.open) hoja.showModal();
  hoja.scrollTop = 0;
  escribirHash(ficha ? { f: ficha } : {});
}

let personaAbierta = 0;
async function abrirPersona(id: number) {
  personaAbierta = id;
  abrirHoja();
  let r: any;
  try {
    r = await api('persona', { id: String(id) });
  } catch (e: any) {
    if (e?.message !== 'clave') hojaCuerpo.innerHTML = `<p class="error">No se pudo abrir la ficha (${esc(e?.message)}). <button type="button" data-persona="${id}">Reintentar</button></p>`;
    return;
  }
  if (personaAbierta !== id) return;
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
  const clarity = r.visitantes.length && !acceso.cliente ? `<a class="boton" href="https://clarity.microsoft.com/projects/view/yzain7fn0c/impressions" target="_blank" rel="noopener">Grabaciones en Clarity</a>` : '';
  const bots = r.bot
    .map((b: any) => {
      const datos = Object.entries(b.datos || {}).filter(([, v]) => v && String(v).length);
      return `<div class="bloque"><h4>${b.canal === 'ig' ? 'Instagram' : 'WhatsApp'} · fase ${esc(r.fases[b.fase] || b.fase_txt || b.fase)}</h4>
        <p>${b.etiquetas.map((e: string) => `<span class="tag">${esc(e)}</span>`).join('') || '<span class="sutil">Sin etiquetas</span>'}</p>
        ${b.anuncio_texto ? `<p class="sutil">Llegó por un anuncio${b.anuncio_id ? ` (<a href="#" data-ficha="anuncio:${esc(b.anuncio_id)}">ver anuncio</a>)` : ''}: "${esc(String(b.anuncio_texto).slice(0, 80))}"</p>` : ''}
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

  // Qué anuncio la trajo: el de Click to WhatsApp (bot) o el primer clic pago a la web.
  const ad = r.anuncio;
  const origenAd = ad
    ? `<div class="bloque"><h4>Anuncio que la trajo</h4>
        <p><b>${ad.id ? `<a href="#" data-ficha="anuncio:${esc(ad.id)}">${esc(ad.nombre)}</a>` : esc(ad.nombre)}</b>
          <span class="tag">${ad.origen === 'web' ? 'Web' : 'Bot'}</span></p>
        <p class="sutil">${[
          ad.campana ? esc(ad.campana) : '',
          ad.conjunto ? esc(ad.conjunto) : '',
          ad.pagina ? `entró a ${esc(ad.pagina)}` : '',
          ad.fecha ? `${ad.origen === 'web' ? 'clic' : 'escribió'} el ${fecha(ad.fecha, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '',
        ].filter(Boolean).join(' · ')}</p>
        ${ad.origen === 'web' && !ad.id ? '<p class="sutil">Sin pasar al anuncio de Meta: se muestra lo que vino en la URL.</p>' : ''}
      </div>`
    : '';

  // Citas con Vino / No vino / Sin marcar.
  const ahora = utc(new Date(Date.now() + 12 * 36e5));
  const citas = r.citas.length
    ? `<div class="bloque bloque--citas"><h4>Citas</h4><ul class="citas-lista">${r.citas
        .map((c: any) => {
          const marcable = c.inicio && c.inicio <= ahora;
          const boton = (v: string, t: string) =>
            `<button type="button" data-asistencia="${v}" data-cita="${esc(c.id)}" data-cita-cliente="${esc(c.cliente)}" aria-pressed="${(c.asistencia || '') === v}">${t}</button>`;
          return `<li><div><b>${fecha(c.inicio, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b>
              <span class="sutil">${esc(c.estado || '')}${!c.asistencia && c.no_show ? ' · el bot la marcó como no vino' : ''}${c.sede ? ` · ${esc(c.sede)}` : ''}${c.origen === 'calendly' ? ' · Calendly' : ''}</span>
              ${c.asistencia_por ? `<small class="sutil">Marcó ${esc(c.asistencia_por)} ${hace(c.asistencia_at)}</small>` : ''}</div>
            ${marcable ? `<div class="seg seg--mini" role="group" aria-label="Asistencia">${boton('asistio', 'Vino')}${boton('no_vino', 'No vino')}${boton('', 'Sin marcar')}</div>` : '<span class="sutil">Todavía no pasó</span>'}</li>`;
        })
        .join('')}</ul>${
        ['caro', 'guille'].includes(p.cliente) ? '<p class="sutil nota-bot">Al marcar "No vino" el bot le ofrece reprogramar: si la cita fue hoy o ayer, con su mensaje de siempre; si fue hace 2 o 3 días, solo si escribió en las últimas 24 h. Si no puede, deja una nota en Chatwoot.</p>' : ''
      }</div>`
    : '';

  // Resultado: cierres con tratamiento y monto.
  const moneda = r.moneda_ventas || monedaVentas(p.cliente);
  const lista = r.cierres
    .map(
      (z: any) => `<li class="cierre cierre--${z.resultado}"><div><b>${[
        esc(RESULTADO[z.resultado]),
        z.tratamiento ? esc(z.tratamiento) : '',
        z.monto != null ? plata(z.monto, z.moneda || moneda) : '',
        z.motivo ? esc(MOTIVOS[z.motivo] || z.motivo) : '',
      ].filter(Boolean).join(' · ')}</b>
        <small class="sutil">${z.fecha ? fecha(z.fecha, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}${z.creado_por ? ` · cargó ${esc(z.creado_por)}` : ''}${z.nota ? ` · ${esc(z.nota)}` : ''}</small></div>
        <span><button type="button" data-editar-cierre="${z.id}">Editar</button><button type="button" data-borrar-cierre="${z.id}">Borrar</button></span></li>`
    )
    .join('');
  const resultado = `<div class="bloque bloque--resultado"><h4>Resultado</h4>
    ${lista ? `<ul class="cierres">${lista}</ul>` : '<p class="sutil">Todavía no se cargó si cerró.</p>'}
    ${formCierre(p.id, r.tratamientos, moneda, null)}</div>`;

  const linea = r.linea
    .map((e: any) => {
      const t = e.tipo === 'fase' && r.fases[e.dato?.a] ? `Pasó a la fase "${r.fases[e.dato.a]}"` : EVENTOS[e.tipo]?.(e.dato) || e.tipo.replace(/_/g, ' ');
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
    ${citas}${resultado}
    <div class="ficha">
      <div>${origenAd}${bots}${web}
        <div class="bloque"><h4>Nota del equipo</h4><textarea data-nota="${p.id}" rows="3" placeholder="Lo que haga falta recordar de esta persona">${esc(p.nota || '')}</textarea>
          <button type="button" data-guardar-nota="${p.id}">Guardar nota</button></div>
        ${unidas ? `<div class="bloque"><h4>Perfiles unidos</h4><ul class="unidas">${unidas}</ul></div>` : ''}
      </div>
      <div class="bloque"><h4>Qué hizo</h4>${linea ? `<ol class="linea">${linea}</ol>` : '<p class="vacio">Sin actividad registrada.</p>'}</div>
    </div>`;
  (hojaCuerpo as any)._cierres = r.cierres;
  (hojaCuerpo as any)._tratamientos = r.tratamientos;
  (hojaCuerpo as any)._moneda = moneda;
}

/** Formulario de resultado: Cerró (tratamiento, monto, fecha) / No cerró (motivo) / En proceso. */
function formCierre(pid: number, tratamientos: string[], moneda: string, z: any) {
  const res = z?.resultado || 'cerro';
  const enLista = z?.tratamiento && tratamientos.includes(z.tratamiento);
  const hoy = new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
  const radio = (v: string, t: string) => `<label><input type="radio" name="resultado" value="${v}" ${res === v ? 'checked' : ''}><span>${t}</span></label>`;
  return `<form class="form-cierre" data-cierre="${pid}" data-res="${res}" data-otro="${!!(z?.tratamiento && !enLista)}" ${z ? `data-id="${z.id}"` : ''}>
    ${z ? '<p class="sutil">Editando un resultado cargado</p>' : `<p class="sutil">${tratamientos.length ? 'Cargá el resultado (se pueden cargar varios tratamientos)' : ''}</p>`}
    <div class="seg seg--mini seg--resultado" role="radiogroup" aria-label="Resultado">${radio('cerro', 'Cerró')}${radio('no_cerro', 'No cerró')}${radio('en_proceso', 'En proceso')}</div>
    <div class="form-cierre__campos">
      <label class="solo-cerro solo-proceso">Tratamiento
        <select name="tratamiento"><option value="">Elegir…</option>${tratamientos.map((t) => `<option ${z?.tratamiento === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        <option value="__otro" ${z?.tratamiento && !enLista ? 'selected' : ''}>Otro (escribir)</option></select></label>
      <label class="solo-otro">Cuál<input name="otro" maxlength="120" value="${esc(z?.tratamiento && !enLista ? z.tratamiento : '')}" placeholder="Nombre del tratamiento"></label>
      <label class="solo-cerro solo-proceso">Monto (${esc(moneda)})<input name="monto" type="number" min="0" step="any" inputmode="decimal" value="${z?.monto ?? ''}" placeholder="0"></label>
      <label>Fecha<input name="fecha" type="date" value="${esc(z?.fecha || hoy)}"></label>
      <label class="solo-no">Motivo<select name="motivo"><option value="">Elegir…</option>${Object.entries(MOTIVOS)
        .map(([k, v]) => `<option value="${k}" ${z?.motivo === k ? 'selected' : ''}>${esc(v)}</option>`)
        .join('')}</select></label>
      <label class="form-cierre__nota">Nota<input name="nota" maxlength="500" value="${esc(z?.nota || '')}" placeholder="Opcional"></label>
    </div>
    <div class="form-cierre__acciones"><button type="submit" class="primario">${z ? 'Guardar cambios' : 'Guardar resultado'}</button>${z ? '<button type="button" data-cancelar-cierre>Cancelar</button>' : ''}</div>
  </form>`;
}

async function abrirSugerencias() {
  abrirHoja();
  const r = await api('sugerencias', { cliente: estado.cliente }).catch(() => null);
  if (!r) {
    hojaCuerpo.innerHTML = '<p class="error">No se pudieron leer los duplicados.</p>';
    return;
  }
  hojaCuerpo.innerHTML = `<header class="ficha__head"><div><h2>Posibles duplicados</h2><p class="sutil">Perfiles de Instagram y WhatsApp con nombres parecidos. Unirlos junta todo en una sola persona; se puede deshacer.</p></div></header>
    ${r.sugerencias.length ? `<ul class="sugerencias sugerencias--lista">${r.sugerencias
      .map(
        (s: any) => `<li><div><b>${esc(s.a_nombre || 'Sin nombre')}</b> <small>${canalesDe(s.a_ids)}</small> ↔ <b>${esc(s.b_nombre || 'Sin nombre')}</b>${s.b_usuario ? ` <small>@${esc(s.b_usuario)}</small>` : ''}
          <p class="sutil">${esc(s.razon || '')} · parecido ${num(s.puntaje * 100)} %${estado.cliente === 'all' ? ` · ${esc(nombreCliente(s.cliente))}` : ''}</p></div>
          <span><button type="button" data-unir="${s.a},${s.b}">Unir</button><button type="button" data-rechazar="${s.id}">No es</button></span></li>`
      )
      .join('')}</ul>` : '<p class="vacio">No hay duplicados pendientes.</p>'}`;
}

function abrirTratamientos() {
  const c = clienteActual();
  if (!c) return;
  abrirHoja();
  const mA = monedaAds(c.slug);
  const mV = monedaVentas(c.slug);
  const cot = c.config.cambio?.por_usd?.[mV] ? c.config.cambio.por_usd[mV] / (c.config.cambio.por_usd[mA] || 1) : null;
  const cambio =
    mA !== mV
      ? `<h4 class="sub">Tipo de cambio para el ROAS</h4>
    <label class="cambio">1 ${esc(mA)} = <input name="cambio_manual" type="number" min="0" step="any" inputmode="decimal" value="${c.config.cambio_manual ?? ''}" placeholder="${cot ? num(cot, 0) : 'automático'}"> ${esc(mV)}</label>
    <p class="sutil">Vacío = la cotización oficial del día${cot ? ` (${num(cot, 0)} el ${c.config.cambio.fecha.slice(8, 10)}/${c.config.cambio.fecha.slice(5, 7)})` : ''}. Poné un valor si la tarjeta paga otro dólar.</p>`
      : '';
  hojaCuerpo.innerHTML = `<header class="ficha__head"><div><p class="sutil">${esc(c.nombre)}</p><h2>Tratamientos y moneda</h2>
    <p class="sutil">La lista que aparece al cargar un cierre en el CRM. Uno por renglón. "Otro" deja escribir uno que no esté.</p></div></header>
    <form class="bloque form-tratamientos" data-form-tratamientos="${c.slug}"><textarea name="lista" rows="14">${esc((c.config.tratamientos || []).join('\n'))}</textarea>
    ${cambio}
    <button type="submit" class="primario">Guardar</button></form>`;
}

/* --- Panel lateral: ficha de un creativo ------------------------------------------------- */

let fichaAbierta = '';
async function abrirFicha(tipo: string, id: string) {
  if (!['publicacion', 'anuncio', 'creativo'].includes(tipo) || !id) return;
  const clave = `${tipo}:${id}`;
  fichaAbierta = clave;
  abrirHoja(clave);
  let r: any;
  try {
    r = await leer('ficha', { tipo, id });
  } catch (e: any) {
    if (e?.message !== 'clave' && fichaAbierta === clave)
      hojaCuerpo.innerHTML = `<p class="error">No se pudo abrir la ficha (${esc(e?.message)}). <button type="button" data-ficha="${esc(clave)}">Reintentar</button></p>`;
    return;
  }
  if (fichaAbierta !== clave) return;
  if (r.error) {
    hojaCuerpo.innerHTML = `<p class="error">${esc(r.error)}</p>`;
    return;
  }
  hojaCuerpo.innerHTML = htmlFicha(r);
}

function htmlFicha(r: any) {
  const p = r.publicaciones.find((x: any) => x.plataforma === 'instagram') || r.publicaciones[0];
  const a0 = r.anuncios[0];
  const mA = r.anuncios.find((a: any) => a.moneda)?.moneda || monedaAds(r.cliente);
  const mV = r.embudo.moneda_ventas || monedaVentas(r.cliente);
  const med = r.comparacion?.mediana || {};
  const titulo = r.creativo?.titulo || (p ? (p.texto || '').split('\n')[0].slice(0, 90) : a0?.nombre) || 'Creativo';
  const tags = [
    r.tipo === 'creativo' ? 'Creativo' : r.tipo === 'anuncio' ? 'Anuncio' : 'Publicación',
    p ? tipoPub(p) : null,
    p?.fecha ? fecha(p.fecha, { day: 'numeric', month: 'short', year: 'numeric' }) : null,
  ].filter(Boolean);
  const links = [
    p?.link ? `<a class="boton" href="${esc(p.link)}" target="_blank" rel="noopener">Ver en Instagram</a>` : '',
    r.creativo?.url ? `<a class="boton" href="${esc(r.creativo.url)}" target="_blank" rel="noopener">Notion</a>` : '',
    a0?.permalink && !p ? `<a class="boton" href="${esc(a0.permalink)}" target="_blank" rel="noopener">Ver el anuncio</a>` : '',
  ].join('');

  // KPIs de la publicación contra la mediana de la cuenta.
  const kp = p
    ? `<div class="kpis kpis--ficha">
      ${tarjeta('Vistas', num(p.vistas), vsMediana(p.vistas, med.vistas), undefined, `${num(p.vistas_7d)} a 7 días ${vsMediana(p.vistas_7d, med.vistas_7d)}`)}
      ${tarjeta('Se van en 3 s', pct100(p.skip_rate, 0), vsMediana(p.skip_rate, med.skip_rate, true), undefined, 'De cada 100 vistas, cuántas se van antes de los 3 s')}
      ${tarjeta('% del video visto', pct100(p.ret_pct, 0), vsMediana(p.ret_pct, med.ret_pct), undefined, `${segundos(p.ret_ms != null ? p.ret_ms / 1000 : null)} de ${segundos(p.duracion_s)} en promedio`)}
      ${tarjeta('Interacción', pct100(p.tasa_interaccion, 1), vsMediana(p.tasa_interaccion, med.tasa_interaccion), undefined, `${num(p.guardados)} guardados · ${num(p.compartidos)} compartidos · ${num(p.comentarios)} comentarios`)}
    </div>
    <dl class="datos datos--ficha">
      ${[
        ['Alcance', num(p.alcance), vsMediana(p.alcance, med.alcance)],
        ['Likes', num(p.likes), vsMediana(p.likes, med.likes)],
        ['Guardados', num(p.guardados), vsMediana(p.guardados, med.guardados)],
        ['Compartidos', num(p.compartidos), vsMediana(p.compartidos, med.compartidos)],
        ['Seguidores ganados', num(p.follows), vsMediana(p.follows, med.follows)],
        ['Visitas al perfil', num(p.visitas_perfil), ''],
        ['Comentarios al bot', num(p.comentarios_bot), ''],
        ['Duración', segundos(p.duracion_s), ''],
      ]
        .map(([t, v, d]) => `<div><dt>${t}</dt><dd>${v} ${d}</dd></div>`)
        .join('')}
    </dl>
    <p class="sutil">Comparado con la mediana de ${num(r.comparacion?.base)} publicaciones del mismo tipo de los 90 días anteriores de la cuenta.</p>`
    : '';

  // Embudo completo, de la impresión al cierre.
  const e = r.embudo;
  const pasos = [
    e.impresiones ? { nombre: 'Impresiones (anuncios)', n: e.impresiones } : null,
    e.plays3s ? { nombre: 'Vieron 3 s', n: e.plays3s } : null,
    e.p25 ? { nombre: 'Vieron 25 %', n: e.p25 } : null,
    e.p50 ? { nombre: 'Vieron 50 %', n: e.p50 } : null,
    e.p75 ? { nombre: 'Vieron 75 %', n: e.p75 } : null,
    e.p100 ? { nombre: 'Vieron 100 %', n: e.p100 } : null,
    e.clics ? { nombre: 'Clics', n: e.clics } : null,
  ].filter(Boolean) as { nombre: string; n: number }[];
  const pasosCrm = [
    { nombre: e.web ? 'Llegaron (bot y web)' : 'Llegaron al bot', n: e.personas },
    { nombre: 'Calificaron', n: e.calificados },
    { nombre: 'Agendaron', n: e.agendados },
    { nombre: 'Vinieron', n: e.asistieron },
    { nombre: 'Cerraron', n: e.cierres },
  ];
  const plataEmbudo = `<dl class="datos">
    <div><dt>Gasto en anuncios</dt><dd>${plata(e.gasto || null, mA)}</dd></div>
    <div><dt>Ingresos de los que llegaron</dt><dd>${plata(e.ingresos || null, mV)}</dd></div>
    <div><dt>Costo por cierre</dt><dd>${plata(e.costo_cierre, mA)}</dd></div>
    <div><dt>ROAS</dt><dd>${e.roas != null ? `${num(e.roas, 1)}×` : '—'}</dd></div>
  </dl>${e.cambio ? `<p class="sutil">ROAS con ${esc(textoCambio(e.cambio))}.</p>` : e.moneda_ads && e.moneda_ventas && e.moneda_ads !== e.moneda_ventas ? `<p class="sutil">Falta el tipo de cambio ${esc(e.moneda_ads)} → ${esc(e.moneda_ventas)}: no se calcula el retorno.</p>` : ''}`;

  // Retención: curva del anuncio (segundo a segundo) o, si no hay, lo que da Instagram del orgánico.
  const cu = r.curva;
  let retencion = '';
  if (cu?.puntos?.length) {
    retencion = curvaRetencion(cu.puntos, cu.tramos, { duracion: cu.duracion_s, medio: cu.tiempo_medio_s, nombre: 'Siguen mirando (anuncio)' });
  } else if (cu && cu.plays3s && cu.duracion_s) {
    const d = cu.duracion_s;
    const base = cu.plays3s;
    retencion = curvaRetencion(
      [100, cu.p25 / base * 100, cu.p50 / base * 100, cu.p75 / base * 100, cu.p95 / base * 100, cu.p100 / base * 100],
      [3, d * 0.25, d * 0.5, d * 0.75, d * 0.95, d],
      { duracion: d, medio: cu.tiempo_medio_s, nombre: 'Siguen mirando (desde los 3 s, por cuartos del video)' }
    );
  }
  const organico = p && (p.skip_rate != null || p.ret_pct != null)
    ? `<div class="retencion-organica">
        <div>${anillo(100 - (p.skip_rate ?? 0), 100, 'pasan los primeros 3 s')}</div>
        <div>${anillo(p.ret_pct ?? 0, 100, 'del video se ve en promedio')}</div>
        <p class="sutil">Instagram no da la curva segundo a segundo del orgánico: da cuántos se van en los primeros 3 s y el tiempo medio visto. ${
          cu?.puntos?.length ? 'La curva de arriba es la del mismo video como anuncio.' : 'Si el video corre como anuncio, acá aparece su curva completa.'
        }</p>
      </div>`
    : '';

  // Crecimiento de vistas contra la mediana de la cuenta.
  const serie = (r.serie || []).filter((x: any) => x.id === p?.id);
  const crecimiento = p
    ? lineas(
        [
          { nombre: 'Esta publicación', puntos: serie.map((x: any) => ({ x: (x.edad_h || 0) / 24, y: x.vistas })) },
          {
            nombre: 'Mediana de la cuenta',
            puntos: [
              { x: 1, y: med.vistas_1d },
              { x: 3, y: med.vistas_3d },
              { x: 7, y: med.vistas_7d },
              { x: 30, y: med.vistas_30d },
            ].filter((q) => q.y != null && q.x <= Math.max(7, ...serie.map((s: any) => (s.edad_h || 0) / 24))),
          },
        ],
        { x: (v) => `día ${num(v, v < 3 ? 1 : 0)}`, vacio: 'Se arma con las mediciones de cada día (empezó el 07/12/2026).' }
      )
    : '';

  const ads = r.anuncios.length
    ? `<div class="tabla"><table><thead><tr><th>Anuncio</th><th class="n">Gasto</th><th class="n">CPR</th><th class="n">Hook</th><th class="n">Hold</th><th class="n">CTR</th><th class="n">CPM</th>
        <th class="n">Conv.</th><th class="n" title="Personas que entraron a la web desde el anuncio">Web</th><th class="n">Agend.</th><th>Calidad</th></tr></thead><tbody>${r.anuncios
        .map(
          (a: any) => `<tr data-ficha="anuncio:${esc(a.ad_id)}"><td class="texto">${esc(a.nombre || a.ad_id)}${a.estado ? ` <span class="tag">${esc(String(a.estado).toLowerCase())}</span>` : ''}
            <small class="sutil">${a.desde ? `${diaCorto(a.desde)} – ${diaCorto(a.hasta)}` : ''}</small></td>
          <td class="n">${plata(a.gasto, a.moneda || mA)}</td><td class="n">${plata(a.cpr, a.moneda || mA)}</td><td class="n">${pct(a.hook)}</td><td class="n">${pct(a.hold)}</td>
          <td class="n">${pct(a.ctr, 2)}</td><td class="n">${plata(a.cpm, a.moneda || mA)}</td><td class="n">${num(a.conversaciones)}</td><td class="n">${num(a.web)}</td><td class="n">${num(a.agendados)}</td>
          <td>${rank(a.rank_calidad)}</td></tr>`
        )
        .join('')}</tbody></table></div>`
    : '<p class="vacio">Este creativo no corrió como anuncio (o Meta todavía no lo informó).</p>';
  const dias = r.ads_dias.length > 1
    ? barrasYLinea(r.ads_dias.map((d: any) => ({ etiqueta: diaCorto(d.fecha), barra: Math.round(d.gasto || 0), linea: d.resultados || 0 })), { barra: `Gasto (${mA})`, linea: 'Resultados' })
    : '';
  const palabras = r.palabras.length
    ? `<div class="tabla"><table><thead><tr><th>Palabra</th><th class="n">Personas</th><th class="n">Calificados</th><th class="n">Agendaron</th></tr></thead><tbody>${r.palabras
        .map((w: any) => `<tr><td><b>${esc(w.palabra || '—')}</b></td><td class="n">${num(w.personas)}</td><td class="n">${num(w.calificados)}</td><td class="n">${num(w.agendados)}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '';
  const personas = r.personas.length
    ? `<ul class="personas-ficha">${r.personas
        .map(
          (x: any) => `<li data-persona="${x.id}"><b>${esc(x.nombre || 'Sin nombre')}</b>${x.anuncio_origen === 'web' ? ' <span class="tag">Web</span>' : ''} <span class="estado estado--${x.estado}">${esc(ESTADOS[x.estado] || x.estado)}</span>
          ${x.tratamientos ? `<span class="sutil">${esc(x.tratamientos)}${x.monto ? ` · ${plata(x.monto, mV)}` : ''}</span>` : ''}</li>`
        )
        .join('')}</ul>`
    : '<p class="vacio">Todavía nadie llegó al bot ni a la web por este creativo.</p>';
  const otrasPubs = r.publicaciones.length > 1
    ? `<ul class="personas-ficha">${r.publicaciones
        .map((x: any) => `<li data-ficha="publicacion:${esc(x.id)}"><b>${fecha(x.fecha, { day: 'numeric', month: 'short' })}</b> ${esc((x.texto || '').slice(0, 60))} <span class="sutil">${num(x.vistas)} vistas · ${pct100(x.skip_rate, 0)} se van en 3 s</span></li>`)
        .join('')}</ul>`
    : '';
  const trials = r.trials.length
    ? barrasH(r.trials.map((t: any) => ({ nombre: (t.ganadora ? '★ ' : '') + (t.titulo || '').replace(/·.*$/, '').trim(), n: t.vistas || 0 })))
    : '';

  return `
    <header class="ficha__head">
      <div><p class="sutil">${esc(nombreCliente(r.cliente))} · ${tags.map((t) => esc(t)).join(' · ')}</p><h2>${esc(titulo)}</h2>
        ${p?.texto && r.creativo ? `<p class="sutil">${esc(p.texto.slice(0, 160))}</p>` : ''}</div>
    </header>
    <div class="acciones">${links}</div>
    ${kp}
    <section class="bloque"><h4>Dónde se va la gente</h4>${retencion || (organico ? '' : '<p class="vacio">Todavía no hay datos de retención para este video.</p>')}${organico}</section>
    <section class="bloque"><h4>De la vista al cierre</h4><div class="grid grid--2 grid--ficha"><div>${pasos.length ? embudo(pasos) : '<p class="vacio">No corrió como anuncio.</p>'}</div><div>${embudo(pasosCrm.filter((x, i) => i === 0 || x.n || pasosCrm[0].n))}</div></div>${plataEmbudo}</section>
    ${p ? `<section class="bloque"><h4>Crecimiento de vistas</h4>${crecimiento}</section>` : ''}
    <section class="bloque"><h4>Anuncios que lo usan</h4>${ads}${dias ? `<h4 class="sub">Gasto y resultados por día</h4>${dias}` : ''}</section>
    ${otrasPubs ? `<section class="bloque"><h4>Publicaciones de este creativo</h4>${otrasPubs}</section>` : ''}
    <div class="grid grid--2 grid--ficha">
      <section class="bloque"><h4>Quiénes llegaron por este creativo</h4>${personas}</section>
      <section class="bloque">${palabras ? `<h4>Palabras comentadas</h4>${palabras}` : ''}${trials ? `<h4 class="sub">Trials</h4>${trials}` : ''}${!palabras && !trials ? '<p class="vacio">Sin comentarios al bot ni trials.</p>' : ''}</section>
    </div>`;
}

/* --- Eventos -------------------------------------------------------------------------- */

root.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  const fichaEl = t.closest<HTMLElement>('[data-ficha]');
  if (fichaEl && !t.closest('a[href^="http"]')) {
    e.preventDefault();
    const [tipo, ...id] = fichaEl.dataset.ficha!.split(':');
    return abrirFicha(tipo, id.join(':'));
  }
  const irCrm = t.closest<HTMLElement>('[data-ir-crm]');
  if (irCrm) {
    e.preventDefault();
    estado.tab = 'crm';
    estado.crm = { ...CRM_VACIO, asistencia: irCrm.dataset.irCrm || '' };
    return render();
  }
  const b = t.closest<HTMLElement>('button, [data-persona], [data-ir]');
  if (!b || b.closest('.tt__barra, .tt__pie, thead')) return;
  if (b.dataset.cliente) {
    estado.cliente = b.dataset.cliente;
    estado.semana = '';
    estado.crm = { ...CRM_VACIO };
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
  if (b.matches('[data-reintentar]')) {
    olvidar();
    return render();
  }
  if (b.dataset.corte) {
    estado.corte = b.dataset.corte as any;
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
    estado.crm.offset = 0;
    return render();
  }
  if (b.dataset.crmPag) {
    estado.crm.offset = Math.max(0, estado.crm.offset + Number(b.dataset.crmPag) * 100);
    return render();
  }
  if (b.matches('[data-sugerencias]')) return abrirSugerencias();
  if (b.matches('[data-tratamientos]')) return abrirTratamientos();
  if (b.matches('[data-salir]')) {
    try {
      localStorage.removeItem(KEY);
    } catch {}
    key = '';
    olvidar();
    return mostrarLogin();
  }
  if (b.matches('[data-cerrar]')) return hoja.close();
  if (b.dataset.unir) {
    const [a, c] = b.dataset.unir.split(',').map(Number);
    const ok = await accion(() => api('unir', {}, { a, b: c }), b);
    if (!ok) return;
    olvidar();
    return hojaCuerpo.querySelector('.sugerencias--lista') ? abrirSugerencias() : abrirPersona(a);
  }
  if (b.dataset.rechazar) {
    const ok = await accion(() => api('rechazar', {}, { id: Number(b.dataset.rechazar) }), b);
    if (ok) b.closest('li')?.remove();
    return;
  }
  if (b.dataset.separar) {
    const r = await accion(() => api('separar', {}, { id: Number(b.dataset.separar) }), b);
    if (!r) return;
    olvidar();
    return abrirPersona(r.principal || Number(b.dataset.separar));
  }
  if (b.dataset.guardarNota) {
    const id = Number(b.dataset.guardarNota);
    const nota = hojaCuerpo.querySelector<HTMLTextAreaElement>(`[data-nota="${id}"]`)!.value;
    const ok = await accion(() => api('estado', {}, { id, nota }), b);
    if (!ok) return;
    olvidar();
    b.textContent = 'Guardada';
    setTimeout(() => (b.textContent = 'Guardar nota'), 1500);
    return;
  }
  if (b.dataset.asistencia !== undefined && b.dataset.cita) {
    const valor = b.dataset.asistencia || null;
    const r = await accion(() => api('asistencia', {}, { cita_id: b.dataset.cita, cliente: b.dataset.citaCliente, valor }), b);
    if (!r) return;
    olvidar();
    // El texto lo arma el bot (qué hizo: le escribe, le escribió o dejó una nota). Si no se le pudo avisar, en rojo.
    if (r.texto && r.aviso) aviso(r.texto);
    else if (r.texto) aviso(`Quedó marcado en el panel. ${r.texto}`, 'mal');
    else aviso(valor ? `Marcado: ${ASIS[valor].toLowerCase()}.` : 'Asistencia sin marcar.');
    return abrirPersona(personaAbierta);
  }
  if (b.dataset.editarCierre) {
    const z = ((hojaCuerpo as any)._cierres || []).find((x: any) => String(x.id) === b.dataset.editarCierre);
    const form = hojaCuerpo.querySelector<HTMLFormElement>('.form-cierre');
    if (z && form) {
      form.outerHTML = formCierre(personaAbierta, (hojaCuerpo as any)._tratamientos || [], (hojaCuerpo as any)._moneda, z);
      hojaCuerpo.querySelector('.form-cierre')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    return;
  }
  if (b.matches('[data-cancelar-cierre]')) return abrirPersona(personaAbierta);
  if (b.dataset.borrarCierre) {
    if (!confirm('¿Borrar este resultado?')) return;
    const ok = await accion(() => api('cierre', {}, { persona_id: personaAbierta, id: Number(b.dataset.borrarCierre), borrar: true }), b);
    if (!ok) return;
    olvidar();
    return abrirPersona(personaAbierta);
  }
  if (b.dataset.persona && !t.closest('a')) return abrirPersona(Number(b.dataset.persona));
});

root.addEventListener('change', async (e) => {
  const t = e.target as HTMLSelectElement;
  if (t.dataset.crm) {
    (estado.crm as any)[t.dataset.crm] = t.value;
    estado.crm.offset = 0;
    return render();
  }
  if (t.matches('[data-pubs-desde]')) {
    estado.pubs = t.value as any;
    escribirHash();
    return render(true);
  }
  if (t.matches('[data-pubs-tipo]')) {
    tipoPubs = t.value;
    return render(true);
  }
  if (t.dataset.estado) {
    const ok = await accion(() => api('estado', {}, { id: Number(t.dataset.estado), estado: t.value || null }));
    if (!ok) return;
    olvidar();
    return abrirPersona(Number(t.dataset.estado));
  }
  if (t.dataset.enlazar) {
    const ok = await accion(() => api('creativo', {}, { cliente: t.dataset.enlazarCliente, clave: t.dataset.enlazar, creativo_id: t.value || null }));
    if (!ok) return;
    olvidar();
    return render();
  }
  // Formulario de resultado: mostrar los campos de cada opción.
  const form = t.closest<HTMLFormElement>('.form-cierre');
  if (form) {
    if (t.name === 'resultado') form.dataset.res = t.value;
    form.dataset.otro = String((form.elements.namedItem('tratamiento') as HTMLSelectElement).value === '__otro');
  }
});

root.addEventListener('submit', async (e) => {
  const form = e.target as HTMLFormElement;
  if (form.matches('.form-cierre')) {
    e.preventDefault();
    const fd = new FormData(form);
    const tratamiento = fd.get('tratamiento') === '__otro' ? String(fd.get('otro') || '').trim() : String(fd.get('tratamiento') || '');
    const resultado = String(fd.get('resultado'));
    if (resultado === 'cerro' && !tratamiento) return aviso('Elegí el tratamiento que cerró.', 'mal');
    const body = {
      persona_id: Number(form.dataset.cierre),
      id: form.dataset.id ? Number(form.dataset.id) : undefined,
      resultado,
      tratamiento: resultado === 'no_cerro' ? null : tratamiento || null,
      monto: resultado === 'no_cerro' ? null : fd.get('monto') || null,
      fecha: fd.get('fecha') || null,
      motivo: resultado === 'no_cerro' ? fd.get('motivo') || null : null,
      nota: fd.get('nota') || null,
    };
    const ok = await accion(() => api('cierre', {}, body), form.querySelector('button[type=submit]'));
    if (!ok) return;
    olvidar();
    aviso(resultado === 'cerro' ? `Cierre guardado: ${tratamiento}.` : 'Resultado guardado.');
    return abrirPersona(Number(form.dataset.cierre));
  }
  if (form.dataset.formTratamientos) {
    e.preventDefault();
    const fd = new FormData(form);
    const lista = String(fd.get('lista') || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const c = clientes.find((x) => x.slug === form.dataset.formTratamientos);
    // Sin el campo (cliente que vende en la moneda de los anuncios) se deja el que había.
    const cambio_manual = fd.has('cambio_manual') ? String(fd.get('cambio_manual') || '') : c?.config.cambio_manual ?? '';
    const r = await accion(() => api('tratamientos', {}, { cliente: form.dataset.formTratamientos, lista, cambio_manual }), form.querySelector('button[type=submit]'));
    if (!r) return;
    if (c) Object.assign(c.config, { tratamientos: r.lista, cambio_manual: r.cambio_manual });
    olvidar();
    aviso('Guardado.');
    hoja.close();
  }
});

// Buscador de personas: busca en el CRM del cliente actual (o de toda la agencia).
let espera: ReturnType<typeof setTimeout>;
$<HTMLInputElement>('[data-buscar]').addEventListener('input', (e) => {
  clearTimeout(espera);
  espera = setTimeout(() => {
    estado.crm.q = (e.target as HTMLInputElement).value.trim();
    estado.crm.offset = 0;
    estado.tab = 'crm';
    render();
  }, 300);
});

// Al cerrar el panel se refresca la vista (pudo cambiar un estado, una asistencia o un cierre).
hoja.addEventListener('close', () => {
  hoja.dataset.abierta = '';
  fichaAbierta = '';
  personaAbierta = 0;
  escribirHash();
  if (estado.tab === 'crm' || estado.tab === 'resumen') render(true);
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
    const [r, yo] = await Promise.all([api('clientes'), api('yo')]);
    clientes = r.clientes;
    ESTADOS = r.estados;
    acceso = yo;
  } catch {
    login.querySelector('[data-login-error]')!.textContent = key ? 'Clave incorrecta.' : '';
    return;
  }
  login.hidden = true;
  $('[data-app]').hidden = false;
  root.classList.toggle('ag--cliente', !!acceso.cliente);
  leerHash();
  render();
}

activarTooltips(root);
iniciar();
