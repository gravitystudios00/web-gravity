/**
 * Configuración central de la landing.
 * Todo lo editable sin tocar componentes vive acá.
 */
import { asset } from '../utils/asset';

export const site = {
  title: 'Gravity Studios — Sistema de captación de pacientes con IA',
  description:
    'Sistema de captación de pacientes con IA para clínicas de medicina estética y cirugía plástica. Tu clon graba el contenido y un asistente responde y agenda por WhatsApp: 40 consultas agendadas en 90 días.',
  url: 'https://gravity-studios.com',
  ogImage: '/og.jpg',
  locale: 'es_AR',
};

/* ---------------------------------------------------------------------------
 * Analítica
 * ------------------------------------------------------------------------- */
export const analytics = {
  ga4: 'G-4K6QNGC64M',
  /** Microsoft Clarity: grabaciones de sesión y mapas de calor. */
  clarity: 'yzain7fn0c',
  /**
   * Meta Pixel: conjunto de datos "Gravity Pixel - 23/11", el mismo que usa la
   * API de conversiones (META_PIXEL_ID en wrangler.jsonc). Tienen que coincidir
   * para que Meta junte el evento del navegador con el del servidor.
   */
  metaPixel: '4149392285331933' as string,
};

/* ---------------------------------------------------------------------------
 * VSL — el video pesa 115 MB (1080p) y Cloudflare Pages rechaza cualquier
 * asset estático de más de 25 MiB, así que no puede vivir en public/ ni en
 * el repo (GitHub tampoco acepta un push de +100 MB). Vive en un bucket R2
 * público (web-gravity-assets) y se referencia por URL absoluta.
 *
 * Para reemplazarlo:
 *   node scripts/process-vsl.mjs "C:\ruta\al\video-nuevo.mp4"
 * El script comprime, regenera el poster y sube el resultado a R2 — no hay
 * que tocar esta URL de nuevo salvo que cambie el nombre del bucket.
 * ------------------------------------------------------------------------- */
export const vsl = {
  src: 'https://pub-f92130ee84a64f4189eee960be4dc120.r2.dev/video/vsl.mp4',
  poster: '/video/vsl-poster.webp',
  kicker: 'En 4 minutos te explicamos nuestro método',
};

/* ---------------------------------------------------------------------------
 * WhatsApp
 * `phone` va en formato internacional, solo dígitos, sin + ni guiones.
 * (El sitio actual tiene el de Tomás mal escrito: 54295474-8078)
 * ------------------------------------------------------------------------- */
export const whatsapp = {
  juan: { name: 'Juan', phone: '5491127570674' },
  tomas: { name: 'Tomás', phone: '542954748078' },
  /** A quién van los botones de la landing. */
  primary: 'juan' as 'juan' | 'tomas',
};

/**
 * Arma el link de WhatsApp con mensaje pre-cargado.
 * El `source` sirve para saber desde qué sección abrió la conversación.
 * `text` permite pisar el mensaje: las páginas de post-agenda mandan
 * "VISTO" en vez del pedido de auditoría.
 */
export function waLink(
  source: string,
  who: 'juan' | 'tomas' = whatsapp.primary,
  text?: string
) {
  const phone = whatsapp[who].phone;
  const mensaje =
    text ?? `Hola! Vengo de la web (${source}) y quiero hacer la auditoría para mi clínica.`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(mensaje)}`;
}

/* ---------------------------------------------------------------------------
 * Páginas de post-agenda (/video-t y /video-j)
 *
 * Adonde cae alguien que ACABA de reservar la llamada. Las dos son idénticas
 * salvo a quién le manda el "VISTO" por WhatsApp: /video-t a Tomás,
 * /video-j a Juan. No se indexan — no tienen sentido fuera del embudo.
 * ------------------------------------------------------------------------- */
export const videoPage = {
  /** `accent: true` pinta la parte de ámbar, igual que en los headlines. */
  headline: [
    { text: 'Si tu ' },
    { text: 'agenda', accent: true },
    { text: ' depende del ' },
    { text: 'azar', accent: true },
    { text: ', este video de 4 minutos es el ' },
    { text: 'primer paso', accent: true },
    { text: ' para ' },
    { text: 'cambiarlo', accent: true },
  ],
  intro: [
    { text: 'Acabás de ' },
    { text: 'agendar', accent: true },
    { text: ' una llamada de ' },
    { text: 'diagnóstico', accent: true },
    { text: ' con nosotros. Mirá este video donde vas a ver:' },
  ],
  /** Los mismos tres primeros puntos que "¿Por qué elegirnos?". */
  points: [
    'Diseñamos tu oferta para vender tratamientos, no para sumar "likes"',
    'Creamos contenido y anuncios con IA sin que grabes 20 videos al mes',
    'Automatizamos Instagram y WhatsApp para filtrar curiosos y solo agendar pacientes serios',
  ],
  urgency: [
    { text: 'Verlo ' },
    { text: 'ahora', accent: true },
    { text: ' hace que la reunión sea mucho más concreta y ' },
    { text: 'enfocada en TU CLÍNICA', accent: true },
  ],
  afterVideo: [
    { text: 'Cuando lo veas completo, mandanos ' },
    { text: '"VISTO"', accent: true },
    { text: ' por WhatsApp.' },
  ],
  /** El mensaje que queda pre-cargado en el chat. */
  waText: 'VISTO',
};

/* ---------------------------------------------------------------------------
 * Calendly
 * ------------------------------------------------------------------------- */
export const calendly = {
  url: 'https://calendly.com/d/cyfg-zrj-grb/llamada-de-consultoria-con-gravity-studios-clon',
};

/* ---------------------------------------------------------------------------
 * Headlines — una sola plantilla genera /, /hl1 … /hl5
 * Antes cada variante era una página duplicada a mano en Framer.
 * ------------------------------------------------------------------------- */
export type Headline = {
  slug: string;
  eyebrow: string;
  /** Partes del titular. `accent: true` lo pinta de amarillo. */
  parts: { text: string; accent?: boolean }[];
};

export const headlines: Headline[] = [
  {
    slug: 'index',
    eyebrow: 'Para clínicas de medicina estética y cirugía plástica',
    parts: [
      { text: 'Más pacientes calificados en menos de ' },
      { text: '90 días', accent: true },
      { text: ' con un sistema que funciona ' },
      { text: '100% en automático con IA', accent: true },
      { text: ', descubrí cómo ⭣' },
    ],
  },
  {
    slug: 'hl1',
    eyebrow: 'Para clínicas de medicina estética y cirugía plástica',
    parts: [
      { text: '40 consultas agendadas en 90 días', accent: true },
      { text: ' con un sistema de IA que atrae, filtra y agenda pacientes ' },
      { text: 'por vos', accent: true },
      { text: ' ⭣' },
    ],
  },
  {
    slug: 'hl2',
    eyebrow: 'Para clínicas de medicina estética y cirugía plástica',
    parts: [
      { text: 'Tu clon con IA graba el contenido', accent: true },
      { text: ' y un asistente agenda a tus pacientes por WhatsApp ' },
      { text: 'mientras vos atendés', accent: true },
      { text: ' ⭣' },
    ],
  },
  {
    slug: 'hl3',
    eyebrow: 'Para clínicas de medicina estética y cirugía plástica',
    parts: [
      { text: 'Dejá de perder pacientes en el chat:', accent: true },
      { text: ' un asistente con IA responde en segundos y ' },
      { text: 'agenda por vos', accent: true },
      { text: ' ⭣' },
    ],
  },
];

/* ---------------------------------------------------------------------------
 * "¿Por qué elegirnos?"
 * ------------------------------------------------------------------------- */
export const gravityPoints = [
  'Armamos tu oferta antes que los anuncios: qué vendés, a quién y por qué a vos',
  'Tu clon con IA graba el contenido: no tenés que grabar 20 videos al mes',
  'El asistente responde en segundos, filtra curiosos y agenda pacientes con intención',
  'Solo trabajamos con clínicas estéticas y de cirugía plástica',
  // Reemplaza el item de la garantía del 80% que ya no usamos.
  'En menos de 90 días tenés un sistema automático que trae pacientes nuevos todos los días',
];

/* ---------------------------------------------------------------------------
 * "Qué hacemos" — el 3er item ya no habla de la garantía
 * ------------------------------------------------------------------------- */
/** Video vertical en loop dentro de la tarjeta, que se abre completo al tocarlo. */
export type ServiceVideo = {
  kind: 'video';
  slug: string;
  /** Versión liviana y muteada que corre en loop dentro de la tarjeta. */
  loop: string;
  /** Versión que se abre al tocar la tarjeta, con audio. */
  full: string;
  poster: string;
  label: string;
  /** Texto del botón que abre el video completo. */
  cta: string;
};

/** Animación del bot (src/components/bot), que avanza con el scroll. */
export type ServiceBot = { kind: 'bot'; slug: string; label: string };

/** Videos generados con scripts/process-services-media.mjs. */
export const services: { title: string; text: string; media?: ServiceVideo | ServiceBot }[] = [
  {
    title: 'Tu clon con IA graba por vos',
    text: 'Escribimos los guiones, clonamos tu imagen y tu voz y editamos cada pieza. Vos validás el mensaje y salen contenido y anuncios todas las semanas, sin pasarte horas grabando.',
    media: {
      kind: 'video',
      slug: 'clon-caro',
      loop: asset('/servicios/clon-caro-loop.mp4'),
      full: asset('/servicios/clon-caro-full.mp4'),
      poster: asset('/servicios/clon-caro-poster.webp'),
      label: 'Anuncio grabado por el clon de IA de la Dra. Carolina Alonso',
      cta: 'Ver con sonido',
    },
  },
  {
    title: 'Un asistente que responde y agenda 24/7',
    text: 'Contesta en segundos por WhatsApp e Instagram, resuelve dudas de precio y miedos, filtra a los curiosos y deja el turno en tu calendario. Si la charla se complica, se la pasa a tu equipo.',
    media: {
      kind: 'bot',
      slug: 'bot-whatsapp',
      label: 'Animación: el asistente de WhatsApp conversa con una paciente, anota sus datos y le agenda la valoración',
    },
  },
  {
    // Texto de Tomás (Notion: "Últimas correcciones de la web"). El "03" lo
    // pone el componente.
    title: 'Un panel que muestra dónde perdés pacientes',
    text: 'Nuestro panel de control junta contenido, anuncios, chats, turnos y ventas en un solo lugar. No miramos likes: vemos en qué paso se te va la gente, lo corregimos y volvemos a medir, todas las semanas.',
  },
];

/* ---------------------------------------------------------------------------
 * Caso: Congreso Mundial
 * ------------------------------------------------------------------------- */
export const caseStudy = {
  title: 'Cómo gestionamos el Congreso Mundial de estética para 1.400 especialistas',
  text: 'XXI UIP World Congress Buenos Aires 2025: congreso mundial de estética al que asistieron más de 1.400 especialistas de todo el mundo, aplicando nuestro sistema durante 6 meses.',
  stats: [
    { value: 1400, suffix: '+', label: 'Especialistas asistentes' },
    { value: 6, suffix: ' meses', label: 'Con el sistema corriendo' },
    { value: 2025, suffix: '', label: 'XXI UIP World Congress, Buenos Aires' },
  ],
  /** TODO: reemplazar el iframe de Google Drive por el archivo self-hosteado. */
  videoSrc: '',
  driveFallbackId: '1ZZCdX26j2kW0DYyR7seQzo5he70V4774',
};

/* ---------------------------------------------------------------------------
 * Equipo
 * ------------------------------------------------------------------------- */
/**
 * Fotos recortadas a 4:5 con scripts/process-team.mjs desde los originales
 * en Downloads. Si se suben fotos nuevas, correr el script de nuevo — ahí
 * está el criterio de encuadre para cada una.
 */
export const team = [
  { name: 'Juan Manuel Colussi', role: 'AI Expert', photo: '/team/juan.webp' },
  { name: 'Tomás Cuesta', role: 'Creative Director', photo: '/team/tomas.webp' },
];

export const aboutText = [
  'Fundada en 2023, Gravity nació de una obsesión compartida de Tomás Cuesta y Juan Colussi: ayudar a los negocios a escalar y vender más digitalmente.',
  'El primer año trabajamos con una oferta genérica ofreciendo contenido y anuncios en rubros muy distintos. Esa experiencia nos mostró dónde estaba el problema real: muchas agencias ofreciendo lo mismo y ninguna metiéndose en lo que de verdad le importa a un negocio: FACTURAR MÁS.',
  'Hoy diseñamos un embudo completo de adquisición de pacientes con IA para clínicas de medicina estética y cirugía plástica, para que puedas enfocarte en lo que mejor sabés hacer con un sistema corriendo en automático 24/7.',
];

export const agencyPoints = [
  'Te venden seguidores y likes, no consultas',
  'Cuando los anuncios no funcionan, te piden más presupuesto',
  'Te traen mensajes y se desentienden de quién los responde',
  'Te piden que les pases "fotitos" o "videítos" todo el tiempo',
  'Trabajan con cualquier rubro y no conocen a tu paciente',
];

/* ---------------------------------------------------------------------------
 * Cómo trabajamos — las 4 fases del Roadmap Clínicas de Notion
 * ------------------------------------------------------------------------- */
export const process = [
  {
    phase: 'Fase 1',
    when: 'Semanas 1–2',
    title: 'Onboarding y oferta',
    text: 'Conocemos tu clínica, armamos tu oferta (qué tratamiento, para quién y por qué elegirte a vos) y relevamos tu historia y tu forma de hablar.',
  },
  {
    phase: 'Fase 2',
    when: 'Semanas 2–4',
    title: 'Construimos el sistema',
    text: 'Creamos tu Avatar Estético y guionamos, grabamos y editamos los primeros creativos. Entrenamos a Cleo, armamos la Torre de Control con tu agenda y configuramos las campañas.',
  },
  {
    phase: 'Fase 3',
    when: 'Semanas 4–7',
    title: 'Salimos a publicar',
    text: 'Se publican contenido y anuncios, Cleo empieza a agendar y, con las métricas de las primeras semanas, producimos la siguiente tanda con lo que funcionó.',
  },
  {
    phase: 'Fase 4',
    when: 'Semana 7 en adelante',
    title: 'Optimizamos cada semana',
    text: 'Publicación continua, métricas todas las semanas y creativos nuevos en cada ciclo, para que la agenda siga llenándose.',
  },
];

/** Debajo de la línea de tiempo: el seguimiento atraviesa las 4 fases. */
export const processNote = 'En todas las fases tenés una reunión de seguimiento semanal con nosotros.';

/* ---------------------------------------------------------------------------
 * Para quién es / para quién no es
 * ------------------------------------------------------------------------- */
export const fitYes = [
  'Sos especialista certificado en medicina estética o cirugía plástica',
  'Te escriben por redes, pero pocos terminan agendando',
  'Querés un flujo de pacientes constante, sin estar encima todos los días',
];

export const fitNo = [
  'No tenés el título o la habilitación para los tratamientos que ofrecés',
  'Buscás resultados sin involucrarte: validar guiones y revisar el sistema es parte del trabajo',
  'Creés que las redes no pueden ser tu principal fuente de pacientes',
];

/* ---------------------------------------------------------------------------
 * Preguntas frecuentes — las objeciones resueltas en la Oferta Espejo
 * ------------------------------------------------------------------------- */
export const faq = [
  {
    q: '¿Y si el asistente le responde mal a un paciente?',
    a: 'Antes de hablar con pacientes pasa por fases de prueba con tus preguntas reales, y lo podés testear vos como quieras. Si una conversación se complica, se la pasa a una persona de tu equipo.',
  },
  {
    q: 'Me da vergüenza grabarme. ¿Igual funciona?',
    a: 'Sí. Tenés una llamada con nosotros para grabar el material base con buena calidad y, a partir de ahí, tu clon con IA graba los videos con los guiones que escribimos. La edición la hace nuestro equipo.',
  },
  {
    q: '¿Se me van a chocar los turnos?',
    a: 'No. Usamos Calendly conectado a Google Calendar: todas las agendas quedan en un solo lugar, separadas por profesional o área, y nadie puede reservar un horario ocupado. Al paciente le llegan recordatorios y puede reprogramar en un toque.',
  },
  {
    q: '¿Y si invierto en anuncios y no sirve?',
    a: 'Por eso no arrancamos por los anuncios. Pagarle a Meta solo no alcanza: lo que trae pacientes es el recorrido completo, desde la oferta hasta el turno. Primero armamos eso y recién después invertimos en pauta. Lo hacemos todos los días desde 2023.',
  },
  {
    q: '¿En cuánto tiempo empiezo a ver consultas?',
    a: 'Las primeras cuatro semanas armamos la oferta y el sistema. Alrededor de la semana 4 sale publicado y ahí empiezan a entrar las consultas; desde entonces lo optimizamos semana a semana.',
  },
  {
    q: '¿Mi secretaria sigue haciendo falta?',
    a: 'Sí, y con menos carga: el asistente responde y filtra, y ella se ocupa de los pacientes que ya agendaron. Si querés, también la asesoramos en cómo responder por chat.',
  },
];
