/**
 * Tabla reutilizable del super panel: orden por cualquier columna, filtros de rango por métrica
 * ("comentarios ≥ 20", "skip rate ≤ 40 %"), búsqueda, columnas a elegir, paginado y CSV.
 *
 * Los datos los da `cargar` (pedido → filas): del servidor (paginado en SQL) o locales con `local()`.
 * El pedido de cada tabla (orden, filtros, búsqueda) se recuerda mientras la página esté abierta,
 * y las columnas elegidas quedan guardadas en este navegador.
 */
import { esc, num } from './graficos';

export type Col = {
  k: string;
  t: string;
  /** Numérica: alineada a la derecha, filtrable por rango y ordenable de mayor a menor primero. */
  n?: boolean;
  dec?: number;
  /** Multiplica el valor para mostrarlo y filtrarlo (0.25 → 25 %). */
  escala?: number;
  sufijo?: string;
  fmt?: (v: any, fila: any) => string;
  tip?: string;
  /** Oculta por defecto (se puede mostrar desde "Columnas"). */
  oculta?: boolean;
  /** No se puede ordenar (en tablas del servidor, columnas que el SQL no ordena). */
  fija?: boolean;
  csv?: (fila: any) => unknown;
};
export type Pedido = { orden: string; filtros: Record<string, string>; q: string; offset: number; limite: number };
export type Resultado = { filas: any[]; total: number; resumen?: string };

type Config = {
  id: string;
  columnas: Col[];
  cargar: (p: Pedido) => Promise<Resultado>;
  abrir?: (fila: any) => void;
  orden?: string;
  limite?: number;
  buscar?: string | false;
  barra?: string;
  vacio?: string;
  nombreCsv?: string;
};

const pedidos = new Map<string, Pedido>();
const COLS = (id: string) => `g_tabla_${id}`;

/** Columnas elegidas: las guardadas; una columna nueva (que no estaba al guardar) usa su valor por defecto. */
function columnasVisibles(id: string, cols: Col[]) {
  try {
    const g = JSON.parse(localStorage.getItem(COLS(id)) || 'null');
    if (g && Array.isArray(g.vis) && Array.isArray(g.todas))
      return new Set(cols.filter((c) => (g.todas.includes(c.k) ? g.vis.includes(c.k) : !c.oculta)).map((c) => c.k));
  } catch {}
  return new Set(cols.filter((c) => !c.oculta).map((c) => c.k));
}

export function valorCelda(c: Col, f: any) {
  const v = f[c.k];
  if (c.fmt) return c.fmt(v, f);
  if (c.n) return v == null || v === '' ? '—' : `${num(Number(v) * (c.escala || 1), c.dec ?? 0)}${c.sufijo || ''}`;
  return esc(v ?? '—');
}

/** Monta (o vuelve a montar) una tabla en `cont`. Devuelve una función para recargarla. */
export function tabla(cont: HTMLElement, cfg: Config) {
  const p: Pedido = pedidos.get(cfg.id) || { orden: cfg.orden || '', filtros: {}, q: '', offset: 0, limite: cfg.limite || 50 };
  pedidos.set(cfg.id, p);
  let visibles = columnasVisibles(cfg.id, cfg.columnas);
  let ultimo: Resultado = { filas: [], total: 0 };
  let pedidoN = 0;
  const filtrables = cfg.columnas.filter((c) => c.n);
  const nFiltros = () => Object.values(p.filtros).filter((v) => v !== '').length;

  cont.classList.add('tt');
  cont.innerHTML = `
    <div class="tt__barra">
      ${cfg.buscar === false ? '' : `<input type="search" class="tt__q" placeholder="${esc(cfg.buscar || 'Buscar')}" value="${esc(p.q)}" aria-label="Buscar">`}
      ${filtrables.length ? `<details class="tt__menu tt__filtros"><summary>Filtros <span data-tt-nf></span></summary>
        <form class="tt__panel"><div class="tt__rangos">${filtrables
          .map((c) => {
            const u = c.sufijo?.trim() ? ` (${esc(c.sufijo.trim())})` : '';
            return `<label><span>${esc(c.t)}${u}</span><input type="number" step="any" name="min_${c.k}" placeholder="mín" value="${esc(p.filtros['min_' + c.k] ?? '')}">
              <input type="number" step="any" name="max_${c.k}" placeholder="máx" value="${esc(p.filtros['max_' + c.k] ?? '')}"></label>`;
          })
          .join('')}</div>
          <div class="tt__acciones"><button type="submit" class="tt__primario">Aplicar</button><button type="button" data-tt-limpiar>Limpiar</button></div>
        </form></details>` : ''}
      <details class="tt__menu"><summary>Columnas</summary><div class="tt__panel tt__cols">${cfg.columnas
        .map((c) => `<label><input type="checkbox" value="${c.k}" ${visibles.has(c.k) ? 'checked' : ''}> ${esc(c.t)}</label>`)
        .join('')}</div></details>
      <button type="button" class="tt__csv" data-tt-csv>CSV</button>
      ${cfg.barra || ''}
      <span class="tt__info" data-tt-info></span>
    </div>
    <div class="tt__chips" data-tt-chips></div>
    <div class="tabla tt__tabla" data-tt-tabla><div class="cargando">Cargando…</div></div>
    <div class="tt__pie" data-tt-pie></div>`;
  const $ = <T extends HTMLElement>(s: string) => cont.querySelector<T>(s)!;

  function chips() {
    const activos = Object.entries(p.filtros).filter(([, v]) => v !== '');
    $('[data-tt-chips]').innerHTML = activos
      .map(([k, v]) => {
        const [lado, ...resto] = k.split('_');
        const c = cfg.columnas.find((x) => x.k === resto.join('_'));
        return `<button type="button" class="tt__chip" data-tt-quitar="${esc(k)}">${esc(c?.t || k)} ${lado === 'min' ? '≥' : '≤'} ${esc(v)}${esc(c?.sufijo?.trim() || '')} ✕</button>`;
      })
      .join('');
    const nf = cont.querySelector('[data-tt-nf]');
    if (nf) nf.textContent = activos.length ? String(activos.length) : '';
  }

  function pintar() {
    const cols = cfg.columnas.filter((c) => visibles.has(c.k));
    const [campo, dir] = p.orden.split(':');
    const r = ultimo;
    $('[data-tt-tabla]').innerHTML = r.filas.length
      ? `<table><thead><tr>${cols
          .map((c) => {
            const ord = campo === c.k ? (dir === 'asc' ? 'ascending' : 'descending') : 'none';
            return `<th class="${c.n ? 'n' : ''}" aria-sort="${ord}">${
              c.fija ? esc(c.t) : `<button type="button" class="tt__orden" data-tt-orden="${c.k}" ${c.tip ? `data-tip="${esc(c.tip)}"` : ''}>${esc(c.t)}<i aria-hidden="true">${ord === 'ascending' ? '↑' : ord === 'descending' ? '↓' : ''}</i></button>`
            }</th>`;
          })
          .join('')}</tr></thead><tbody>${r.filas
          .map((f, i) => `<tr data-tt-fila="${i}"${cfg.abrir ? ' class="tt__abrible"' : ''}>${cols.map((c) => `<td class="${c.n ? 'n' : c.k === 'texto' || c.k === 'nombre' ? 'texto' : ''}">${valorCelda(c, f)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      : `<p class="vacio">${esc(cfg.vacio || 'No hay filas con esos filtros.')}</p>`;
    const desde = r.total ? p.offset + 1 : 0;
    const hasta = Math.min(r.total, p.offset + r.filas.length);
    $('[data-tt-info]').textContent = r.total ? `${num(desde)}–${num(hasta)} de ${num(r.total)}` : '';
    $('[data-tt-pie]').innerHTML = `${r.resumen ? `<span class="tt__resumen">${r.resumen}</span>` : '<span></span>'}${
      r.total > p.limite
        ? `<span class="tt__pager"><button type="button" data-tt-pag="-1" ${p.offset ? '' : 'disabled'}>‹ Anteriores</button>
           <button type="button" data-tt-pag="1" ${hasta >= r.total ? 'disabled' : ''}>Siguientes ›</button></span>`
        : ''
    }`;
    chips();
  }

  async function cargar() {
    const n = ++pedidoN;
    $('[data-tt-tabla]').classList.add('tt--cargando');
    try {
      const r = await cfg.cargar({ ...p });
      if (n !== pedidoN) return;
      ultimo = r;
      pintar();
    } catch (e: any) {
      if (n !== pedidoN || e?.name === 'AbortError') return;
      $('[data-tt-tabla]').innerHTML = `<p class="error">No se pudo cargar la tabla. <button type="button" data-tt-reintentar>Reintentar</button></p>`;
    } finally {
      if (n === pedidoN) $('[data-tt-tabla]').classList.remove('tt--cargando');
    }
  }

  let espera: ReturnType<typeof setTimeout>;
  cont.querySelector<HTMLInputElement>('.tt__q')?.addEventListener('input', (e) => {
    clearTimeout(espera);
    espera = setTimeout(() => {
      p.q = (e.target as HTMLInputElement).value.trim();
      p.offset = 0;
      cargar();
    }, 300);
  });
  cont.querySelector<HTMLFormElement>('.tt__filtros form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    p.filtros = {};
    for (const [k, v] of fd) if (String(v).trim() !== '') p.filtros[k] = String(v).trim();
    p.offset = 0;
    (cont.querySelector('.tt__filtros') as HTMLDetailsElement).open = false;
    cargar();
  });
  cont.querySelector('.tt__cols')?.addEventListener('change', () => {
    visibles = new Set([...cont.querySelectorAll<HTMLInputElement>('.tt__cols input:checked')].map((x) => x.value));
    try {
      localStorage.setItem(COLS(cfg.id), JSON.stringify({ vis: [...visibles], todas: cfg.columnas.map((c) => c.k) }));
    } catch {}
    pintar();
  });
  cont.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const b = t.closest<HTMLElement>('button');
    if (b?.dataset.ttOrden) {
      const k = b.dataset.ttOrden;
      const col = cfg.columnas.find((c) => c.k === k);
      const [campo, dir] = p.orden.split(':');
      // Primer clic: mayor a menor en números, A→Z en texto; segundo clic invierte.
      p.orden = campo === k ? `${k}:${dir === 'asc' ? 'desc' : 'asc'}` : `${k}:${col?.n ? 'desc' : 'asc'}`;
      p.offset = 0;
      return cargar();
    }
    if (b?.dataset.ttPag) {
      p.offset = Math.max(0, p.offset + Number(b.dataset.ttPag) * p.limite);
      return cargar();
    }
    if (b?.dataset.ttQuitar) {
      delete p.filtros[b.dataset.ttQuitar];
      const inp = cont.querySelector<HTMLInputElement>(`.tt__filtros [name="${b.dataset.ttQuitar}"]`);
      if (inp) inp.value = '';
      p.offset = 0;
      return cargar();
    }
    if (b?.matches('[data-tt-limpiar]')) {
      p.filtros = {};
      cont.querySelectorAll<HTMLInputElement>('.tt__filtros input').forEach((x) => (x.value = ''));
      p.offset = 0;
      return cargar();
    }
    if (b?.matches('[data-tt-reintentar]')) return cargar();
    if (b?.matches('[data-tt-csv]')) return csv();
    const fila = t.closest<HTMLElement>('[data-tt-fila]');
    if (fila && cfg.abrir && !t.closest('a, button')) cfg.abrir(ultimo.filas[Number(fila.dataset.ttFila)]);
  });

  /** CSV de todas las filas filtradas (de a 200, hasta 5000) con las columnas visibles. */
  async function csv() {
    const boton = $('[data-tt-csv]');
    boton.textContent = 'Armando…';
    try {
      const cols = cfg.columnas.filter((c) => visibles.has(c.k));
      const filas: any[] = [];
      for (let off = 0; off < 5000; off += 200) {
        const r = await cfg.cargar({ ...p, offset: off, limite: 200 });
        filas.push(...r.filas);
        if (filas.length >= r.total || !r.filas.length) break;
      }
      const celda = (v: unknown) => {
        const s = v == null ? '' : String(v);
        return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const texto = [cols.map((c) => celda(c.t)).join(','), ...filas.map((f) => cols.map((c) => celda(c.csv ? c.csv(f) : f[c.k])).join(','))].join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' }));
      a.download = `${cfg.nombreCsv || cfg.id}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } finally {
      boton.textContent = 'CSV';
    }
  }

  chips();
  cargar();
  return cargar;
}

/** Datos locales (ya traídos): búsqueda, filtros, orden y paginado en el navegador. */
export function local(filas: any[], columnas: Col[], buscarEn: string[] = ['nombre']) {
  return async (p: Pedido): Promise<Resultado> => {
    let r = filas;
    const q = p.q.toLowerCase();
    if (q) r = r.filter((f) => buscarEn.some((k) => String(f[k] ?? '').toLowerCase().includes(q)));
    for (const [k, v] of Object.entries(p.filtros)) {
      const [lado, ...resto] = k.split('_');
      const c = columnas.find((x) => x.k === resto.join('_'));
      if (!c || v === '') continue;
      const lim = Number(v) / (c.escala || 1);
      r = r.filter((f) => f[c.k] != null && (lado === 'min' ? Number(f[c.k]) >= lim : Number(f[c.k]) <= lim));
    }
    const [campo, dir] = p.orden.split(':');
    if (campo) {
      const s = dir === 'asc' ? 1 : -1;
      r = [...r].sort((a, b) => {
        const x = a[campo];
        const y = b[campo];
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es')) * s;
      });
    }
    return { filas: r.slice(p.offset, p.offset + p.limite), total: r.length };
  };
}
