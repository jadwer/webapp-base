import { describe, it, expect } from 'vitest'
import {
  ATTR_FIRST_COOKIE,
  ATTR_LAST_COOKIE,
  attributionCookies,
  attributionFromCookies,
  decodeTouch,
  deviceFromUserAgent,
  serializeTouch,
  gaClientIdFromCookies,
  isExternalReferrer,
  readCampaignParams,
} from '../attribution'

const NOW = new Date('2026-12-08T15:30:00.000Z')
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
const visit = (extra: Partial<Parameters<typeof attributionCookies>[0]>) =>
  attributionCookies({ pathAndSearch: '/', host: 'tienda.example.test', hasFirstTouch: false, now: NOW, ...extra })
const byName = (cookies: Array<{ name: string; value: string }>) =>
  // El servidor codifica el valor al escribir la cookie; asi llega al navegador.
  Object.fromEntries(cookies.map((c) => [c.name, decodeTouch(encodeURIComponent(c.value))]))

describe('atribucion de campañas (fase 0)', () => {
  it('lee los UTM y los identificadores de clic de la lista, y nada mas', () => {
    const found = readCampaignParams('utm_source=google&utm_medium=cpc&gclid=abc&gad_campaignid=77&otro=x&utm_term=')
    expect(found).toEqual({ utm_source: 'google', utm_medium: 'cpc', gclid: 'abc', gad_campaignid: '77' })
  })

  it('acepta el de Snapchat con sus mayusculas o en minusculas', () => {
    expect(readCampaignParams('ScCid=s1')).toEqual({ ScCid: 's1' })
    expect(readCampaignParams('sccid=s2')).toEqual({ ScCid: 's2' })
  })

  it('corta los valores largos y quita caracteres de control', () => {
    const found = readCampaignParams(new URLSearchParams({ utm_source: 'a'.repeat(900), utm_medium: 'cp\u0000c\n' }))
    expect(found.utm_source).toHaveLength(255)
    expect(found.utm_medium).toBe('cpc')
  })

  it('distingue movil, tableta y escritorio', () => {
    expect(deviceFromUserAgent(IPHONE)).toBe('mobile')
    expect(deviceFromUserAgent('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe('tablet')
    expect(deviceFromUserAgent('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Safari/537.36')).toBe('tablet')
    expect(deviceFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0')).toBe('desktop')
    expect(deviceFromUserAgent(null)).toBe('desktop')
  })

  it('el referrer del propio sitio no cuenta como externo', () => {
    expect(isExternalReferrer('https://www.google.com/', 'tienda.example.test')).toBe(true)
    expect(isExternalReferrer('https://tienda.example.test/productos', 'tienda.example.test')).toBe(false)
    expect(isExternalReferrer('https://www.tienda.example.test/', 'tienda.example.test:3000')).toBe(false)
    expect(isExternalReferrer('', 'tienda.example.test')).toBe(false)
    expect(isExternalReferrer('no es url', 'tienda.example.test')).toBe(false)
  })

  it('la primera visita con campaña escribe primer y ultimo toque', () => {
    const cookies = byName(
      visit({ pathAndSearch: '/productos?utm_source=google&utm_medium=cpc&gclid=abc', referrer: 'https://www.google.com/', userAgent: IPHONE })
    )
    expect(Object.keys(cookies)).toEqual([ATTR_FIRST_COOKIE, ATTR_LAST_COOKIE])
    expect(cookies[ATTR_LAST_COOKIE]).toEqual({
      utm_source: 'google',
      utm_medium: 'cpc',
      gclid: 'abc',
      landing_page: '/productos?utm_source=google&utm_medium=cpc&gclid=abc',
      referrer: 'https://www.google.com/',
      at: '2026-12-08T15:30:00.000Z',
      device: 'mobile',
    })
  })

  it('la primera visita directa solo escribe el primer toque', () => {
    const cookies = byName(visit({ pathAndSearch: '/nosotros' }))
    expect(Object.keys(cookies)).toEqual([ATTR_FIRST_COOKIE])
    expect(cookies[ATTR_FIRST_COOKIE]?.landing_page).toBe('/nosotros')
  })

  it('una visita directa posterior o la navegacion interna no pisan nada', () => {
    expect(visit({ hasFirstTouch: true, pathAndSearch: '/cart' })).toEqual([])
    expect(visit({ hasFirstTouch: true, pathAndSearch: '/cart', referrer: 'https://tienda.example.test/productos' })).toEqual([])
  })

  it('una campaña nueva reescribe solo el ultimo toque', () => {
    const cookies = byName(visit({ hasFirstTouch: true, pathAndSearch: '/?utm_source=facebook&fbclid=IwAR1' }))
    expect(Object.keys(cookies)).toEqual([ATTR_LAST_COOKIE])
    expect(cookies[ATTR_LAST_COOKIE]?.utm_source).toBe('facebook')
  })

  it('llegar desde otro sitio sin parametros tambien cuenta como ultimo toque', () => {
    const cookies = byName(visit({ hasFirstTouch: true, pathAndSearch: '/productos', referrer: 'https://www.bing.com/search?q=reactivos' }))
    expect(cookies[ATTR_LAST_COOKIE]?.referrer).toBe('https://www.bing.com/search?q=reactivos')
  })

  it('si el toque no cabe en la cookie sacrifica el contexto, no los parametros', () => {
    const touch = Object.fromEntries([
      ...['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid'].map((k) => [k, 'x'.repeat(255)]),
      ['landing_page', '/' + 'p'.repeat(499)],
      ['referrer', 'https://r.test/' + 'r'.repeat(480)],
    ])
    const encoded = encodeURIComponent(serializeTouch(touch))
    expect(encoded.length).toBeLessThanOrEqual(3500)
    const back = decodeTouch(encoded)
    expect(back?.gclid).toHaveLength(255)
    expect(back?.ttclid).toHaveLength(255)
    expect(back?.landing_page).toBeUndefined()
    expect(back?.referrer).toBeUndefined()
  })

  it('el valor de la cookie va sin codificar: lo codifica quien la escribe', () => {
    const [first] = visit({ pathAndSearch: '/buscar?q=agua%20destilada&utm_source=google' })
    expect(first.value.startsWith('{"utm_source":"google"')).toBe(true)
    expect(decodeTouch(encodeURIComponent(first.value))?.landing_page).toBe('/buscar?q=agua%20destilada&utm_source=google')
  })

  it('una cookie ilegible se ignora', () => {
    expect(decodeTouch('%7Bno-json')).toBeUndefined()
    expect(decodeTouch('%E0%A4%A')).toBeUndefined()
    expect(decodeTouch(encodeURIComponent('["a"]'))).toBeUndefined()
    expect(decodeTouch(undefined)).toBeUndefined()
  })

  it('saca el client id de GA4 de la cookie _ga', () => {
    expect(gaClientIdFromCookies('a=1; _ga=GA1.1.1234567890.1765200000; b=2')).toBe('1234567890.1765200000')
    expect(gaClientIdFromCookies('_ga_ABC123=GS1.1.x; a=1')).toBeUndefined()
    expect(gaClientIdFromCookies('_ga=basura')).toBeUndefined()
  })

  it('arma lo que se manda con la cotizacion a partir de las cookies', () => {
    const [first, last] = visit({ pathAndSearch: '/?utm_source=google' })
    const header = `x=1; ${first.name}=${encodeURIComponent(first.value)}; ${last.name}=${encodeURIComponent(last.value)}; _ga=GA1.1.11.22`
    const sent = attributionFromCookies(header)
    expect(sent?.first?.utm_source).toBe('google')
    expect(sent?.last?.utm_source).toBe('google')
    expect(sent?.ga_client_id).toBe('11.22')
    expect(attributionFromCookies('x=1')).toBeUndefined()
  })
})
