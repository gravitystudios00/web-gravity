/**
 * Gráficos del super panel, en SVG a mano (sin librerías).
 *
 * Reglas (skill dataviz): marcas finas, extremos redondeados de 4px apoyados en
 * la base, líneas de 2px, grilla tenue, un solo eje, el texto en colores de
 * texto (nunca el color de la serie) y tooltip al pasar el mouse.
 * Una serie destacada va en el amarillo de Gravity; la serie de contexto en
 * gris (no compiten dos colores de marca).
 */

export const COLOR = {
  marca: '#eabe3f',
  contexto: '#74716a',
  grilla: 'rgba(255,255,255,0.07)',
  bien: '#58c98c',
  mal: '#e8705f',
};

export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const num = (n: unknown, dec = 0) =>
  n == null || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('es-AR', { maximumFractionDigits: dec, minimumFractionDigits: 0 });

/** Barra redondeada solo arriba (apoyada en la base). */
function barra(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

/** Sparkline de una tarjeta: área suave + línea de 2px + punto final. */
export function sparkline(valores: number[], color = COLOR.marca) {
  const v = valores.map((x) => Number(x) || 0);
  if (v.length < 2) return '';
  const W = 120;
  const H = 36;
  const max = Math.max(...v, 1);
  const min = Math.min(...v, 0);
  const pts = v.map((y, i) => [(i / (v.length - 1)) * W, H - 3 - ((y - min) / (max - min || 1)) * (H - 6)]);
  const linea = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${linea}L${W},${H}L0,${H}Z" fill="${color}" opacity=".12"/>
    <path d="${linea}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lx}" cy="${ly}" r="2.5" fill="${color}"/>
  </svg>`;
}

/**
 * Barras por día (serie de contexto) con una línea destacada encima, en el mismo eje.
 * dias: [{ etiqueta, barra, linea }]
 */
export function barrasYLinea(
  dias: { etiqueta: string; barra: number; linea: number }[],
  nombres: { barra: string; linea: string }
) {
  if (!dias.length) return '<p class="vacio">Sin datos en el período.</p>';
  const W = 640;
  const H = 220;
  const pad = { t: 12, r: 8, b: 26, l: 30 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(1, ...dias.map((d) => Math.max(d.barra || 0, d.linea || 0)));
  const paso = Math.max(1, Math.ceil(max / 4));
  const tope = paso * 4;
  const y = (v: number) => pad.t + ih - (v / tope) * ih;
  const bw = Math.max(3, Math.min(18, (iw / dias.length) * 0.5));
  const cx = (i: number) => pad.l + (iw / dias.length) * (i + 0.5);
  const grilla = [0, 1, 2, 3, 4]
    .map((k) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(k * paso)}" y2="${y(k * paso)}" stroke="${COLOR.grilla}"/>
      <text x="${pad.l - 6}" y="${y(k * paso) + 4}" text-anchor="end" class="eje">${k * paso}</text>`)
    .join('');
  const cada = Math.ceil(dias.length / 8);
  const etiquetas = dias
    .map((d, i) => (mostrarEtiqueta(i, dias.length, cada) ? `<text x="${cx(i)}" y="${H - 8}" text-anchor="middle" class="eje">${esc(d.etiqueta)}</text>` : ''))
    .join('');
  const barras = dias.map((d, i) => `<path d="${barra(cx(i) - bw / 2, y(d.barra || 0), bw, ih + pad.t - y(d.barra || 0))}" fill="${COLOR.contexto}" opacity=".55"/>`).join('');
  const linea = dias.map((d, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(d.linea || 0).toFixed(1)}`).join('');
  const puntos = dias.map((d, i) => (d.linea ? `<circle cx="${cx(i)}" cy="${y(d.linea)}" r="4" fill="${COLOR.marca}" stroke="var(--g-surface)" stroke-width="2"/>` : '')).join('');
  // Zonas de hover más anchas que la marca.
  const zonas = dias
    .map(
      (d, i) =>
        `<rect x="${cx(i) - iw / dias.length / 2}" y="${pad.t}" width="${iw / dias.length}" height="${ih}" fill="transparent"
          data-tip="${esc(`<b>${esc(d.etiqueta)}</b><br>${esc(nombres.barra)}: ${num(d.barra)}<br>${esc(nombres.linea)}: ${num(d.linea)}`)}"/>`
    )
    .join('');
  return `<div class="leyenda"><span><i style="background:${COLOR.contexto}"></i>${esc(nombres.barra)}</span><span><i style="background:${COLOR.marca}"></i>${esc(nombres.linea)}</span></div>
  <svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(nombres.barra)} y ${esc(nombres.linea)} por día">
    ${grilla}${barras}
    <path d="${linea}" fill="none" stroke="${COLOR.marca}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    ${puntos}${etiquetas}${zonas}
  </svg>`;
}

/** Línea simple (una serie), por ejemplo seguidores. */
export function linea(puntos: { etiqueta: string; valor: number | null }[], nombre: string) {
  const p = puntos.filter((x) => x.valor != null) as { etiqueta: string; valor: number }[];
  if (p.length < 2) return '<p class="vacio">Todavía no hay suficientes días medidos.</p>';
  const W = 640;
  const H = 180;
  const pad = { t: 12, r: 8, b: 26, l: 48 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  let min = Math.min(...p.map((x) => x.valor));
  let max = Math.max(...p.map((x) => x.valor));
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const m = (max - min) * 0.15;
  min -= m;
  max += m;
  const x = (i: number) => pad.l + (i / (p.length - 1)) * iw;
  const y = (v: number) => pad.t + ih - ((v - min) / (max - min)) * ih;
  const d = p.map((q, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(q.valor).toFixed(1)}`).join('');
  const grilla = [0, 1, 2, 3]
    .map((k) => {
      const v = min + ((max - min) * k) / 3;
      return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="${COLOR.grilla}"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="eje">${num(v)}</text>`;
    })
    .join('');
  const cada = Math.ceil(p.length / 7);
  const et = p.map((q, i) => (mostrarEtiqueta(i, p.length, cada) ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="eje">${esc(q.etiqueta)}</text>` : '')).join('');
  const zonas = p
    .map((q, i) => `<rect x="${x(i) - iw / p.length / 2}" y="${pad.t}" width="${iw / p.length}" height="${ih}" fill="transparent" data-tip="${esc(`<b>${esc(q.etiqueta)}</b><br>${esc(nombre)}: ${num(q.valor)}`)}"/>`)
    .join('');
  return `<svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(nombre)}">
    ${grilla}<path d="${d}L${x(p.length - 1)},${pad.t + ih}L${pad.l},${pad.t + ih}Z" fill="${COLOR.marca}" opacity=".08"/>
    <path d="${d}" fill="none" stroke="${COLOR.marca}" stroke-width="2" stroke-linejoin="round"/>${et}${zonas}
  </svg>`;
}

/**
 * Embudo horizontal: cada paso con su barra (del ancho relativo al primero),
 * el número, el % sobre el paso anterior y cuántos se quedaron ahí.
 */
export function embudo(pasos: { nombre: string; n: number; quedan?: number }[]) {
  if (!pasos.length || !pasos[0].n) return '<p class="vacio">Sin conversaciones en el período.</p>';
  const base = pasos[0].n;
  return `<ol class="embudo">${pasos
    .map((p, i) => {
      const ancho = Math.max(1.5, (p.n / base) * 100);
      const prev = i ? pasos[i - 1].n : 0;
      const conv = i && prev ? Math.round((p.n / prev) * 100) : null;
      return `<li data-tip="${esc(`<b>${esc(p.nombre)}</b><br>${num(p.n)} personas (${Math.round((p.n / base) * 100)} % del total)${p.quedan != null ? `<br>Se quedaron acá: ${num(p.quedan)}` : ''}`)}">
        <span class="embudo__nombre">${esc(p.nombre)}</span>
        <span class="embudo__pista"><span class="embudo__barra" style="width:${ancho}%"></span></span>
        <span class="embudo__n">${num(p.n)}</span>
        <span class="embudo__conv">${conv == null ? '' : `${conv} %`}</span>
      </li>`;
    })
    .join('')}</ol>`;
}

/**
 * Embudo semanal (GET /api/agencia/embudo): por paso, cuántos llegaron, la tasa contra el paso
 * anterior, la base (promedio de las 4 semanas anteriores), el desvío y la tasa de las 5 semanas.
 * Resalta el cuello de la semana y el paso más débil de la cadena.
 */
export function embudoSemanal(pasos: any[], marca: { cuello?: string | null; estructural?: string | null }) {
  if (!pasos.some((p) => p.n)) return '<p class="vacio">Sin gente en este embudo esa semana.</p>';
  const pc = (v: number | null) => (v == null ? '—' : `${num(v * 100, v < 0.1 ? 1 : 0)} %`);
  // Las barras de Meta se miden contra las impresiones; las propias, contra el primer paso propio.
  const topeMeta = Math.max(1, ...pasos.filter((p) => p.fuente === 'meta').map((p) => p.n || 0));
  const topePropio = pasos.find((p) => p.fuente !== 'meta' && p.n)?.n || 1;
  const filas = pasos
    .map((p) => {
      const meta = p.fuente === 'meta';
      const ancho = p.n == null ? 0 : Math.max(1.5, (p.n / (meta ? topeMeta : topePropio)) * 100);
      const pp = p.desvio == null ? null : p.desvio * 100;
      const clase = pp == null || Math.abs(pp) < 2 ? '' : pp > 0 ? 'delta--bien' : 'delta--mal';
      const serie = (p.serie_tasa || []).filter((x: number | null) => x != null);
      const nota =
        p.n == null && p.desde
          ? `Se mide desde el ${p.desde.slice(8, 10)}/${p.desde.slice(5, 7)}`
          : p.meta_parcial
            ? 'Más que lo que contó Meta: Meta manda una vez por día y todavía no mandó todos los días de la semana'
            : p.tarde && p.tasa != null && !p.comparable && !p.pocos
            ? 'Todavía no se compara: tarda un par de semanas en pasar'
            : p.pocos
              ? 'Pocos datos esta semana para comparar'
              : '';
      const tip = `<b>${esc(p.nombre)}</b><br>${p.n == null ? 'Sin dato' : `${num(p.n)}${meta ? '' : ' personas'}`}${
        p.tasa != null ? `<br>${pc(p.tasa)} de los del paso anterior` : ''
      }${p.base != null ? `<br>Promedio de las 4 semanas anteriores: ${pc(p.base)}` : ''}${
        p.perdidos_de_mas > 0 ? `<br>Se perdieron ${num(p.perdidos_de_mas)} de más contra lo normal` : ''
      }${nota ? `<br><i>${esc(nota)}</i>` : ''}`;
      return `<li class="es${p.id === marca.cuello ? ' es--cuello' : ''}${p.id === marca.estructural ? ' es--debil' : ''}${p.n == null ? ' es--vacio' : ''}" data-tip="${esc(tip)}">
        <span class="es__nombre">${esc(p.nombre)}${meta ? '<span class="tag tag--ad">Meta</span>' : ''}${p.id === marca.cuello ? '<span class="tag tag--aviso">Cuello</span>' : ''}</span>
        <span class="embudo__pista"><span class="embudo__barra${meta ? ' embudo__barra--meta' : ''}" style="width:${ancho}%"></span></span>
        <span class="es__n">${p.n == null ? '—' : num(p.n)}</span>
        <span class="es__tasa">${pc(p.tasa)}</span>
        <span class="es__base">${pc(p.base)}</span>
        <span class="es__delta">${pp == null ? '' : `<span class="delta ${clase}">${pp > 0 ? '+' : ''}${num(pp, 0)} pp</span>`}</span>
        <span class="es__spark">${serie.length >= 2 ? sparkline(serie) : ''}</span>
      </li>`;
    })
    .join('');
  return `<ol class="es-lista">
    <li class="es es--cab" aria-hidden="true"><span>Paso</span><span class="embudo__pista"></span><span class="es__n">Gente</span><span class="es__tasa">Pasó</span><span class="es__base">Promedio</span><span class="es__delta">Desvío</span><span class="es__spark">5 semanas</span></li>
    ${filas}
  </ol>`;
}

/** Barras horizontales por categoría (una sola serie, ordenadas). */
export function barrasH(filas: { nombre: string; n: number; extra?: string }[], max?: number) {
  if (!filas.length) return '<p class="vacio">Sin datos.</p>';
  const tope = max || Math.max(1, ...filas.map((f) => f.n));
  return `<ul class="barrash">${filas
    .map(
      (f) => `<li data-tip="${esc(`<b>${esc(f.nombre)}</b><br>${num(f.n)}${f.extra ? ` · ${esc(f.extra)}` : ''}`)}">
      <span class="barrash__nombre">${esc(f.nombre)}</span>
      <span class="barrash__pista"><span style="width:${Math.max(1.5, (f.n / tope) * 100)}%"></span></span>
      <span class="barrash__n">${num(f.n)}${f.extra ? `<small>${esc(f.extra)}</small>` : ''}</span>
    </li>`
    )
    .join('')}</ul>`;
}

/** Anillo de porcentaje (una proporción, con el número grande en el centro). */
export function anillo(parte: number, total: number, texto: string) {
  const p = total ? Math.min(1, parte / total) : 0;
  const r = 42;
  const c = 2 * Math.PI * r;
  return `<div class="anillo"><svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="9"/>
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="${COLOR.marca}" stroke-width="9" stroke-linecap="round"
        stroke-dasharray="${(c * p).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"/>
    </svg><div><b>${total ? Math.round(p * 100) : 0}%</b><span>${esc(texto)}</span></div></div>`;
}

/** Tooltip único para todo lo que tenga data-tip (se posiciona junto al puntero). */
export function activarTooltips(root: HTMLElement) {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  document.body.append(tip);
  root.addEventListener('pointermove', (e) => {
    const el = (e.target as Element).closest?.('[data-tip]') as HTMLElement | null;
    if (!el) {
      tip.hidden = true;
      return;
    }
    tip.innerHTML = el.dataset.tip || '';
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const x = Math.min(window.innerWidth - r.width - 8, e.clientX + 14);
    const y = e.clientY - r.height - 12 < 8 ? e.clientY + 16 : e.clientY - r.height - 12;
    tip.style.transform = `translate(${x}px, ${y}px)`;
  });
  root.addEventListener('pointerleave', () => (tip.hidden = true));
}

/** Etiquetas del eje x: una cada `cada`, más la última si no queda pegada a la anterior. */
function mostrarEtiqueta(i: number, n: number, cada: number) {
  if (i === n - 1) return (n - 1) % cada === 0 || (n - 1) % cada >= cada / 2 + 0.5;
  return i % cada === 0;
}

/**
 * Curva de retención de un video: eje Y de 0 a 100 % (los que siguen mirando), eje X en segundos.
 * puntos[i] corresponde al segundo tramos[i]. Marca los 3 s y, si se pasa, el tiempo medio visto.
 * Si los valores vienen en cantidades (no en %), se pasan a % del primero.
 */
export function curvaRetencion(
  puntos: (number | null)[],
  tramos: number[],
  opts: { duracion?: number | null; medio?: number | null; nombre?: string; comparar?: { nombre: string; puntos: (number | null)[] } } = {}
) {
  const norm = (v: (number | null)[]) => {
    const n = v.map((x) => (x == null ? null : Number(x)));
    const max = Math.max(0, ...n.filter((x): x is number => x != null));
    const base = max > 100 ? n.find((x) => x) || 1 : 100;
    return n.map((x) => (x == null ? null : Math.min(100, (x / base) * 100)));
  };
  // Los videos cortos traen ceros al final (después de que termina): se deja uno solo.
  const todo = norm(puntos);
  let fin = todo.length;
  while (fin > 2 && !todo[fin - 1] && !todo[fin - 2]) fin--;
  const serie = todo.slice(0, fin);
  const pares = serie.map((y, i) => [tramos[i], y] as [number, number | null]).filter(([x, y]) => x != null && y != null) as [number, number][];
  if (pares.length < 2) return '<p class="vacio">Todavía no hay curva de retención para este video.</p>';
  const W = 640;
  const H = 240;
  const pad = { t: 14, r: 12, b: 30, l: 40 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const xmax = Math.max(opts.duracion || 0, pares[pares.length - 1][0], 3);
  const x = (s: number) => pad.l + (Math.min(s, xmax) / xmax) * iw;
  const y = (v: number) => pad.t + ih - (v / 100) * ih;
  const camino = (ps: [number, number][]) => ps.map(([s, v], i) => `${i ? 'L' : 'M'}${x(s).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const grilla = [0, 25, 50, 75, 100]
    .map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="${COLOR.grilla}"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="eje">${v}%</text>`)
    .join('');
  const pasoX = xmax <= 20 ? 5 : xmax <= 60 ? 10 : 30;
  const ejeX = Array.from({ length: Math.floor(xmax / pasoX) + 1 }, (_, k) => k * pasoX)
    .map((s) => `<text x="${x(s)}" y="${H - 10}" text-anchor="middle" class="eje">${s}s</text>`)
    .join('');
  const marca = (s: number, texto: string) =>
    `<line x1="${x(s)}" x2="${x(s)}" y1="${pad.t}" y2="${pad.t + ih}" stroke="rgba(255,255,255,.25)" stroke-dasharray="3 4"/>
     <text x="${x(s) + 4}" y="${pad.t + 10}" class="eje">${esc(texto)}</text>`;
  let comparar = '';
  if (opts.comparar) {
    const c = norm(opts.comparar.puntos)
      .map((v, i) => [tramos[i], v] as [number, number | null])
      .filter(([s, v]) => s != null && v != null) as [number, number][];
    if (c.length > 1) comparar = `<path d="${camino(c)}" fill="none" stroke="${COLOR.contexto}" stroke-width="2" stroke-dasharray="5 4"/>`;
  }
  const zonas = pares
    .map(([s, v], i) => {
      const sig = pares[i + 1]?.[0] ?? xmax;
      const ant = pares[i - 1]?.[0] ?? 0;
      const x0 = (x(ant) + x(s)) / 2;
      const x1 = (x(s) + x(sig)) / 2;
      return `<rect x="${x0}" y="${pad.t}" width="${Math.max(1, x1 - x0)}" height="${ih}" fill="transparent"
        data-tip="${esc(`<b>Segundo ${s}${pares[i + 1] && sig - s > 1 ? `–${sig}` : ''}</b><br>Siguen mirando: ${num(v, 1)} %`)}"/>`;
    })
    .join('');
  const final = pares[pares.length - 1];
  return `<div class="leyenda"><span><i style="background:${COLOR.marca}"></i>${esc(opts.nombre || 'Siguen mirando')}</span>${
    comparar ? `<span><i style="background:${COLOR.contexto}"></i>${esc(opts.comparar!.nombre)}</span>` : ''
  }</div>
  <svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="Curva de retención: a los ${final[0]} s siguen mirando el ${Math.round(final[1])} %">
    ${grilla}${ejeX}
    <path d="${camino(pares)}L${x(final[0])},${pad.t + ih}L${x(pares[0][0])},${pad.t + ih}Z" fill="${COLOR.marca}" opacity=".1"/>
    ${comparar}
    <path d="${camino(pares)}" fill="none" stroke="${COLOR.marca}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    ${marca(3, '3 s')}${opts.medio ? marca(opts.medio, `medio ${num(opts.medio, 1)} s`) : ''}
    ${zonas}
  </svg>`;
}

/**
 * Varias series sobre un eje X numérico (por ejemplo días de vida de una publicación).
 * La primera va destacada en amarillo; las demás, en gris punteado (contexto o mediana).
 */
export function lineas(
  series: { nombre: string; puntos: { x: number; y: number | null }[] }[],
  opts: { x?: (v: number) => string; y?: (v: number) => string; vacio?: string } = {}
) {
  const sx = series.map((s) => ({ ...s, puntos: s.puntos.filter((p) => p.y != null && Number.isFinite(p.x)) as { x: number; y: number }[] }));
  const todos = sx.flatMap((s) => s.puntos);
  if (!sx[0] || sx[0].puntos.length < 2) return `<p class="vacio">${esc(opts.vacio || 'Todavía no hay suficientes mediciones.')}</p>`;
  const fx = opts.x || ((v: number) => num(v));
  const fy = opts.y || ((v: number) => num(v));
  const W = 640;
  const H = 220;
  const pad = { t: 12, r: 12, b: 28, l: 52 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const xmin = Math.min(...todos.map((p) => p.x));
  const xmax = Math.max(...todos.map((p) => p.x), xmin + 1);
  const ymax = Math.max(1, ...todos.map((p) => p.y)) * 1.08;
  const x = (v: number) => pad.l + ((v - xmin) / (xmax - xmin)) * iw;
  const y = (v: number) => pad.t + ih - (v / ymax) * ih;
  const grilla = [0, 1, 2, 3]
    .map((k) => {
      const v = (ymax * k) / 3;
      return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="${COLOR.grilla}"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="eje">${esc(fy(v))}</text>`;
    })
    .join('');
  const ejeX = [0, 1, 2, 3, 4]
    .map((k) => xmin + ((xmax - xmin) * k) / 4)
    .map((v) => `<text x="${x(v)}" y="${H - 8}" text-anchor="middle" class="eje">${esc(fx(v))}</text>`)
    .join('');
  const trazos = sx
    .map((s, i) => {
      const d = s.puntos
        .sort((a, b) => a.x - b.x)
        .map((p, k) => `${k ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`)
        .join('');
      const color = i ? COLOR.contexto : COLOR.marca;
      const pts = s.puntos
        .map(
          (p) => `<circle cx="${x(p.x)}" cy="${y(p.y)}" r="${i ? 3 : 3.5}" fill="${color}" stroke="var(--g-surface)" stroke-width="1.5"
            data-tip="${esc(`<b>${esc(s.nombre)}</b><br>${esc(fx(p.x))}: ${esc(fy(p.y))}`)}"/>`
        )
        .join('');
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" ${i ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round"/>${pts}`;
    })
    .join('');
  return `<div class="leyenda">${sx.map((s, i) => `<span><i style="background:${i ? COLOR.contexto : COLOR.marca}"></i>${esc(s.nombre)}</span>`).join('')}</div>
  <svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(sx.map((s) => s.nombre).join(' y '))}">${grilla}${ejeX}${trazos}</svg>`;
}
