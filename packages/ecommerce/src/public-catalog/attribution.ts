/**
 * Atribucion de campañas, fase 0 (08-12-2026): de donde llega cada visita.
 *
 * Modulo puro, sin React ni DOM, para que lo use el middleware del sitio
 * (que escribe las cookies) y el carrito (que las manda con la cotizacion).
 * Se guardan dos toques: el primero que se registra y el ultimo no directo.
 *
 * La lista de parametros es copia de la del backend
 * (`Modules/Sales/app/Support/QuoteAttribution.php`), que es la que manda:
 * lo que aqui sobre, alla se descarta.
 */

export const UTM_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_source_platform',
  'utm_creative_format',
  'utm_marketing_tactic',
] as const

export const CLICK_ID_PARAMS = [
  'gclid',
  'gbraid',
  'wbraid',
  'gad_source',
  'gad_campaignid',
  'gclsrc',
  'dclid',
  'srsltid',
  'fbclid',
  'msclkid',
  'ttclid',
  'li_fat_id',
  'twclid',
  'epik',
  'ScCid',
  'rdt_cid',
] as const

export const ATTRIBUTION_PARAMS: readonly string[] = [...UTM_PARAMS, ...CLICK_ID_PARAMS]

export const ATTR_FIRST_COOKIE = 'attr_first'
export const ATTR_LAST_COOKIE = 'attr_last'
/** 90 dias: la ventana maxima de conversion por clic de Google Ads. */
export const ATTR_MAX_AGE_SECONDS = 90 * 24 * 60 * 60

const VALUE_MAX = 255
const URL_MAX = 500
/** Una cookie admite unos 4 KB con nombre y atributos; se deja margen. */
const COOKIE_VALUE_MAX = 3500

export type AttributionDevice = 'mobile' | 'tablet' | 'desktop'
export type AttributionTouch = Record<string, string>

export interface StoredAttribution {
  first?: AttributionTouch
  last?: AttributionTouch
  ga_client_id?: string
}

export interface VisitInput {
  /** Ruta y query de la pagina pedida, por ejemplo `/productos?utm_source=google`. */
  pathAndSearch: string
  referrer?: string | null
  userAgent?: string | null
  /** Host del propio sitio, para saber si el referrer es de fuera. */
  host?: string | null
  hasFirstTouch: boolean
  now?: Date
}

const clean = (value: string, max: number): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)

/** Parametros de campaña presentes en la query. `ScCid` (Snapchat) se acepta tambien en minusculas. */
export function readCampaignParams(search: string | URLSearchParams): AttributionTouch {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search
  const found: AttributionTouch = {}
  for (const key of ATTRIBUTION_PARAMS) {
    const raw = params.get(key) ?? (key === 'ScCid' ? params.get('sccid') : null)
    const value = raw === null ? '' : clean(raw, VALUE_MAX)
    if (value !== '') found[key] = value
  }
  return found
}

export function deviceFromUserAgent(userAgent?: string | null): AttributionDevice {
  const ua = (userAgent ?? '').toLowerCase()
  if (/ipad|tablet|playbook|silk|kindle/.test(ua) || (ua.includes('android') && !ua.includes('mobile'))) return 'tablet'
  if (/mobi|iphone|ipod|android|windows phone/.test(ua)) return 'mobile'
  return 'desktop'
}

const hostOf = (value: string): string | null => {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

/** Referrer de otro sitio. El del propio sitio (navegacion interna) no cuenta. */
export function isExternalReferrer(referrer?: string | null, host?: string | null): boolean {
  if (!referrer) return false
  const from = hostOf(referrer)
  if (from === null) return false
  const own = (host ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')
  return own === '' ? true : from !== own
}

/**
 * Texto del toque para la cookie, SIN codificar: quien escribe la cookie (Next)
 * codifica el valor, y codificarlo aqui tambien lo dejaba ilegible para el carrito.
 * El tamaño se mide ya codificado, que es como viaja.
 */
export function serializeTouch(touch: AttributionTouch): string {
  const size = (t: AttributionTouch) => encodeURIComponent(JSON.stringify(t)).length
  // Si no cabe en la cookie se sacrifica primero el contexto largo, nunca los parametros.
  for (const drop of ['landing_page', 'referrer']) {
    if (size(touch) <= COOKIE_VALUE_MAX) break
    const { [drop]: _removed, ...rest } = touch
    touch = rest
  }
  return size(touch) <= COOKIE_VALUE_MAX ? JSON.stringify(touch) : ''
}

/** Lee un toque tal como viene en el encabezado Cookie (codificado una vez). */
export function decodeTouch(value?: string | null): AttributionTouch | undefined {
  if (!value) return undefined
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(value))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const touch: AttributionTouch = {}
    for (const [key, item] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof item === 'string' && item !== '') touch[key] = item
    }
    return Object.keys(touch).length > 0 ? touch : undefined
  } catch {
    return undefined
  }
}

/**
 * Cookies que hay que escribir por esta visita (valor sin codificar).
 *
 * - primer toque: una sola vez, en la primera visita que se registra (aunque sea directa);
 * - ultimo toque: solo si la visita trae parametros de campaña o viene de otro sitio.
 *   Una visita directa o la navegacion interna no lo pisan.
 */
export function attributionCookies(visit: VisitInput): Array<{ name: string; value: string }> {
  const queryStart = visit.pathAndSearch.indexOf('?')
  const params = readCampaignParams(queryStart === -1 ? '' : visit.pathAndSearch.slice(queryStart + 1))
  const external = isExternalReferrer(visit.referrer, visit.host)
  const direct = Object.keys(params).length === 0 && !external
  if (direct && visit.hasFirstTouch) return []

  const touch: AttributionTouch = {
    ...params,
    landing_page: clean(visit.pathAndSearch, URL_MAX),
    ...(external && visit.referrer ? { referrer: clean(visit.referrer, URL_MAX) } : {}),
    at: (visit.now ?? new Date()).toISOString(),
    device: deviceFromUserAgent(visit.userAgent),
  }
  const value = serializeTouch(touch)
  if (value === '') return []

  const cookies: Array<{ name: string; value: string }> = []
  if (!visit.hasFirstTouch) cookies.push({ name: ATTR_FIRST_COOKIE, value })
  if (!direct) cookies.push({ name: ATTR_LAST_COOKIE, value })
  return cookies
}

const cookieValue = (cookieHeader: string, name: string): string | undefined => {
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=')
    if (index !== -1 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim()
  }
  return undefined
}

/** Client id de GA4 a partir de la cookie `_ga` (`GA1.1.1234567890.1765200000`). */
export function gaClientIdFromCookies(cookieHeader: string): string | undefined {
  const match = /^GA\d+\.\d+\.(\d+\.\d+)$/.exec(cookieValue(cookieHeader, '_ga') ?? '')
  return match ? match[1] : undefined
}

/** Lo que se manda con la cotizacion. `undefined` si el visitante no trae nada. */
export function attributionFromCookies(cookieHeader: string): StoredAttribution | undefined {
  const first = decodeTouch(cookieValue(cookieHeader, ATTR_FIRST_COOKIE))
  const last = decodeTouch(cookieValue(cookieHeader, ATTR_LAST_COOKIE))
  const gaClientId = gaClientIdFromCookies(cookieHeader)
  if (!first && !last && !gaClientId) return undefined
  return { ...(first && { first }), ...(last && { last }), ...(gaClientId && { ga_client_id: gaClientId }) }
}

/** En el navegador: lee las cookies del visitante. La analitica nunca rompe la compra. */
export function readVisitorAttribution(): StoredAttribution | undefined {
  if (typeof document === 'undefined') return undefined
  try {
    return attributionFromCookies(document.cookie)
  } catch {
    return undefined
  }
}
